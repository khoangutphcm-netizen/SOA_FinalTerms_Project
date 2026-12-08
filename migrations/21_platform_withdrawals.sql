BEGIN;
CREATE TABLE IF NOT EXISTS public.platform_withdrawals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
