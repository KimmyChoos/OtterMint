import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";

const SETUP_DIR = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = path.resolve(SETUP_DIR, "../../../drizzle");

function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to reserve TCP port")));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export default async function setup() {
  // Preserve explicit external Postgres overrides when both URLs are supplied.
  if (
    process.env.RLS_TEST_DATABASE_URL &&
    process.env.RLS_TEST_SUPERUSER_URL
  ) {
    return;
  }

  const port = await reservePort();
  const databaseDir = mkdtempSync(path.join(tmpdir(), `ottermint-pg-${process.pid}-`));
  const superPassword = randomBytes(16).toString("hex");
  const appPassword = randomBytes(16).toString("hex");
  const dbName = "ottermint_test";

  const pg = new EmbeddedPostgres({
    databaseDir,
    user: "postgres",
    password: superPassword,
    port,
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => {},
    onError: () => {},
  });

  await pg.initialise();
  await pg.start();
  await pg.createDatabase(dbName);

  const superUrl = `postgresql://postgres:${superPassword}@127.0.0.1:${port}/${dbName}`;
  const appUrl = `postgresql://app_user:${appPassword}@127.0.0.1:${port}/${dbName}`;

  const adminSql = postgres(superUrl, { max: 1, onnotice: () => {} });
  try {
    const db = drizzle(adminSql);
    await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
    await adminSql.unsafe(`ALTER ROLE app_user PASSWORD '${appPassword}'`);
  } finally {
    await adminSql.end();
  }

  process.env.RLS_TEST_SUPERUSER_URL = superUrl;
  process.env.RLS_TEST_DATABASE_URL = appUrl;

  return async () => {
    try {
      await pg.stop();
    } finally {
      rmSync(databaseDir, { recursive: true, force: true });
    }
  };
}
