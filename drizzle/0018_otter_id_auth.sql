ALTER TABLE "agent_mutation_receipts" ALTER COLUMN "token_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_token_events" ALTER COLUMN "token_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_mutation_receipts" ADD COLUMN "oauth_client_id" text;--> statement-breakpoint
ALTER TABLE "agent_token_events" ADD COLUMN "oauth_client_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "reauthenticated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "otter_id_sub" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "otter_id_linked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_otter_id_sub_unique" UNIQUE("otter_id_sub");
--> statement-breakpoint
-- Hand-written constraints and narrow SECURITY DEFINER pre-auth helpers for
-- Otter ID sign-in, safe password-verified account linking, and OAuth /api/mcp
-- audit/idempotency records. NEVER run `npm run db:push`.
ALTER TABLE "users"
  ADD CONSTRAINT "users_auth_factor_present"
  CHECK ("password_hash" IS NOT NULL OR "otter_id_sub" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "agent_token_events"
  ADD CONSTRAINT "agent_token_events_actor_check"
  CHECK ("token_id" IS NOT NULL OR "oauth_client_id" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "agent_mutation_receipts"
  ADD CONSTRAINT "agent_mutation_receipts_actor_check"
  CHECK ("token_id" IS NOT NULL OR "oauth_client_id" IS NOT NULL);
--> statement-breakpoint
-- Look up an account by Otter ID subject first, and only check email collision
-- if no row is already bound to p_sub. Never auto-link by email.
CREATE OR REPLACE FUNCTION lookup_user_for_otter_id(
  p_sub text,
  p_email text
)
RETURNS TABLE(
  match_kind text,
  id uuid,
  email text,
  display_name text,
  mfa_enabled boolean,
  has_password boolean,
  otter_id_sub text
)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_email text := NULLIF(lower(trim(COALESCE(p_email, ''))), '');
BEGIN
  IF p_sub IS NOT NULL AND length(trim(p_sub)) > 0 THEN
    RETURN QUERY
      SELECT
        'sub'::text,
        u.id,
        u.email,
        u.display_name,
        u.mfa_enabled,
        (u.password_hash IS NOT NULL),
        u.otter_id_sub
      FROM users u
      WHERE u.otter_id_sub = p_sub
      LIMIT 1;
    IF FOUND THEN
      RETURN;
    END IF;
  END IF;

  IF v_email IS NOT NULL THEN
    RETURN QUERY
      SELECT
        'email_collision'::text,
        u.id,
        u.email,
        u.display_name,
        u.mfa_enabled,
        (u.password_hash IS NOT NULL),
        u.otter_id_sub
      FROM users u
      WHERE lower(u.email) = v_email
      LIMIT 1;
  END IF;
END;
$$;
--> statement-breakpoint
-- Create a passwordless Otter ID user only when the email is unused. Refuses
-- email collisions against existing password accounts.
CREATE OR REPLACE FUNCTION create_otter_id_user(
  p_sub text,
  p_email text,
  p_display_name text,
  p_consent_given_at timestamptz
)
RETURNS TABLE(
  id uuid,
  email text,
  display_name text,
  mfa_enabled boolean
)
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public AS $$
DECLARE
  v_sub text := trim(COALESCE(p_sub, ''));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_name text := left(COALESCE(NULLIF(trim(p_display_name), ''), split_part(v_email, '@', 1), 'Member'), 200);
BEGIN
  IF length(v_sub) = 0 THEN
    RAISE EXCEPTION 'INVALID_SUB';
  END IF;
  IF position('@' in v_email) = 0 THEN
    RAISE EXCEPTION 'INVALID_EMAIL';
  END IF;

  IF EXISTS (
    SELECT 1 FROM users u
    WHERE lower(u.email) = v_email
      AND u.otter_id_sub IS DISTINCT FROM v_sub
  ) THEN
    RAISE EXCEPTION 'EMAIL_COLLISION';
  END IF;

  RETURN QUERY
    INSERT INTO users (
      email,
      password_hash,
      display_name,
      consent_given_at,
      otter_id_sub,
      otter_id_linked_at
    )
    VALUES (
      v_email,
      NULL,
      v_name,
      COALESCE(p_consent_given_at, now()),
      v_sub,
      now()
    )
    ON CONFLICT (otter_id_sub) DO UPDATE
      SET updated_at = users.updated_at
    RETURNING users.id, users.email, users.display_name, users.mfa_enabled;
END;
$$;
--> statement-breakpoint
-- Permanently bind an Otter ID subject to an existing user after password
-- (+ MFA) verification has succeeded in application code.
CREATE OR REPLACE FUNCTION link_user_otter_id(
  p_user_id uuid,
  p_sub text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public AS $$
DECLARE
  v_sub text := trim(COALESCE(p_sub, ''));
  v_current_sub text;
BEGIN
  IF length(v_sub) = 0 THEN
    RAISE EXCEPTION 'INVALID_SUB';
  END IF;

  SELECT u.otter_id_sub INTO v_current_sub
  FROM users u
  WHERE u.id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;

  IF v_current_sub = v_sub THEN
    RETURN;
  END IF;

  IF v_current_sub IS NOT NULL THEN
    RAISE EXCEPTION 'USER_ALREADY_LINKED';
  END IF;

  IF EXISTS (
    SELECT 1 FROM users u
    WHERE u.otter_id_sub = v_sub
      AND u.id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'SUB_ALREADY_LINKED';
  END IF;

  UPDATE users
  SET otter_id_sub = v_sub,
      otter_id_linked_at = now(),
      updated_at = now()
  WHERE id = p_user_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lookup_user_for_otter_id(text, text) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION create_otter_id_user(text, text, text, timestamptz) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION link_user_otter_id(uuid, text) FROM public;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION lookup_user_for_otter_id(text, text) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION create_otter_id_user(text, text, text, timestamptz) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION link_user_otter_id(uuid, text) FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION lookup_user_for_otter_id(text, text) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION create_otter_id_user(text, text, text, timestamptz) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION link_user_otter_id(uuid, text) FROM authenticated';
  END IF;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lookup_user_for_otter_id(text, text) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION create_otter_id_user(text, text, text, timestamptz) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION link_user_otter_id(uuid, text) TO app_user;