CREATE TABLE "agent_mutation_receipts" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_mutation_receipts_user_tool_key_unique" UNIQUE("user_id","tool_name","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "agent_token_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"outcome" text NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "agent_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "agent_mutation_receipts" ADD CONSTRAINT "agent_mutation_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_mutation_receipts" ADD CONSTRAINT "agent_mutation_receipts_token_id_agent_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."agent_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_token_events" ADD CONSTRAINT "agent_token_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_token_events" ADD CONSTRAINT "agent_token_events_token_id_agent_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."agent_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_agent_mutation_receipts_token_id" ON "agent_mutation_receipts" USING btree ("token_id");--> statement-breakpoint
CREATE INDEX "idx_agent_token_events_user_created" ON "agent_token_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_agent_token_events_token_created" ON "agent_token_events" USING btree ("token_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_agent_tokens_user_id" ON "agent_tokens" USING btree ("user_id");
--> statement-breakpoint
-- Hand-written constraints, privilege revocations, forced owner-only RLS,
-- and pre-auth SECURITY DEFINER token resolution. NEVER run `npm run db:push`.
ALTER TABLE "agent_tokens"
  ADD CONSTRAINT "agent_tokens_scopes_nonempty"
  CHECK (cardinality("scopes") > 0);
--> statement-breakpoint
ALTER TABLE "agent_tokens"
  ADD CONSTRAINT "agent_tokens_expires_after_created"
  CHECK ("expires_at" > "created_at");
--> statement-breakpoint
ALTER TABLE "agent_token_events"
  ADD CONSTRAINT "agent_token_events_outcome_check"
  CHECK ("outcome" IN ('allowed', 'denied', 'error', 'rate_limited'));
--> statement-breakpoint
REVOKE ALL ON TABLE "agent_tokens", "agent_token_events", "agent_mutation_receipts" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON SEQUENCE "agent_token_events_id_seq", "agent_mutation_receipts_id_seq" FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE "agent_tokens", "agent_token_events", "agent_mutation_receipts" FROM anon';
    EXECUTE 'REVOKE ALL ON SEQUENCE "agent_token_events_id_seq", "agent_mutation_receipts_id_seq" FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE "agent_tokens", "agent_token_events", "agent_mutation_receipts" FROM authenticated';
    EXECUTE 'REVOKE ALL ON SEQUENCE "agent_token_events_id_seq", "agent_mutation_receipts_id_seq" FROM authenticated';
  END IF;
END $$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_tokens", "agent_token_events", "agent_mutation_receipts" TO app_user;
--> statement-breakpoint
GRANT USAGE, SELECT ON SEQUENCE "agent_token_events_id_seq", "agent_mutation_receipts_id_seq" TO app_user;
--> statement-breakpoint
ALTER TABLE "agent_tokens" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_tokens" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "agent_tokens_isolation" ON "agent_tokens";
--> statement-breakpoint
CREATE POLICY "agent_tokens_isolation"
  ON "agent_tokens"
  FOR ALL TO app_user
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
ALTER TABLE "agent_token_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_token_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "agent_token_events_isolation" ON "agent_token_events";
--> statement-breakpoint
CREATE POLICY "agent_token_events_isolation"
  ON "agent_token_events"
  FOR ALL TO app_user
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
ALTER TABLE "agent_mutation_receipts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_mutation_receipts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "agent_mutation_receipts_isolation" ON "agent_mutation_receipts";
--> statement-breakpoint
CREATE POLICY "agent_mutation_receipts_isolation"
  ON "agent_mutation_receipts"
  FOR ALL TO app_user
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
-- Pre-auth bearer token lookup for /api/mcp. Enforces revocation and expiry
-- inside the database and atomically stamps last_used_at.
CREATE OR REPLACE FUNCTION resolve_agent_token(p_token_hash text)
RETURNS TABLE(
  id uuid,
  user_id uuid,
  label text,
  token_prefix text,
  scopes text[],
  expires_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public AS $$
BEGIN
  RETURN QUERY
    UPDATE agent_tokens AS t
    SET last_used_at = now()
    WHERE t.token_hash = p_token_hash
      AND t.revoked_at IS NULL
      AND t.expires_at > now()
    RETURNING t.id, t.user_id, t.label, t.token_prefix, t.scopes, t.expires_at;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_agent_token(text) FROM public;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION resolve_agent_token(text) FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION resolve_agent_token(text) FROM authenticated';
  END IF;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolve_agent_token(text) TO app_user;