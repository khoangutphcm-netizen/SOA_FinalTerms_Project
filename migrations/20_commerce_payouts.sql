BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.seller_payouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.platform_treasury(order_id),
    seller_id uuid NOT NULL,
    amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
    state text NOT NULL DEFAULT 'REQUESTED' CHECK (state IN ('REQUESTED','PAID','CANCELLED')),
    reference text UNIQUE,
    requested_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    decided_by uuid,
    reason text,
    CHECK ((state='PAID') = (reference IS NOT NULL)),
    CHECK ((state='REQUESTED') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS seller_payouts_one_active_idx ON public.seller_payouts(order_id)
WHERE state IN ('REQUESTED','PAID');
CREATE INDEX IF NOT EXISTS seller_payouts_seller_idx ON public.seller_payouts(seller_id,requested_at DESC);
CREATE INDEX IF NOT EXISTS seller_payouts_state_idx ON public.seller_payouts(state,requested_at DESC);

COMMIT;
