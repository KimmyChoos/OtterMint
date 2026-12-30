CREATE TABLE "device_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"otter_id_sub" text NOT NULL,
	"key_hash" text NOT NULL,
	"phone_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_sessions_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
ALTER TABLE "device_sessions" ADD CONSTRAINT "device_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_device_sessions_user_id" ON "device_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_device_sessions_otter_id_sub" ON "device_sessions" USING btree ("otter_id_sub");
--> statement-breakpoint
-- Hand-written RLS policies and narrow SECURITY DEFINER pre-auth helpers for
-- Archetype 2 native iOS Keychain device sessions. NEVER run `npm run db:push`.
GRANT SELECT, INSERT, UPDATE, DELETE ON device_sessions TO app_user;
--> statement-breakpoint
ALTER TABLE device_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE device_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS device_sessions_isolation ON device_sessions;
--> statement-breakpoint
CREATE POLICY device_sessions_isolation ON device_sessions
  FOR ALL TO app_user
  USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lookup_device_session(p_key_hash text)
RETURNS TABLE(
  id uuid,
  user_id uuid,
  otter_id_sub text,
  phone_name text,
  created_at timestamptz,
  last_seen_at timestamptz
)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT ds.id, ds.user_id, ds.otter_id_sub, ds.phone_name, ds.created_at, ds.last_seen_at
  FROM device_sessions ds
  WHERE ds.key_hash = p_key_hash
  LIMIT 1;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION upsert_device_session(
  p_user_id uuid,
  p_otter_id_sub text,
  p_key_hash text,
  p_phone_name text
)
RETURNS TABLE(
  id uuid,
  created_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public AS $$
BEGIN
  DELETE FROM device_sessions WHERE key_hash = p_key_hash;

  RETURN QUERY
    INSERT INTO device_sessions (user_id, otter_id_sub, key_hash, phone_name, created_at, last_seen_at)
    VALUES (p_user_id, p_otter_id_sub, p_key_hash, left(COALESCE(NULLIF(trim(p_phone_name), ''), 'iPhone'), 60), now(), now())
    RETURNING device_sessions.id, device_sessions.created_at;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION touch_device_session(p_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER VOLATILE SET search_path = public AS $$
  UPDATE device_sessions SET last_seen_at = now() WHERE id = p_id;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION delete_device_session(
  p_id uuid,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM device_sessions
  WHERE id = p_id AND user_id = p_user_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION revoke_device_sessions_by_sub(p_sub text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER VOLATILE SET search_path = public AS $$
DECLARE
  v_device_count integer := 0;
  v_legacy_count integer := 0;
BEGIN
  DELETE FROM device_sessions WHERE otter_id_sub = p_sub;
  GET DIAGNOSTICS v_device_count = ROW_COUNT;

  DELETE FROM sessions
  WHERE user_id IN (SELECT u.id FROM users u WHERE u.otter_id_sub = p_sub);
  GET DIAGNOSTICS v_legacy_count = ROW_COUNT;

  RETURN v_device_count + v_legacy_count;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lookup_device_session(text) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION upsert_device_session(uuid, text, text, text) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION touch_device_session(uuid) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION delete_device_session(uuid, uuid) FROM public;
--> statement-breakpoint
REVOKE ALL ON FUNCTION revoke_device_sessions_by_sub(text) FROM public;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION lookup_device_session(text) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION upsert_device_session(uuid, text, text, text) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION touch_device_session(uuid) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION delete_device_session(uuid, uuid) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION revoke_device_sessions_by_sub(text) FROM anon';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION lookup_device_session(text) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION upsert_device_session(uuid, text, text, text) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION touch_device_session(uuid) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION delete_device_session(uuid, uuid) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION revoke_device_sessions_by_sub(text) FROM authenticated';
  END IF;
END $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lookup_device_session(text) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION upsert_device_session(uuid, text, text, text) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION touch_device_session(uuid) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION delete_device_session(uuid, uuid) TO app_user;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION revoke_device_sessions_by_sub(text) TO app_user;
