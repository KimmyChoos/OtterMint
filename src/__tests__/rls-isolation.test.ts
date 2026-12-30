// @vitest-environment node
//
// Real-database cross-tenant isolation tests for the FULL RLS rollout.
//
// Unlike every other test in this repo (which mocks `@/lib/db`), this suite
// connects to a REAL local Postgres so that actual Row-Level Security policies
// run. It is gated behind RLS_TEST_DATABASE_URL: when that env var is unset the
// whole suite is SKIPPED, so the default `npm test` (no database) stays green.
//
// To run it: apply migrations 0000-0012, then set app_user's password out-of-band
// (the role is created without one), e.g.:
//   docker exec ottermint-test-db psql -U postgres -d ottermint -c "ALTER ROLE app_user PASSWORD '<pw>'"
//   RLS_TEST_DATABASE_URL=postgresql://app_user:<pw>@localhost:5433/ottermint \
//   RLS_TEST_SUPERUSER_URL=postgresql://postgres:postgres@localhost:5433/ottermint \
//   npm test -- rls-isolation
//
// - RLS_TEST_DATABASE_URL connects as the non-superuser `app_user` role (RLS applies).
// - RLS_TEST_SUPERUSER_URL connects as the superuser (bypasses RLS) for seeding,
//   cleanup, and the "leak proof" contrast tests.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import type { Sql } from "postgres";

const APP_URL = process.env.RLS_TEST_DATABASE_URL;
const SUPER_URL = process.env.RLS_TEST_SUPERUSER_URL;

// Unique suffix so reruns / parallel runs do not collide on unique columns.
const SUFFIX = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const EMAIL_A = `rls-a-${SUFFIX}@example.com`;
const EMAIL_B = `rls-b-${SUFFIX}@example.com`;
const EMAIL_C = `rls-c-${SUFFIX}@example.com`;

// The postgres types strip the tagged-template call signature from the
// transaction handle (TransactionSql is built with Omit, which drops call
// signatures), even though the runtime object is fully callable. `asSql`
// recovers the call signature without changing any behavior.
const asSql = (tx: unknown) => tx as Sql;

