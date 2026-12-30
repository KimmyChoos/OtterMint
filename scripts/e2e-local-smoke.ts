// Live local end-to-end smoke test for OtterMint (Archetype 2):
// Real embedded PostgreSQL 17 (all migrations 0000-0019 + app_user RLS)
//   + real OtterID server (SQLite + OIDC + EdDSA JWKS + revocation webhooks)
//   + real Next.js production server (`next start`).
//
// Run directly on Node 24:
//   node scripts/e2e-local-smoke.ts
//   node scripts/e2e-local-smoke.ts --serve-ios --ready-file /tmp/e2e-ready.json

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import EmbeddedPostgres from "embedded-postgres";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import postgres, { type Sql } from "postgres";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const MIGRATIONS_FOLDER = path.join(REPO_ROOT, "drizzle");
const OTTER_ID_DIR = process.env.OTTER_ID_DIR
  ? path.resolve(process.env.OTTER_ID_DIR)
  : path.resolve(REPO_ROOT, "../OtterID");

const ARGS = process.argv.slice(2);
const SERVE_IOS = ARGS.includes("--serve-ios");
const READY_FILE_INDEX = ARGS.indexOf("--ready-file");
const READY_FILE =
  READY_FILE_INDEX >= 0 && ARGS[READY_FILE_INDEX + 1]
    ? path.resolve(ARGS[READY_FILE_INDEX + 1])
    : null;

const SERVICE_CLIENT_SECRET = "e2e-service-client-secret-0123456789";
const OTTER_SERVER_SECRET = "e2e-otter-server-secret-0123456789";
const WEBHOOK_SECRET = "e2e-webhook-secret-0123456789";
const OTTER_ID_SECRET = "e2e-otter-id-signing-secret-must-be-at-least-32-chars";
const ENCRYPTION_KEY = randomBytes(32).toString("hex");

interface Persona {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
}

const PERSONAS: Record<"alex" | "sam", Persona> = {
  alex: {
    sub: "google-sub-alex-001",
    email: "alex@example.test",
    email_verified: true,
    name: "Alex Mercer",
  },
  sam: {
    sub: "google-sub-sam-002",
    email: "sam@example.test",
    email_verified: true,
    name: "Sam Mercer",
  },
};

interface FakeGoogleHandle {
  issuer: string;
  discoveryUrl: string;
  setNextPersona(persona: Persona): void;
  close(): Promise<void>;
}

