CREATE TABLE IF NOT EXISTS app_records (
  kind text NOT NULL,
  id text NOT NULL,
  scope text,
  status text,
  sort_key bigint NOT NULL DEFAULT 0,
  value text NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind,id)
);
CREATE INDEX IF NOT EXISTS app_records_scope_order ON app_records(kind,scope,sort_key DESC,id DESC);
CREATE INDEX IF NOT EXISTS app_records_status_order ON app_records(kind,status,sort_key DESC,id DESC);
ALTER TABLE app_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_records FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN EXECUTE 'REVOKE ALL ON app_records FROM anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN EXECUTE 'REVOKE ALL ON app_records FROM authenticated'; END IF;
END $$;