describe.skipIf(!APP_URL)("RLS full isolation", () => {
  let adminSql: Sql;
  let appSql: Sql;
  let userA: string;
  let userB: string;
  let userC: string; // not in any group with A/B
  let itemA: number; // plaid_items.id owned by A
  let itemB: number;
  let groupId: string;

  // Run `fn` as app_user inside one transaction with the GUC set to `uid`.
  const asUser = <T>(uid: string, fn: (tx: Sql) => Promise<T> | T) =>
    appSql.begin(async (txRaw) => {
      const tx = asSql(txRaw);
      await tx`select set_config('app.current_user_id', ${uid}, true)`;
      return fn(tx);
    });

  // Run `fn` as app_user inside one transaction WITHOUT setting the GUC.
  const asNobody = <T>(fn: (tx: Sql) => Promise<T> | T) =>
    appSql.begin(async (txRaw) => fn(asSql(txRaw)));

  beforeAll(async () => {
    if (!SUPER_URL) {
      throw new Error(
        "RLS_TEST_SUPERUSER_URL must be set alongside RLS_TEST_DATABASE_URL"
      );
    }
    adminSql = postgres(SUPER_URL, { max: 1 });
    appSql = postgres(APP_URL!, { max: 1 });

    // --- Seed two users (A, B) who share a group, and a third (C) who does
    // not. All seeding is done as superuser (RLS bypassed). ---
    const [a] = await adminSql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values (${EMAIL_A}, 'x', 'A') returning id`;
    const [b] = await adminSql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values (${EMAIL_B}, 'x', 'B') returning id`;
    const [c] = await adminSql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values (${EMAIL_C}, 'x', 'C') returning id`;
    userA = a.id;
    userB = b.id;
    userC = c.id;

    // manual accounts
    await adminSql`insert into manual_accounts (user_id, name, type, balance)
      values (${userA}, 'A manual', 'asset', '100')`;
    await adminSql`insert into manual_accounts (user_id, name, type, balance)
      values (${userB}, 'B manual', 'asset', '200')`;

    // plaid items + accounts + transactions + holdings for A and B
    const [pa] = await adminSql<{ id: number }[]>`
      insert into plaid_items (user_id, institution_id, institution_name,
        access_token_encrypted, item_id)
      values (${userA}, 'ins_a', 'Bank A', 'enc', ${"item-a-" + SUFFIX})
      returning id`;
    const [pb] = await adminSql<{ id: number }[]>`
      insert into plaid_items (user_id, institution_id, institution_name,
        access_token_encrypted, item_id)
      values (${userB}, 'ins_b', 'Bank B', 'enc', ${"item-b-" + SUFFIX})
      returning id`;
    itemA = pa.id;
    itemB = pb.id;

    await adminSql`insert into accounts (user_id, plaid_item_id, account_id,
        name, type) values (${userA}, ${itemA}, ${"acc-a-" + SUFFIX}, 'A acct', 'depository')`;
    await adminSql`insert into accounts (user_id, plaid_item_id, account_id,
        name, type) values (${userB}, ${itemB}, ${"acc-b-" + SUFFIX}, 'B acct', 'depository')`;

    await adminSql`insert into transactions (user_id, account_id, transaction_id,
        amount, date, name)
      values (${userA}, ${"acc-a-" + SUFFIX}, ${"txn-a-" + SUFFIX}, '10', '2026-01-01', 'A txn')`;
    await adminSql`insert into transactions (user_id, account_id, transaction_id,
        amount, date, name)
      values (${userB}, ${"acc-b-" + SUFFIX}, ${"txn-b-" + SUFFIX}, '20', '2026-01-01', 'B txn')`;

    await adminSql`insert into holdings (user_id, account_id, security_id, name,
        quantity, price, value)
      values (${userA}, ${"acc-a-" + SUFFIX}, 'sec-a', 'A hold', '1', '1', '1')`;
    await adminSql`insert into holdings (user_id, account_id, security_id, name,
        quantity, price, value)
      values (${userB}, ${"acc-b-" + SUFFIX}, 'sec-b', 'B hold', '1', '1', '1')`;

    // per-account balance + holding history snapshots
    await adminSql`insert into account_balance_snapshots (user_id, account_id,
        date, balance, type)
      values (${userA}, ${"acc-a-" + SUFFIX}, '2026-01-01', '100', 'depository')`;
    await adminSql`insert into account_balance_snapshots (user_id, account_id,
        date, balance, type)
      values (${userB}, ${"acc-b-" + SUFFIX}, '2026-01-01', '200', 'depository')`;
    await adminSql`insert into holding_snapshots (user_id, account_id,
        security_id, quantity, price, value, date)
      values (${userA}, ${"acc-a-" + SUFFIX}, 'sec-a', '1', '1', '1', '2026-01-01')`;
    await adminSql`insert into holding_snapshots (user_id, account_id,
        security_id, quantity, price, value, date)
      values (${userB}, ${"acc-b-" + SUFFIX}, 'sec-b', '1', '1', '1', '2026-01-01')`;

    // in-account investment transactions
    await adminSql`insert into investment_transactions (user_id, account_id,
        investment_transaction_id, date, name, amount, type)
      values (${userA}, ${"acc-a-" + SUFFIX}, ${"itx-a-" + SUFFIX}, '2026-01-01', 'A div', '-10', 'cash')`;
    await adminSql`insert into investment_transactions (user_id, account_id,
        investment_transaction_id, date, name, amount, type)
      values (${userB}, ${"acc-b-" + SUFFIX}, ${"itx-b-" + SUFFIX}, '2026-01-01', 'B div', '-20', 'cash')`;

    // remembered categories
    await adminSql`insert into category_memories (user_id, match_key, category,
        category_detailed)
      values (${userA}, 'a merchant', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES')`;
    await adminSql`insert into category_memories (user_id, match_key, category,
        category_detailed)
      values (${userB}, 'b merchant', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES')`;

    // FIRE plans
    await adminSql`insert into fire_plans (user_id, plan)
      values (${userA}, ${adminSql.json({ version: 1 })})`;
    await adminSql`insert into fire_plans (user_id, plan)
      values (${userB}, ${adminSql.json({ version: 1 })})`;

    // share links
    await adminSql`insert into share_links (user_id, token, include_net_worth)
      values (${userA}, ${"share-a-" + SUFFIX}, true)`;
    await adminSql`insert into share_links (user_id, token, include_net_worth)
      values (${userB}, ${"share-b-" + SUFFIX}, true)`;

    // user net worth snapshots
    await adminSql`insert into user_net_worth_snapshots (user_id, date,
        total_assets, total_liabilities, net_worth)
      values (${userA}, '2026-01-01', '100', '0', '100')`;
    await adminSql`insert into user_net_worth_snapshots (user_id, date,
        total_assets, total_liabilities, net_worth)
      values (${userB}, '2026-01-01', '200', '0', '200')`;

    // private net-worth coverage events
    await adminSql`insert into user_net_worth_coverage_events
        (user_id, effective_date, source_type, source_id,
         asset_adjustment, liability_adjustment)
      values (${userA}, '2026-01-02', 'plaid_account', ${"coverage-a-" + SUFFIX}, '100', '0')`;
    await adminSql`insert into user_net_worth_coverage_events
        (user_id, effective_date, source_type, source_id,
         asset_adjustment, liability_adjustment)
      values (${userB}, '2026-01-02', 'plaid_account', ${"coverage-b-" + SUFFIX}, '200', '0')`;

    // sessions
    await adminSql`insert into sessions (user_id, expires_at)
      values (${userA}, now() + interval '1 day')`;
    await adminSql`insert into sessions (user_id, expires_at)
      values (${userB}, now() + interval '1 day')`;

    // agent tokens, metadata-only events, and mutation receipts
    const [tokA] = await adminSql<{ id: string }[]>`
      insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at)
      values (${userA}, 'A token', ${"hash-a-" + SUFFIX}, 'omt_aaaa1111', ARRAY['net_worth:read'], now() + interval '30 days')
      returning id`;
    const [tokB] = await adminSql<{ id: string }[]>`
      insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at)
      values (${userB}, 'B token', ${"hash-b-" + SUFFIX}, 'omt_bbbb2222', ARRAY['net_worth:read'], now() + interval '30 days')
      returning id`;
    await adminSql`insert into agent_token_events (user_id, token_id, tool_name, outcome, request_id)
      values (${userA}, ${tokA.id}, 'get_net_worth', 'allowed', ${"req-a-" + SUFFIX})`;
    await adminSql`insert into agent_token_events (user_id, token_id, tool_name, outcome, request_id)
      values (${userB}, ${tokB.id}, 'get_net_worth', 'allowed', ${"req-b-" + SUFFIX})`;
    await adminSql`insert into agent_mutation_receipts (user_id, token_id, tool_name, idempotency_key, request_hash, response_payload)
      values (${userA}, ${tokA.id}, 'create_manual_account', ${"key-a-" + SUFFIX}, 'reqhash-a', ${adminSql.json({ ok: true })})`;
    await adminSql`insert into agent_mutation_receipts (user_id, token_id, tool_name, idempotency_key, request_hash, response_payload)
      values (${userB}, ${tokB.id}, 'create_manual_account', ${"key-b-" + SUFFIX}, 'reqhash-b', ${adminSql.json({ ok: true })})`;

    // group with A (owner) + B (member); C is not in it.
    const [g] = await adminSql<{ id: string }[]>`
      insert into groups (name, created_by) values ('Household', ${userA})
      returning id`;
    groupId = g.id;
    await adminSql`insert into group_members (group_id, user_id, role)
      values (${groupId}, ${userA}, 'owner')`;
    await adminSql`insert into group_members (group_id, user_id, role)
      values (${groupId}, ${userB}, 'member')`;
    await adminSql`insert into group_net_worth_snapshots (group_id, date,
        total_assets, total_liabilities, net_worth)
      values (${groupId}, '2026-01-01', '300', '0', '300')`;
  });

  afterAll(async () => {
    if (adminSql) {
      await adminSql`delete from users where email in (${EMAIL_A}, ${EMAIL_B}, ${EMAIL_C})`;
      await adminSql.end();
    }
    if (appSql) await appSql.end();
  });

  // ────────────────────────────────────────────────────────────────────────
  // Per-user isolation. Every owned table is fail-closed with no GUC. For the
  // tables WITHOUT a group-read policy, A sees ONLY A's rows; the group-shared
  // tables (manual_accounts/plaid_items/accounts) are covered separately below
  // because A legitimately sees fellow member B's rows there.
  // ────────────────────────────────────────────────────────────────────────
  const allOwnedTables = [
    "manual_accounts",
    "plaid_items",
    "accounts",
    "transactions",
    "holdings",
    "share_links",
    "user_net_worth_snapshots",
    "user_net_worth_coverage_events",
    "account_balance_snapshots",
    "holding_snapshots",
    "investment_transactions",
    "category_memories",
    "fire_plans",
    "sessions",
    "agent_tokens",
    "agent_token_events",
    "agent_mutation_receipts",
  ] as const;

  // Tables with NO group-read policy: A must see ONLY A's rows.
  const strictlyPrivateTables = [
    "transactions",
    "holdings",
    "share_links",
    "user_net_worth_snapshots",
    "user_net_worth_coverage_events",
    "account_balance_snapshots",
    "holding_snapshots",
    "investment_transactions",
    "category_memories",
    "fire_plans",
    "sessions",
    "agent_tokens",
    "agent_token_events",
    "agent_mutation_receipts",
  ] as const;

  for (const table of strictlyPrivateTables) {
    it(`${table}: A sees only A's rows; B's rows are invisible`, async () => {
      const rows = await asUser(userA, (tx) =>
        tx`select user_id from ${tx(table)}`
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.user_id).toBe(userA);
    });
  }

  for (const table of allOwnedTables) {
    it(`${table}: fail-closed — no GUC returns 0 rows`, async () => {
      const rows = await asNobody((tx) => tx`select * from ${tx(table)}`);
      expect(rows).toHaveLength(0);
    });
  }

  it("manual_accounts: WITH CHECK rejects inserting a row owned by B", async () => {
    await expect(
      asUser(userA, (tx) =>
        tx`insert into manual_accounts (user_id, name, type, balance)
           values (${userB}, 'sneaky', 'asset', '1')`
      )
    ).rejects.toThrow(/row-level security/);
  });

  it("user_net_worth_coverage_events: WITH CHECK rejects another user's row", async () => {
    await expect(
      asUser(userA, (tx) =>
        tx`insert into user_net_worth_coverage_events
             (user_id, effective_date, source_type, source_id,
              asset_adjustment, liability_adjustment)
           values (${userB}, '2026-01-03', 'manual_account',
                   ${"sneaky-coverage-" + SUFFIX}, '1', '0')`
      )
    ).rejects.toThrow(/row-level security/);
  });

  it("category_memories: WITH CHECK rejects a memory owned by B", async () => {
    await expect(
      asUser(userA, (tx) =>
        tx`insert into category_memories (user_id, match_key, category, category_detailed)
           values (${userB}, 'sneaky', 'FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES')`
      )
    ).rejects.toThrow(/row-level security/);
  });

  it("fire_plans: WITH CHECK rejects writing B's plan, and a group member cannot read it", async () => {
    await expect(
      asUser(userA, (tx) =>
        tx`insert into fire_plans (user_id, plan) values (${userB}, ${tx.json({ version: 1 })})
           on conflict (user_id) do update set plan = excluded.plan`
      )
    ).rejects.toThrow(/row-level security/);
    const seen = await asUser(userA, (tx) => tx`select user_id from fire_plans where user_id = ${userB}`);
    expect(seen).toHaveLength(0);
  });

  it("transactions: A can set its own category choice but cannot touch B's", async () => {
    const own = await asUser(userA, (tx) =>
      tx`update transactions set user_category = 'INCOME', user_category_detailed = 'INCOME_SALARY'
         where transaction_id = ${"txn-a-" + SUFFIX} returning id`
    );
    expect(own).toHaveLength(1);
    const other = await asUser(userA, (tx) =>
      tx`update transactions set user_category = 'INCOME', user_category_detailed = 'INCOME_SALARY'
         where transaction_id = ${"txn-b-" + SUFFIX} returning id`
    );
    expect(other).toHaveLength(0);
  });

  it("leak proof: superuser sees BOTH A's and B's manual accounts", async () => {
    const rows = await adminSql<{ user_id: string }[]>`
      select user_id from manual_accounts where user_id in (${userA}, ${userB})`;
    const ids = rows.map((r) => r.user_id);
    expect(ids).toContain(userA);
    expect(ids).toContain(userB);
  });

  // ────────────────────────────────────────────────────────────────────────
  // users: own row + group-read of fellow members; outsider cannot read.
  // ────────────────────────────────────────────────────────────────────────
  it("users: A reads its own row", async () => {
    const rows = await asUser(userA, (tx) =>
      tx`select id from users where id = ${userA}`
    );
    expect(rows).toHaveLength(1);
  });

  it("users: A (group with B) can read fellow member B's row", async () => {
    const rows = await asUser(userA, (tx) =>
      tx`select id from users where id = ${userB}`
    );
    expect(rows).toHaveLength(1);
  });

  it("users: A cannot read outsider C's row", async () => {
    const rows = await asUser(userA, (tx) =>
      tx`select id from users where id = ${userC}`
    );
    expect(rows).toHaveLength(0);
  });

  // ────────────────────────────────────────────────────────────────────────
  // group_members: a member reads the whole group; no recursion lockout.
  // ────────────────────────────────────────────────────────────────────────
  it("group_members: B can list ALL members of its group (no recursion lockout)", async () => {
    const rows = await asUser(userB, (tx) =>
      tx`select user_id from group_members where group_id = ${groupId}`
    );
    expect(rows.length).toBe(2);
    const ids = rows.map((r) => r.user_id);
    expect(ids).toContain(userA);
    expect(ids).toContain(userB);
  });

  it("group_members: outsider C sees no rows of A&B's group", async () => {
    const rows = await asUser(userC, (tx) =>
      tx`select user_id from group_members where group_id = ${groupId}`
    );
    expect(rows).toHaveLength(0);
  });

  // ────────────────────────────────────────────────────────────────────────
  // groups / group_net_worth_snapshots: members only.
  // ────────────────────────────────────────────────────────────────────────
  it("groups: member B sees the group; outsider C does not", async () => {
    const asB = await asUser(userB, (tx) =>
      tx`select id from groups where id = ${groupId}`
    );
    expect(asB).toHaveLength(1);
    const asC = await asUser(userC, (tx) =>
      tx`select id from groups where id = ${groupId}`
    );
    expect(asC).toHaveLength(0);
  });

  it("group_net_worth_snapshots: member sees them; outsider does not", async () => {
    const asB = await asUser(userB, (tx) =>
      tx`select id from group_net_worth_snapshots where group_id = ${groupId}`
    );
    expect(asB.length).toBeGreaterThan(0);
    const asC = await asUser(userC, (tx) =>
      tx`select id from group_net_worth_snapshots where group_id = ${groupId}`
    );
    expect(asC).toHaveLength(0);
  });

  // ────────────────────────────────────────────────────────────────────────
  // Group cross-member financial reads: A and B share a group, so A sees B's
  // accounts/manual_accounts/plaid_items; outsider C does not.
  // ────────────────────────────────────────────────────────────────────────
  it("accounts_group_read: A can read fellow member B's accounts", async () => {
    const rows = await asUser(userA, (tx) =>
      tx`select user_id from accounts where user_id = ${userB}`
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("manual_accounts_group_read: A can read fellow member B's manual accounts", async () => {
    const rows = await asUser(userA, (tx) =>
      tx`select user_id from manual_accounts where user_id = ${userB}`
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("plaid_items_group_read: A can read fellow member B's plaid items", async () => {
    const rows = await asUser(userA, (tx) =>
      tx`select user_id from plaid_items where user_id = ${userB}`
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("outsider C cannot read A's accounts via group read", async () => {
    const rows = await asUser(userC, (tx) =>
      tx`select user_id from accounts where user_id = ${userA}`
    );
    expect(rows).toHaveLength(0);
  });

  // ────────────────────────────────────────────────────────────────────────
  // SECURITY DEFINER functions: callable by app_user with NO GUC set.
  // ────────────────────────────────────────────────────────────────────────
  it("resolve_share_link + owner-context read returns the owner's data", async () => {
    const link = await asNobody((tx) =>
      tx`select * from resolve_share_link(${"share-a-" + SUFFIX})`
    );
    expect(link).toHaveLength(1);
    expect(link[0].user_id).toBe(userA);

    // Reading the owner's snapshots while impersonating the owner works.
    const snaps = await asUser(userA, (tx) =>
      tx`select net_worth from user_net_worth_snapshots where user_id = ${userA}`
    );
    expect(snaps.length).toBeGreaterThan(0);
  });

  it("resolve_invitation returns safe public fields for a valid invite", async () => {
    const token = "invite-" + SUFFIX;
    await adminSql`insert into group_invitations (group_id, invited_by, token,
        expires_at)
      values (${groupId}, ${userA}, ${token}, now() + interval '1 day')`;

    const rows = await asNobody((tx) =>
      tx`select * from resolve_invitation(${token})`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].group_id).toBe(groupId);
    expect(rows[0].inviter_name).toBe("A");
    expect(rows[0].accepted_at).toBeNull();
  });

  it("accept_invitation: typed errors + happy path bootstrap a membership", async () => {
    // NOT_FOUND for a bogus token.
    await expect(
      asNobody((tx) => tx`select accept_invitation(${"nope-" + SUFFIX}, ${userC})`)
    ).rejects.toThrow(/NOT_FOUND/);

    // Happy path: C accepts an invitation and becomes a member.
    const token = "accept-" + SUFFIX;
    await adminSql`insert into group_invitations (group_id, invited_by, token,
        expires_at)
      values (${groupId}, ${userA}, ${token}, now() + interval '1 day')`;

    await asNobody((tx) => tx`select accept_invitation(${token}, ${userC})`);

    const members = await adminSql<{ user_id: string }[]>`
      select user_id from group_members where group_id = ${groupId}`;
    expect(members.map((m) => m.user_id)).toContain(userC);

    // ALREADY_ACCEPTED if C tries the same token again.
    await expect(
      asNobody((tx) => tx`select accept_invitation(${token}, ${userC})`)
    ).rejects.toThrow(/ALREADY_ACCEPTED/);

    // Clean up so later assertions about group composition stay stable.
    await adminSql`delete from group_members where user_id = ${userC}`;
  });

  it("resolve_item_owner + webhook-style write under owner context", async () => {
    const owner = await asNobody((tx) =>
      tx`select resolve_item_owner(${"item-a-" + SUFFIX}) as user_id`
    );
    expect(owner[0].user_id).toBe(userA);

    // Impersonating the owner, an UPDATE of the owner's item passes WITH CHECK.
    await asUser(userA, (tx) =>
      tx`update plaid_items set error_code = 'TEST' where id = ${itemA}`
    );
    const [row] = await adminSql<{ error_code: string }[]>`
      select error_code from plaid_items where id = ${itemA}`;
    expect(row.error_code).toBe("TEST");
  });

  it("session + login definers are callable by app_user with NO GUC", async () => {
    // lookup_user_for_login finds A by email pre-auth.
    const login = await asNobody((tx) =>
      tx`select * from lookup_user_for_login(${EMAIL_A})`
    );
    expect(login).toHaveLength(1);
    expect(login[0].id).toBe(userA);

    // create_session / lookup_session / slide_session / delete_session cycle.
    const created = await asNobody((tx) =>
      tx`select create_session(${userA}, now() + interval '1 day', false) as id`
    );
    const sessionId = created[0].id as string;

    const looked = await asNobody((tx) =>
      tx`select * from lookup_session(${sessionId})`
    );
    expect(looked).toHaveLength(1);
    expect(looked[0].user_id).toBe(userA);

    await asNobody((tx) =>
      tx`select slide_session(${sessionId}, now() + interval '2 days')`
    );
    await asNobody((tx) => tx`select delete_session(${sessionId})`);

    const after = await asNobody((tx) =>
      tx`select * from lookup_session(${sessionId})`
    );
    expect(after).toHaveLength(0);
  });

  it("remove_group_member: owner removes a member; non-owner is denied", async () => {
    // Add a throwaway member D to the group.
    const [d] = await adminSql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values (${"rls-d-" + SUFFIX + "@example.com"}, 'x', 'D') returning id`;
    const userD = d.id;
    await adminSql`insert into group_members (group_id, user_id, role)
      values (${groupId}, ${userD}, 'member')`;

    // Member B (not owner) cannot remove D.
    await expect(
      asUser(userB, (tx) =>
        tx`select remove_group_member(${groupId}, ${userD}, ${userB})`
      )
    ).rejects.toThrow(/NOT_OWNER/);

    // Owner A can remove D.
    await asUser(userA, (tx) =>
      tx`select remove_group_member(${groupId}, ${userD}, ${userA})`
    );
    const left = await adminSql<{ user_id: string }[]>`
      select user_id from group_members where group_id = ${groupId} and user_id = ${userD}`;
    expect(left).toHaveLength(0);

    await adminSql`delete from users where id = ${userD}`;
  });

  // ────────────────────────────────────────────────────────────────────────
  // Agent tokens: owner-only forced RLS, resolve_agent_token, privileges,
  // membership loss, and cascade deletion.
  // ────────────────────────────────────────────────────────────────────────
  it("agent_tokens: WITH CHECK rejects inserting or reading another household member's token", async () => {
    await expect(
      asUser(userA, (tx) =>
        tx`insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at)
           values (${userB}, 'sneaky', ${"sneaky-hash-" + SUFFIX}, 'omt_sneak123', ARRAY['net_worth:read'], now() + interval '7 days')`
      )
    ).rejects.toThrow(/row-level security/);

    const seenByB = await asUser(userB, (tx) =>
      tx`select id from agent_tokens where user_id = ${userA}`
    );
    expect(seenByB).toHaveLength(0);
  });

  it("agent_tokens: explicit owner filter keeps personal accounts isolated even though group-read policy exists", async () => {
    // RLS alone exposes fellow member B's account row to A via accounts_group_read.
    const rlsVisible = await asUser(userA, (tx) =>
      tx`select user_id from accounts where user_id in (${userA}, ${userB})`
    );
    expect(rlsVisible.map((r) => r.user_id)).toContain(userB);

    // Explicit user_id filter (used by all personal MCP services) returns only A.
    const explicitOnly = await asUser(userA, (tx) =>
      tx`select user_id from accounts where user_id = ${userA}`
    );
    expect(explicitOnly.length).toBeGreaterThan(0);
    for (const r of explicitOnly) expect(r.user_id).toBe(userA);
  });

  it("resolve_agent_token: resolves active token, stamps last_used_at, and denies unknown/expired/revoked", async () => {
    const validHash = `resolve-valid-${SUFFIX}`;
    const expiredHash = `resolve-expired-${SUFFIX}`;
    const revokedHash = `resolve-revoked-${SUFFIX}`;

    await adminSql`insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at)
      values (${userA}, 'valid', ${validHash}, 'omt_valid111', ARRAY['net_worth:read', 'household:read'], now() + interval '7 days')`;
    await adminSql`insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, created_at, expires_at)
      values (${userA}, 'expired', ${expiredHash}, 'omt_expir111', ARRAY['net_worth:read'], now() - interval '2 days', now() - interval '1 day')`;
    await adminSql`insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at, revoked_at)
      values (${userA}, 'revoked', ${revokedHash}, 'omt_revok111', ARRAY['net_worth:read'], now() + interval '7 days', now())`;

    const resolved = await asNobody((tx) =>
      tx`select * from resolve_agent_token(${validHash})`
    );
    expect(resolved).toHaveLength(1);
    expect(resolved[0].user_id).toBe(userA);
    expect(resolved[0].scopes).toEqual(["net_worth:read", "household:read"]);

    const [stamped] = await adminSql<{ last_used_at: Date | null }[]>`
      select last_used_at from agent_tokens where token_hash = ${validHash}`;
    expect(stamped.last_used_at).not.toBeNull();

    expect(
      await asNobody((tx) => tx`select * from resolve_agent_token(${expiredHash})`)
    ).toHaveLength(0);
    expect(
      await asNobody((tx) => tx`select * from resolve_agent_token(${revokedHash})`)
    ).toHaveLength(0);
    expect(
      await asNobody((tx) => tx`select * from resolve_agent_token(${"nope-" + SUFFIX})`)
    ).toHaveLength(0);
  });

  it("agent_tokens: enforces CHECK constraints and app_user non-superuser/nobypassrls privileges", async () => {
    const [role] = await adminSql<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      select rolsuper, rolbypassrls from pg_roles where rolname = 'app_user'`;
    expect(role.rolsuper).toBe(false);
    expect(role.rolbypassrls).toBe(false);

    // Check empty scopes rejected
    await expect(
      adminSql`insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at)
        values (${userA}, 'empty', ${"empty-" + SUFFIX}, 'omt_empty111', ARRAY[]::text[], now() + interval '7 days')`
    ).rejects.toThrow();

    // Check invalid event outcome rejected
    const [tok] = await adminSql<{ id: string }[]>`
      select id from agent_tokens where user_id = ${userA} limit 1`;
    await expect(
      adminSql`insert into agent_token_events (user_id, token_id, tool_name, outcome, request_id)
        values (${userA}, ${tok.id}, 'get_net_worth', 'bogus', 'req-bogus')`
    ).rejects.toThrow();

    // Check public/anon/authenticated have no privileges on agent tables or resolver
    const [pubAccess] = await adminSql<{ can_select: boolean }[]>`
      select has_table_privilege('public', 'agent_tokens', 'SELECT') as can_select`;
    expect(pubAccess.can_select).toBe(false);
    const [pubExec] = await adminSql<{ can_exec: boolean }[]>`
      select has_function_privilege('public', 'resolve_agent_token(text)', 'EXECUTE') as can_exec`;
    expect(pubExec.can_exec).toBe(false);

    const optionalRoles = await adminSql<{ rolname: string }[]>`
      select rolname from pg_roles where rolname in ('anon', 'authenticated')`;
    for (const r of optionalRoles) {
      const [tbl] = await adminSql<{ can_select: boolean }[]>`
        select has_table_privilege(${r.rolname}, 'agent_tokens', 'SELECT') as can_select`;
      expect(tbl.can_select).toBe(false);
      const [fn] = await adminSql<{ can_exec: boolean }[]>`
        select has_function_privilege(${r.rolname}, 'resolve_agent_token(text)', 'EXECUTE') as can_exec`;
      expect(fn.can_exec).toBe(false);
    }
  });

  it("household membership loss immediately revokes access to fellow member rows and group snapshots", async () => {
    const [tempUser] = await adminSql<{ id: string }[]>`
      insert into users (email, password_hash, display_name)
      values (${"rls-temp-" + SUFFIX + "@example.com"}, 'x', 'Temp') returning id`;
    const tempId = tempUser.id;
    await adminSql`insert into group_members (group_id, user_id, role)
      values (${groupId}, ${tempId}, 'member')`;
    await adminSql`insert into agent_tokens (user_id, label, token_hash, token_prefix, scopes, expires_at)
      values (${tempId}, 'temp', ${"temp-hash-" + SUFFIX}, 'omt_temp1111', ARRAY['household:read'], now() + interval '7 days')`;

    // While member: can see group snapshots and A's account
    const beforeSnaps = await asUser(tempId, (tx) =>
      tx`select id from group_net_worth_snapshots where group_id = ${groupId}`
    );
    expect(beforeSnaps.length).toBeGreaterThan(0);

    // Remove from group -> immediate loss of access
    await adminSql`delete from group_members where group_id = ${groupId} and user_id = ${tempId}`;
    const afterSnaps = await asUser(tempId, (tx) =>
      tx`select id from group_net_worth_snapshots where group_id = ${groupId}`
    );
    expect(afterSnaps).toHaveLength(0);
    const afterAccounts = await asUser(tempId, (tx) =>
      tx`select user_id from accounts where user_id = ${userA}`
    );
    expect(afterAccounts).toHaveLength(0);

    // Cascade delete removes user's agent_tokens
    await adminSql`delete from users where id = ${tempId}`;
    const remainingTokens = await adminSql`
      select id from agent_tokens where user_id = ${tempId}`;
    expect(remainingTokens).toHaveLength(0);
  });

  it("agent_mutation_receipts: supports advisory-locked idempotent replay and conflict detection as app_user", async () => {
    const [tok] = await adminSql<{ id: string }[]>`
      select id from agent_tokens where user_id = ${userA} limit 1`;
    const idemKey = `idem-lock-${SUFFIX}`;
    const lockKey = `${userA}:create_manual_account:${idemKey}`;

    const runAttempt = (requestHash: string) =>
      asUser(userA, async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const existing = await tx<{ request_hash: string; response_payload: Record<string, unknown> }[]>`
          select request_hash, response_payload from agent_mutation_receipts
          where user_id = ${userA} and tool_name = 'create_manual_account' and idempotency_key = ${idemKey}
          limit 1`;
        if (existing.length > 0) {
          return existing[0].request_hash === requestHash
            ? { status: "replayed" as const }
            : { status: "conflict" as const };
        }
        await tx`insert into agent_mutation_receipts
            (user_id, token_id, tool_name, idempotency_key, request_hash, response_payload)
          values (${userA}, ${tok.id}, 'create_manual_account', ${idemKey}, ${requestHash}, ${tx.json({ id: 1 })})`;
        return { status: "executed" as const };
      });

    const [r1, r2] = await Promise.all([runAttempt("hash-1"), runAttempt("hash-1")]);
    expect([r1.status, r2.status].sort()).toEqual(["executed", "replayed"]);
    expect((await runAttempt("hash-2")).status).toBe("conflict");

    // Fellow member B cannot see A's receipt
    const seenByB = await asUser(userB, (tx) =>
      tx`select id from agent_mutation_receipts where idempotency_key = ${idemKey}`
    );
    expect(seenByB).toHaveLength(0);
  });

  // ────────────────────────────────────────────────────────────────────────
  // Migration 0018: Otter ID passwordless users, safe linking, and OAuth
  // agent_token_events / agent_mutation_receipts under forced RLS.
  // ────────────────────────────────────────────────────────────────────────
  it("users_auth_factor_present: rejects missing both factors and allows Google-only users", async () => {
    await expect(
      adminSql`insert into users (email, password_hash, otter_id_sub, display_name)
        values (${"nofactor-" + SUFFIX + "@example.com"}, NULL, NULL, 'None')`
    ).rejects.toThrow(/users_auth_factor_present/);

    const oidSub = `oid-only-${SUFFIX}`;
    const oidEmail = `oid-only-${SUFFIX}@example.com`;
    const created = await asNobody((tx) =>
      tx`select * from create_otter_id_user(${oidSub}, ${oidEmail}, 'Oid Only', now())`
    );
    expect(created).toHaveLength(1);
    expect(created[0].email).toBe(oidEmail);

    const lookedBySub = await asNobody((tx) =>
      tx`select * from lookup_user_for_otter_id(${oidSub}, 'different@example.com')`
    );
    expect(lookedBySub).toHaveLength(1);
    expect(lookedBySub[0].match_kind).toBe("sub");
    expect(lookedBySub[0].has_password).toBe(false);

    // Email collision with unlinked password user A must refuse auto-creation.
    const collision = await asNobody((tx) =>
      tx`select * from lookup_user_for_otter_id(${"other-sub-" + SUFFIX}, ${EMAIL_A.toUpperCase()})`
    );
    expect(collision).toHaveLength(1);
    expect(collision[0].match_kind).toBe("email_collision");
    expect(collision[0].has_password).toBe(true);
    await expect(
      asNobody((tx) =>
        tx`select * from create_otter_id_user(${"other-sub-" + SUFFIX}, ${EMAIL_A}, 'Impostor', now())`
      )
    ).rejects.toThrow(/EMAIL_COLLISION/);

    // Explicit link_user_otter_id binds C safely and rejects conflicts.
    const cSub = `oid-c-${SUFFIX}`;
    await asNobody((tx) => tx`select link_user_otter_id(${userC}::uuid, ${cSub})`);
    await expect(
      asNobody((tx) => tx`select link_user_otter_id(${userC}::uuid, ${"other-" + SUFFIX})`)
    ).rejects.toThrow(/USER_ALREADY_LINKED/);
    await expect(
      asNobody((tx) => tx`select link_user_otter_id(${userA}::uuid, ${cSub})`)
    ).rejects.toThrow(/SUB_ALREADY_LINKED/);

    await adminSql`delete from users where id = ${created[0].id}`;
  });

  it("otter_id definers revoke PUBLIC/anon/authenticated and isolate oauth_client_id events & receipts", async () => {
    const fns = [
      "lookup_user_for_otter_id(text, text)",
      "create_otter_id_user(text, text, text, timestamptz)",
      "link_user_otter_id(uuid, text)",
    ];
    for (const fn of fns) {
      const [pubExec] = await adminSql<{ can_exec: boolean }[]>`
        select has_function_privilege('public', ${fn}, 'EXECUTE') as can_exec`;
      expect(pubExec.can_exec).toBe(false);
    }

    // Actor check rejects NULL/NULL on both agent_token_events and agent_mutation_receipts.
    await expect(
      adminSql`insert into agent_token_events (user_id, token_id, oauth_client_id, tool_name, outcome, request_id)
        values (${userA}, NULL, NULL, 'get_net_worth', 'allowed', ${"bad-actor-" + SUFFIX})`
    ).rejects.toThrow(/agent_token_events_actor_check/);
    await expect(
      adminSql`insert into agent_mutation_receipts (user_id, token_id, oauth_client_id, tool_name, idempotency_key, request_hash, response_payload)
        values (${userA}, NULL, NULL, 'create_manual_account', ${"bad-idem-" + SUFFIX}, 'h', ${adminSql.json({ ok: true })})`
    ).rejects.toThrow(/agent_mutation_receipts_actor_check/);

    // OAuth actor rows work under forced RLS and stay invisible to fellow household member B.
    const oauthReqId = `oauth-req-${SUFFIX}`;
    const oauthIdem = `oauth-idem-${SUFFIX}`;
    await asUser(userA, (tx) =>
      tx`insert into agent_token_events (user_id, token_id, oauth_client_id, tool_name, outcome, request_id)
        values (${userA}, NULL, 'otter-server', 'get_net_worth', 'allowed', ${oauthReqId})`
    );
    await asUser(userA, (tx) =>
      tx`insert into agent_mutation_receipts (user_id, token_id, oauth_client_id, tool_name, idempotency_key, request_hash, response_payload)
        values (${userA}, NULL, 'otter-server', 'create_manual_account', ${oauthIdem}, 'h', ${tx.json({ ok: true })})`
    );

    const bEvents = await asUser(userB, (tx) =>
      tx`select id from agent_token_events where request_id = ${oauthReqId}`
    );
    const bReceipts = await asUser(userB, (tx) =>
      tx`select id from agent_mutation_receipts where idempotency_key = ${oauthIdem}`
    );
    expect(bEvents).toHaveLength(0);
    expect(bReceipts).toHaveLength(0);
  });

  // ────────────────────────────────────────────────────────────────────────
  // Migration 0019: Archetype 2 native device_sessions under forced RLS.
  // ────────────────────────────────────────────────────────────────────────
  it("device_sessions isolates rows across users and definers revoke PUBLIC execute", async () => {
    const fns = [
      "lookup_device_session(text)",
      "upsert_device_session(uuid, text, text, text)",
      "touch_device_session(uuid)",
      "delete_device_session(uuid, uuid)",
      "revoke_device_sessions_by_sub(text)",
    ];
    for (const fn of fns) {
      const [pubExec] = await adminSql<{ can_exec: boolean }[]>`
        select has_function_privilege('public', ${fn}, 'EXECUTE') as can_exec`;
      expect(pubExec.can_exec).toBe(false);
    }

    const hashA = `a-${SUFFIX}`.padEnd(64, "0").slice(0, 64);
    const subA = `sub-a-${SUFFIX}`;
    const created = await asNobody((tx) =>
      tx`select * from upsert_device_session(${userA}::uuid, ${subA}, ${hashA}, 'Phone A')`
    );
    expect(created).toHaveLength(1);

    const bRows = await asUser(userB, (tx) =>
      tx`select id from device_sessions where id = ${created[0].id}`
    );
    expect(bRows).toHaveLength(0);

    const aRows = await asUser(userA, (tx) =>
      tx`select id from device_sessions where id = ${created[0].id}`
    );
    expect(aRows).toHaveLength(1);

    const removed = await asNobody((tx) =>
      tx`select revoke_device_sessions_by_sub(${subA}) as removed`
    );
    expect(Number(removed[0].removed)).toBeGreaterThanOrEqual(1);
  });
});