interface OtterIdHandle {
  issuer: string;
  listenOrigin: string;
  updateConfig(cfg: unknown): void;
  close(): Promise<void>;
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  absorb(res: Response): void {
    const list =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of list) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to reserve port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function makePkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function startFixedPortFakeGoogle(port: number): Promise<FakeGoogleHandle> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    modulusLength: 2048,
  });
  const publicJwk: JWK = {
    ...(await exportJWK(publicKey)),
    kid: "e2e-fake-google-kid-1",
    alg: "RS256",
    use: "sig",
  };
  let nextPersona: Persona = PERSONAS.alex;
  const codes = new Map<
    string,
    {
      clientId: string;
      nonce?: string;
      codeChallenge?: string;
      codeChallengeMethod?: string;
      persona: Persona;
    }
  >();
  const accessTokens = new Map<string, Persona>();
  const issuer = `http://127.0.0.1:${port}`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    if (
      req.method === "GET" &&
      url.pathname === "/.well-known/openid-configuration"
    ) {
      return sendJson(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        scopes_supported: ["openid", "email", "profile"],
        token_endpoint_auth_methods_supported: [
          "client_secret_post",
          "client_secret_basic",
        ],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (req.method === "GET" && url.pathname === "/jwks") {
      return sendJson(res, 200, { keys: [publicJwk] });
    }
    if (req.method === "GET" && url.pathname === "/authorize") {
      const clientId = url.searchParams.get("client_id") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const state = url.searchParams.get("state") ?? "";
      if (!clientId || !redirectUri) {
        return sendJson(res, 400, { error: "invalid_request" });
      }
      const code = `fg_code_${randomBytes(16).toString("base64url")}`;
      codes.set(code, {
        clientId,
        nonce: url.searchParams.get("nonce") ?? undefined,
        codeChallenge: url.searchParams.get("code_challenge") ?? undefined,
        codeChallengeMethod:
          url.searchParams.get("code_challenge_method") ?? undefined,
        persona: nextPersona,
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      if (state) target.searchParams.set("state", state);
      res.writeHead(302, { location: target.toString() });
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const form = await readForm(req);
      const code = form.get("code") ?? "";
      const issued = codes.get(code);
      codes.delete(code);
      if (!issued) return sendJson(res, 400, { error: "invalid_grant" });
      if (issued.codeChallenge) {
        const verifier = form.get("code_verifier") ?? "";
        const digest = createHash("sha256").update(verifier).digest("base64url");
        if (
          issued.codeChallengeMethod !== "S256" ||
          !verifier ||
          digest !== issued.codeChallenge
        ) {
          return sendJson(res, 400, { error: "invalid_grant" });
        }
      }
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({
        sub: issued.persona.sub,
        email: issued.persona.email,
        email_verified: issued.persona.email_verified,
        name: issued.persona.name,
        ...(issued.nonce ? { nonce: issued.nonce } : {}),
      })
        .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
        .setIssuer(issuer)
        .setAudience(issued.clientId)
        .setIssuedAt(now)
        .setExpirationTime(now + 600)
        .sign(privateKey);
      const accessToken = `fg_at_${randomBytes(16).toString("base64url")}`;
      accessTokens.set(accessToken, issued.persona);
      return sendJson(res, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 600,
        id_token: idToken,
        scope: "openid email profile",
      });
    }
    if (req.method === "GET" && url.pathname === "/userinfo") {
      const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      const persona = accessTokens.get(token);
      if (!persona) return sendJson(res, 401, { error: "invalid_token" });
      return sendJson(res, 200, persona);
    }
    sendJson(res, 404, { error: "not_found" });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    issuer,
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    setNextPersona(persona: Persona) {
      nextPersona = persona;
    },
    close() {
      return new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    },
  };
}

async function waitForHealth(baseUrl: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = (await res.json()) as { status?: string; db?: string };
        if (body.status === "ok" && body.db === "ok") return;
      }
    } catch {
      // Server still booting.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function authorizeViaGoogle(
  otterId: OtterIdHandle,
  fakeGoogle: FakeGoogleHandle,
  persona: Persona,
  state: string,
  pkceChallenge: string
): Promise<{ code: string; sub?: string }> {
  fakeGoogle.setNextPersona(persona);
  const jar = new CookieJar();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "ottermint-ios",
    redirect_uri: "ottermint://auth",
    scope: "openid profile email",
    state,
    code_challenge: pkceChallenge,
    code_challenge_method: "S256",
  });

  const authRes = await fetch(
    `${otterId.listenOrigin}/api/auth/oauth2/authorize?${query.toString()}`,
    { headers: { accept: "text/html" }, redirect: "manual" }
  );
  jar.absorb(authRes);
  let loc = authRes.headers.get("location");
  assert.ok(loc && loc.startsWith(fakeGoogle.issuer), `Expected redirect to FakeGoogle, got ${loc}`);

  const googleRes = await fetch(loc, { redirect: "manual" });
  const cbUrl = googleRes.headers.get("location");
  assert.ok(cbUrl && cbUrl.startsWith(`${otterId.listenOrigin}/api/auth/callback/`));

  const cbRes = await fetch(cbUrl, {
    headers: { accept: "text/html", cookie: jar.header() },
    redirect: "manual",
  });
  jar.absorb(cbRes);
  loc = cbRes.headers.get("location");
  assert.equal(cbRes.status, 302);
  if (loc && loc.startsWith("/api/auth/oauth2/authorize?")) {
    const resumeRes = await fetch(`${otterId.listenOrigin}${loc}`, {
      headers: { accept: "text/html", cookie: jar.header() },
      redirect: "manual",
    });
    jar.absorb(resumeRes);
    loc = resumeRes.headers.get("location");
  }
  assert.ok(loc && loc.startsWith("ottermint://auth?"), `Expected ottermint://auth redirect, got ${loc}`);
  const parsed = new URL(loc);
  assert.equal(parsed.searchParams.get("state"), state);
  const code = parsed.searchParams.get("code");
  assert.ok(code, `Expected authorization code in ${loc}`);
  return { code };
}

