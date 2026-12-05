BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.asset_fingerprints (
    asset_id uuid PRIMARY KEY REFERENCES public.assets(id) ON DELETE CASCADE,
    sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
    phash64 bit(64),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS asset_fingerprints_sha256_idx ON public.asset_fingerprints(sha256);
COMMIT;
