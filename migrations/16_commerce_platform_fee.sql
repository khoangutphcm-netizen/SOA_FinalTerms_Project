BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS platform_fee_vnd bigint NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid='public.orders'::regclass AND conname='orders_platform_fee_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_platform_fee_check
      CHECK (platform_fee_vnd BETWEEN 0 AND amount_vnd);
  END IF;
END
$$;

COMMIT;