async function seedHouseholdData(adminSql: Sql, userId: string): Promise<{ uncategorizedTxId: number }> {
  const [item] = await adminSql<{ id: number }[]>`
    insert into plaid_items (user_id, institution_id, institution_name, access_token_encrypted, item_id)
    values (${userId}, 'ins_sandbox_1', 'Harbor Bank', 'enc-placeholder', ${"item-" + userId.slice(0, 8)})
    returning id
  `;

  await adminSql`
    insert into accounts (user_id, plaid_item_id, account_id, name, type, subtype, mask, current_balance, available_balance, last_refreshed_at)
    values
      (${userId}, ${item.id}, 'chk-1', 'Household Checking', 'depository', 'checking', '1042', '14820.55', '14600.00', now()),
      (${userId}, ${item.id}, 'inv-1', 'Joint Brokerage', 'investment', 'brokerage', '8821', '215400.00', null, now()),
      (${userId}, ${item.id}, 'cc-1', 'Everyday Rewards Card', 'credit', 'credit card', '3390', '2140.18', null, now())
  `;

  await adminSql`
    insert into manual_accounts (user_id, name, type, subtype, balance, iso_currency_code, notes)
    values (${userId}, 'Home Equity (Mock)', 'asset', 'real estate', '120000.00', 'USD', 'Pre-migration seed')
  `;

  const today = new Date().toISOString().slice(0, 10);
  const [txRow] = await adminSql<{ id: number }[]>`
    insert into transactions (user_id, account_id, transaction_id, amount, date, merchant_name, name, category, category_detailed, pending)
    values (${userId}, 'cc-1', ${"tx-roast-" + userId.slice(0, 8)}, '18.50', ${today}, 'Roast Cafe', 'ROAST CAFE', 'UNCATEGORIZED', 'UNCATEGORIZED', false)
    returning id
  `;
  await adminSql`
    insert into transactions (user_id, account_id, transaction_id, amount, date, merchant_name, name, category, category_detailed, pending)
    values
      (${userId}, 'cc-1', ${"tx-grocer-" + userId.slice(0, 8)}, '64.20', ${today}, 'Harbor Grocer', 'HARBOR GROCER', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES', false),
      (${userId}, 'chk-1', ${"tx-pay-" + userId.slice(0, 8)}, '-3400.00', ${today}, 'Acme Payroll', 'DIRECT DEPOSIT', 'INCOME', 'INCOME_SALARY', false)
  `;

  await adminSql`
    insert into holdings (user_id, account_id, security_id, name, ticker_symbol, quantity, price, value, cost_basis, security_type, is_cash_equivalent)
    values
      (${userId}, 'inv-1', 'sec-vti', 'Total Stock Market ETF', 'VTI', '500', '282.80', '141400.00', '118000.00', 'etf', false),
      (${userId}, 'inv-1', 'sec-vxus', 'Total International ETF', 'VXUS', '900', '62.22', '56000.00', '49000.00', 'etf', false),
      (${userId}, 'inv-1', 'sec-mmf', 'Settlement Cash', 'MMF', '18000', '1.00', '18000.00', '18000.00', 'cash', true)
  `;

  await adminSql`
    insert into user_net_worth_snapshots (user_id, date, total_assets, total_liabilities, net_worth, depository_total, credit_total, investment_total, manual_assets_total, manual_liabilities_total)
    values
      (${userId}, '2026-10-01', '335000.00', '2500.00', '332500.00', '14000.00', '2500.00', '201000.00', '120000.00', '0.00'),
      (${userId}, '2026-11-01', '342000.00', '2300.00', '339700.00', '14400.00', '2300.00', '207600.00', '120000.00', '0.00'),
      (${userId}, ${today}, '350220.55', '2140.18', '348080.37', '14820.55', '2140.18', '215400.00', '120000.00', '0.00')
  `;

  await adminSql`
    insert into fire_plans (user_id, plan)
    values (${userId}, ${JSON.stringify({
      version: 1,
      assumptions: {
        yourAge: 34,
        planAge: 90,
        spendingMonthly: 4600,
        cashSavedYearly: 48000,
        returnBeforePct: 6,
        returnAfterPct: 4,
        safeWithdrawalPct: 4,
        socialSecurityAge: 67,
        socialSecurityMonthly: 0,
      },
      appAccounts: {},
      typedAccounts: [],
    })}::jsonb)
  `;

  return { uncategorizedTxId: txRow.id };
}

