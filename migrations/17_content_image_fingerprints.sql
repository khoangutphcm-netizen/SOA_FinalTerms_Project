BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.asset_blobs ADD COLUMN IF NOT EXISTS image_fingerprint bit(128);
CREATE INDEX IF NOT EXISTS asset_blobs_sha256_idx ON public.asset_blobs (sha256(body));

COMMIT;