async function main() {
  if (!existsSync(path.join(REPO_ROOT, ".next", "BUILD_ID"))) {
    throw new Error("Missing .next production build. Run `PLAID_ENV=sandbox npm run build` first.");
  }

  const configMod = (await import(
    pathToFileURL(path.join(OTTER_ID_DIR, "src/config.ts")).href
  )) as { validateConfig(raw: unknown): unknown };
  const serverMod = (await import(
    pathToFileURL(path.join(OTTER_ID_DIR, "src/server.ts")).href
  )) as { startOtterIdServer(cfg: unknown): Promise<OtterIdHandle> };

  const mintPort = SERVE_IOS ? 18300 : await reservePort();
  const otterIdPort = SERVE_IOS ? 18301 : await reservePort();
  const fakeGooglePort = SERVE_IOS ? 18302 : await reservePort();
  const pgPort = await reservePort();

  const mintOrigin = `http://127.0.0.1:${mintPort}`;
  const otterIdOrigin = `http://127.0.0.1:${otterIdPort}`;
  const mcpResourceUrl = `${mintOrigin}/api/mcp`;

  const tmpRoot = mkdtempSync(path.join(tmpdir(), `ottermint-e2e-${process.pid}-`));
  const pgDir = path.join(tmpRoot, "pg");
  const otterIdDbPath = path.join(tmpRoot, "otter-id.sqlite");
  const pgSuperPw = randomBytes(16).toString("hex");
  const pgAppPw = randomBytes(16).toString("hex");

  let pg: EmbeddedPostgres | null = null;
  let adminSql: Sql | null = null;
  let fakeGoogle: FakeGoogleHandle | null = null;
  let otterId: OtterIdHandle | null = null;
  let nextProc: ChildProcess | null = null;
  const nextStderr: string[] = [];

  const cleanup = async () => {
    if (nextProc && nextProc.exitCode === null) {
      nextProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          nextProc?.kill("SIGKILL");
          resolve();
        }, 5000);
        nextProc?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    await otterId?.close().catch(() => {});
    await fakeGoogle?.close().catch(() => {});
    await adminSql?.end().catch(() => {});
    await pg?.stop().catch(() => {});
    rmSync(tmpRoot, { recursive: true, force: true });
  };

  try {
    // 1. Start real PostgreSQL 17 and apply all migrations (0000-0019).
    pg = new EmbeddedPostgres({
      databaseDir: pgDir,
      user: "postgres",
      password: pgSuperPw,
      port: pgPort,
      persistent: false,
      autoRehydrateSymlinks: true,
      onLog: () => {},
      onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("ottermint_e2e");

    const superUrl = `postgresql://postgres:${pgSuperPw}@127.0.0.1:${pgPort}/ottermint_e2e`;
    const appUrl = `postgresql://app_user:${pgAppPw}@127.0.0.1:${pgPort}/ottermint_e2e`;
    adminSql = postgres(superUrl, { max: 1, onnotice: () => {} });
    await migrate(drizzle(adminSql), { migrationsFolder: MIGRATIONS_FOLDER });
    await adminSql.unsafe(`ALTER ROLE app_user PASSWORD '${pgAppPw}'`);

    // 2. Start FakeGoogle and real OtterID.
    if (SERVE_IOS) {
      fakeGoogle = await startFixedPortFakeGoogle(fakeGooglePort);
    } else {
      const fakeGoogleMod = (await import(
        pathToFileURL(path.join(OTTER_ID_DIR, "test/fake-google.ts")).href
      )) as { startFakeGoogle(): Promise<FakeGoogleHandle> };
      fakeGoogle = await fakeGoogleMod.startFakeGoogle();
    }

    const buildOtterIdConfig = (household: Array<{ email: string; owner?: boolean }>) =>
      configMod.validateConfig({
        host: "127.0.0.1",
        port: otterIdPort,
        baseURL: otterIdOrigin,
        database: otterIdDbPath,
        secret: OTTER_ID_SECRET,
        oidcTestProvider: {
          providerId: "google-test",
          name: "Google (Test)",
          discoveryUrl: fakeGoogle!.discoveryUrl,
          clientId: "fake-google-id",
          clientSecret: "fake-google-secret",
        },
        household,
        resources: [
          {
            identifier: mcpResourceUrl,
            name: "OtterMint",
            accessTokenTtl: 300,
            allowedScopes: [
              "offline_access",
              "net_worth:read",
              "accounts:read",
              "transactions:read",
              "investments:read",
              "cashflow:read",
              "recurring:read",
              "fire:read",
            ],
          },
        ],
        clients: [
          {
            clientId: "ottermint-ios",
            name: "OtterMint for iPhone",
            applicationType: "native",
            tokenEndpointAuthMethod: "none",
            requirePKCE: true,
            skipConsent: true,
            redirectUris: ["ottermint://auth"],
            scopes: ["openid", "profile", "email"],
            resources: [],
          },
          {
            clientId: "ottermint-service",
            name: "OtterMint Service",
            clientSecret: SERVICE_CLIENT_SECRET,
            applicationType: "web",
            tokenEndpointAuthMethod: "client_secret_basic",
            requirePKCE: true,
            skipConsent: true,
            redirectUris: [`${mintOrigin}/api/auth/callback`],
            scopes: ["openid"],
            resources: [],
          },
          {
            clientId: "otter-server",
            name: "Otter",
            clientSecret: OTTER_SERVER_SECRET,
            applicationType: "native",
            tokenEndpointAuthMethod: "client_secret_basic",
            requirePKCE: true,
            skipConsent: true,
            redirectUris: ["otterhome://consent"],
            scopes: ["openid", "offline_access", "net_worth:read", "accounts:read"],
            resources: [mcpResourceUrl],
          },
        ],
        webhooks: [
          {
            url: `${mintOrigin}/api/auth/revoked`,
            secret: WEBHOOK_SECRET,
          },
        ],
      });

    otterId = await serverMod.startOtterIdServer(
      buildOtterIdConfig([
        { email: PERSONAS.alex.email, owner: true },
        { email: PERSONAS.sam.email },
      ])
    );

    // 3. Start real Next.js standalone production server against app_user PG 17 + live OtterID.
    nextProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, ".next/standalone/server.js")],
      {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          NODE_ENV: "production",
          HOSTNAME: "127.0.0.1",
          PORT: String(mintPort),
          DATABASE_URL: appUrl,
          ENCRYPTION_KEY,
          OTTER_ID_URL: otterIdOrigin,
          OTTER_ID_INTERNAL_URL: otterIdOrigin,
          OTTERMINT_PUBLIC_URL: mintOrigin,
          OTTERMINT_OIDC_CLIENT_ID: "ottermint-service",
          OTTERMINT_OIDC_CLIENT_SECRET: SERVICE_CLIENT_SECRET,
          OTTERMINT_NATIVE_CLIENT_ID: "ottermint-ios",
          OTTERMINT_NATIVE_REDIRECT_URI: "ottermint://auth",
          OTTERMINT_WEBHOOK_SECRET: WEBHOOK_SECRET,
          PLAID_ENV: "sandbox",
          PLAID_CLIENT_ID: "sandbox",
          PLAID_SECRET: "sandbox",
          MCP_ENABLED: "true",
          MCP_ALLOWED_HOSTS: `127.0.0.1:${mintPort}`,
        },
      }
    );
    nextProc.stderr?.on("data", (chunk: Buffer) => nextStderr.push(chunk.toString("utf8")));
    await waitForHealth(mintOrigin);

    if (SERVE_IOS) {
      // Pre-seed Alex with his real OtterID sub + household data so iOS sees existing balances.
      const pkce = makePkce();
      const { code } = await authorizeViaGoogle(
        otterId,
        fakeGoogle,
        PERSONAS.alex,
        "seed-state-ios",
        pkce.challenge
      );
      const seedKey = randomBytes(32).toString("hex");
      const sessRes = await fetch(`${mintOrigin}/api/auth/native/session`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${seedKey}`,
        },
        body: JSON.stringify({
          oauthCode: code,
          codeVerifier: pkce.verifier,
          phone: "Seed Script",
        }),
      });
      const seedBody = await sessRes.text();
      assert.equal(sessRes.status, 200, `Seed session failed: ${seedBody}`);
      const seedSession = JSON.parse(seedBody) as { userId: string };
      await seedHouseholdData(adminSql, seedSession.userId);
      // Remove the seed phone session so only the iOS Simulator's session shows up.
      await adminSql`delete from device_sessions where user_id = ${seedSession.userId}`;

      const readyPayload = {
        mintOrigin,
        otterIdOrigin,
        fakeGoogleOrigin: fakeGoogle.issuer,
        seededUserId: seedSession.userId,
        seededEmail: PERSONAS.alex.email,
      };
      if (READY_FILE) {
        writeFileSync(READY_FILE, JSON.stringify(readyPayload, null, 2));
      }
      console.log(`E2E_SERVE_READY ${JSON.stringify(readyPayload)}`);

      await new Promise<void>((resolve) => {
        const stop = () => resolve();
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
      });

      const manualRows = await adminSql<{ name: string; balance: string }[]>`
        select name, balance from manual_accounts where user_id = ${seedSession.userId} order by id
      `;
      const remainingSessions = await adminSql<{ count: string }[]>`
        select count(*)::text as count from device_sessions where user_id = ${seedSession.userId}
      `;
      console.log(
        `E2E_FINAL_DB ${JSON.stringify({
          manualAccounts: manualRows,
          deviceSessionsCount: Number(remainingSessions[0].count),
        })}`
      );
      await cleanup();
      return;
    }

    // ─── Automated Full-Stack E2E Assertions ─────────────────────────────
    // Step 1: Health check.
    const healthRes = await fetch(`${mintOrigin}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { status: "ok", db: "ok" });
    console.log("PASS 1/9 health check -> 200 {status:ok, db:ok}");

    // Step 2: PWA deprecation routes.
    const rootRes = await fetch(`${mintOrigin}/`);
    assert.equal(rootRes.status, 200);
    assert.match(await rootRes.text(), /iPhone|iOS/i);
    const loginPageRes = await fetch(`${mintOrigin}/login`, { redirect: "manual" });
    assert.equal(loginPageRes.status, 307);
    assert.match(loginPageRes.headers.get("location") ?? "", /\?deprecated=1/);
    const loginApiRes = await fetch(`${mintOrigin}/api/auth/login`, { method: "POST" });
    assert.equal(loginApiRes.status, 410);
    console.log("PASS 2/9 PWA deprecation (/, /login 307, /api/auth/login 410)");

    // Step 3: Native auth config points at live OtterID.
    const cfgRes = await fetch(`${mintOrigin}/api/auth/native/config`);
    assert.equal(cfgRes.status, 200);
    const nativeCfg = (await cfgRes.json()) as {
      google: { authorizeUrl: string; clientId: string; redirectUri: string };
    };
    assert.equal(nativeCfg.google.clientId, "ottermint-ios");
    assert.equal(nativeCfg.google.redirectUri, "ottermint://auth");
    assert.equal(nativeCfg.google.authorizeUrl, `${otterIdOrigin}/api/auth/oauth2/authorize`);
    console.log("PASS 3/9 native auth config points at live OtterID");

    // Step 4: PKCE sign-in for Device #1 creates real user + device_sessions row.
    const deviceKey1 = randomBytes(32).toString("hex");
    const pkce1 = makePkce();
    const { code: code1 } = await authorizeViaGoogle(
      otterId,
      fakeGoogle,
      PERSONAS.alex,
      "state-dev-1",
      pkce1.challenge
    );
    const sess1Res = await fetch(`${mintOrigin}/api/auth/native/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${deviceKey1}`,
      },
      body: JSON.stringify({
        oauthCode: code1,
        codeVerifier: pkce1.verifier,
        phone: "Alex iPhone 1",
      }),
    });
    assert.equal(sess1Res.status, 200, `Expected 200 for device 1, got ${sess1Res.status}`);
    const sess1 = (await sess1Res.json()) as { userId: string; email: string; owner: boolean };
    assert.equal(sess1.email, PERSONAS.alex.email);
    assert.equal(sess1.owner, true);
    const [rawSubRow] = await adminSql<{ otter_id_sub: string }[]>`
      select otter_id_sub from users where id = ${sess1.userId}
    `;
    const alexSub = rawSubRow.otter_id_sub;
    assert.ok(alexSub);
    console.log("PASS 4/9 Device #1 PKCE exchange created real PG user + device_sessions row");

    // Step 5: Seed existing data on Alex's userId, sign in Device #2, verify full read parity.
    const { uncategorizedTxId } = await seedHouseholdData(adminSql, sess1.userId);
    const deviceKey2 = randomBytes(32).toString("hex");
    const pkce2 = makePkce();
    const { code: code2 } = await authorizeViaGoogle(
      otterId,
      fakeGoogle,
      PERSONAS.alex,
      "state-dev-2",
      pkce2.challenge
    );
    const sess2Res = await fetch(`${mintOrigin}/api/auth/native/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${deviceKey2}`,
      },
      body: JSON.stringify({
        oauthCode: code2,
        codeVerifier: pkce2.verifier,
        phone: "Alex iPhone 2",
      }),
    });
    assert.equal(sess2Res.status, 200);
    const sess2 = (await sess2Res.json()) as { userId: string };
    assert.equal(sess2.userId, sess1.userId);

    const auth1 = { authorization: `Bearer ${deviceKey1}` };
    const meRes = await fetch(`${mintOrigin}/api/auth/native/me`, { headers: auth1 });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as {
      phones: unknown[];
      connectedApps: Array<{ clientId: string; enabled: boolean }>;
    };
    assert.equal(meBody.phones.length, 2);
    assert.ok(meBody.connectedApps.some((a) => a.clientId === "otter-server" && a.enabled));

    const accountsRes = await fetch(`${mintOrigin}/api/accounts`, { headers: auth1 });
    assert.equal(accountsRes.status, 200);
    assert.equal(((await accountsRes.json()) as { accounts: unknown[] }).accounts.length, 3);

    const manualRes = await fetch(`${mintOrigin}/api/manual-accounts`, { headers: auth1 });
    assert.equal(manualRes.status, 200);
    assert.equal(((await manualRes.json()) as { manualAccounts: unknown[] }).manualAccounts.length, 1);

    const txRes = await fetch(`${mintOrigin}/api/transactions`, { headers: auth1 });
    assert.equal(txRes.status, 200);
    assert.equal(((await txRes.json()) as { transactions: unknown[] }).transactions.length, 3);

    const nwRes = await fetch(`${mintOrigin}/api/net-worth`, { headers: auth1 });
    assert.equal(nwRes.status, 200);
    const nwBody = (await nwRes.json()) as { snapshots: Array<{ netWorth: string }> };
    assert.equal(nwBody.snapshots.at(-1)?.netWorth, "348080.37");

    for (const ep of [
      "/api/analytics/investments",
      "/api/analytics/cashflow",
      "/api/fire",
    ]) {
      const res = await fetch(`${mintOrigin}${ep}`, { headers: auth1 });
      assert.equal(res.status, 200, `Expected 200 on ${ep}, got ${res.status}`);
    }
    console.log("PASS 5/9 Device #2 attaches to same userId; all API reads return real PG 17 data under RLS");

    // Step 6: Unlinked legacy email collision fails closed with 409.
    await adminSql`
      insert into users (email, password_hash, display_name, otter_id_sub)
      values (${PERSONAS.sam.email}, 'legacy-hash', 'Legacy Sam', null)
    `;
    const pkceSam = makePkce();
    const { code: codeSam } = await authorizeViaGoogle(
      otterId,
      fakeGoogle,
      PERSONAS.sam,
      "state-sam",
      pkceSam.challenge
    );
    const samRes = await fetch(`${mintOrigin}/api/auth/native/session`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${randomBytes(32).toString("hex")}`,
      },
      body: JSON.stringify({
        oauthCode: codeSam,
        codeVerifier: pkceSam.verifier,
        phone: "Sam iPhone",
      }),
    });
    assert.equal(samRes.status, 409);
    console.log("PASS 6/9 Unlinked legacy email returns 409 Conflict (no email merging)");

    // Step 7: Real RLS mutations + share link HTML/JSON.
    const createManualRes = await fetch(`${mintOrigin}/api/manual-accounts`, {
      method: "POST",
      headers: { ...auth1, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Emergency Cash",
        type: "asset",
        subtype: "savings",
        balance: "15000.00",
      }),
    });
    assert.equal(createManualRes.status, 201);
    const createdManual = (await createManualRes.json()) as {
      manualAccount: { id: number };
    };

    const updateManualRes = await fetch(`${mintOrigin}/api/manual-accounts`, {
      method: "PUT",
      headers: { ...auth1, "content-type": "application/json" },
      body: JSON.stringify({
        id: createdManual.manualAccount.id,
        name: "Emergency Cash",
        type: "asset",
        subtype: "savings",
        balance: "18500.00",
      }),
    });
    assert.equal(updateManualRes.status, 200);

    const catRes = await fetch(
      `${mintOrigin}/api/transactions/${uncategorizedTxId}/category`,
      {
        method: "PUT",
        headers: { ...auth1, "content-type": "application/json" },
        body: JSON.stringify({
          category: "FOOD_AND_DRINK",
          categoryDetailed: "FOOD_AND_DRINK_COFFEE",
          applyToSimilar: true,
        }),
      }
    );
    assert.equal(catRes.status, 200);

    const shareRes = await fetch(`${mintOrigin}/api/share-links`, {
      method: "POST",
      headers: { ...auth1, "content-type": "application/json" },
      body: JSON.stringify({
        label: "CPA",
        expiresInDays: 7,
        includeNetWorth: true,
        includeBalances: false,
        includeTransactions: false,
      }),
    });
    assert.equal(shareRes.status, 201);
    const shareBody = (await shareRes.json()) as { shareLink: { token: string } };
    const sharedHtml = await fetch(`${mintOrigin}/shared/${shareBody.shareLink.token}`);
    assert.equal(sharedHtml.status, 200);
    const sharedJson = await fetch(`${mintOrigin}/api/shared/${shareBody.shareLink.token}`);
    assert.equal(sharedJson.status, 200);
    console.log("PASS 7/9 RLS mutations (manual CRUD, category override, share link HTML+JSON) work");

    // Step 8: Live OtterID at+jwt MCP delegation + grant revocation toggle.
    const mintTokenRes = await fetch(`${otterId.listenOrigin}/api/grants/token`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuth("otter-server", OTTER_SERVER_SECRET),
      },
      body: JSON.stringify({
        sub: alexSub,
        resource: mcpResourceUrl,
        scope: "net_worth:read accounts:read",
      }),
    });
    const mintTokenText = await mintTokenRes.text();
    assert.equal(mintTokenRes.status, 200, `grants/token failed: ${mintTokenText}`);
    const { access_token: mcpToken } = JSON.parse(mintTokenText) as {
      access_token: string;
    };

    const mcpCallRes = await fetch(`${mintOrigin}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_net_worth", arguments: {} },
      }),
    });
    const mcpText = await mcpCallRes.text();
    assert.equal(mcpCallRes.status, 200, `MCP call failed: ${mcpText}`);
    // Reflects seeded $348,080.37 plus Step 7's $18,500.00 manual account update.
    assert.match(mcpText, /366580\.37/);

    const disableGrantRes = await fetch(`${mintOrigin}/api/auth/otter-id/grants`, {
      method: "POST",
      headers: { ...auth1, "content-type": "application/json" },
      body: JSON.stringify({ clientId: "otter-server", enabled: false }),
    });
    assert.equal(disableGrantRes.status, 200);

    const mcpAfterRevoke = await fetch(`${mintOrigin}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_net_worth", arguments: {} },
      }),
    });
    assert.equal(mcpAfterRevoke.status, 401);
    console.log("PASS 8/9 Live at+jwt /api/mcp returns real PG net worth and fails closed (401) after grant off");

    // Step 9: Live member.revoked webhook purges both device_sessions rows.
    otterId.updateConfig(buildOtterIdConfig([{ email: PERSONAS.sam.email }]));
    let purged = false;
    for (let i = 0; i < 30; i += 1) {
      const [{ count }] = await adminSql<{ count: string }[]>`
        select count(*)::text as count from device_sessions where otter_id_sub = ${alexSub}
      `;
      if (Number(count) === 0) {
        purged = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(purged, "Expected member.revoked webhook to purge device_sessions in PG 17");
    for (const key of [deviceKey1, deviceKey2]) {
      const res = await fetch(`${mintOrigin}/api/auth/native/me`, {
        headers: { authorization: `Bearer ${key}` },
      });
      assert.equal(res.status, 401);
    }
    console.log("PASS 9/9 Live member.revoked webhook purged PG 17 device_sessions; both keys return 401");
    console.log("ALL 9 LIVE LOCAL E2E SMOKE CHECKS PASSED");
  } catch (err) {
    if (nextStderr.length > 0) {
      console.error("=== Next.js stderr ===\n" + nextStderr.join(""));
    }
    throw err;
  } finally {
    await cleanup();
  }
}

await main();
