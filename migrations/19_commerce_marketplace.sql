BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_status_check CHECK (
    status IN ('PENDING', 'PAID', 'FAILED', 'EXPIRED', 'REVIEW', 'REFUNDED')
);

CREATE TABLE IF NOT EXISTS public.platform_treasury (
    order_id uuid PRIMARY KEY REFERENCES public.orders(id),
    gross_vnd bigint NOT NULL CHECK (gross_vnd > 0),
    commission_bps integer NOT NULL CHECK (commission_bps BETWEEN 0 AND 10000),
    tax_bps integer NOT NULL CHECK (tax_bps BETWEEN 0 AND 10000),
    commission_vnd bigint NOT NULL CHECK (commission_vnd > 0),
    tax_vnd bigint NOT NULL CHECK (tax_vnd BETWEEN 0 AND commission_vnd),
    seller_vnd bigint NOT NULL CHECK (seller_vnd >= 0),
    state text NOT NULL DEFAULT 'HELD' CHECK (state IN ('HELD','DISPUTED','SETTLED','REFUNDED')),
    release_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (gross_vnd = commission_vnd + seller_vnd)
);
CREATE INDEX IF NOT EXISTS platform_treasury_review_idx ON public.platform_treasury(state,release_at);

ALTER TABLE public.wallet_entries ADD COLUMN IF NOT EXISTS refund_order_id uuid UNIQUE;
ALTER TABLE public.wallet_entries DROP CONSTRAINT IF EXISTS wallet_entries_refund_order_fk;
ALTER TABLE public.wallet_entries ADD CONSTRAINT wallet_entries_refund_order_fk
    FOREIGN KEY (refund_order_id, user_id, post_id) REFERENCES public.orders(id, buyer_id, post_id);
ALTER TABLE public.wallet_entries DROP CONSTRAINT IF EXISTS wallet_entries_kind_check;
ALTER TABLE public.wallet_entries ADD CONSTRAINT wallet_entries_kind_check CHECK (
    (refund_order_id IS NULL AND (
        (request_id IS NOT NULL AND order_id IS NULL AND sale_order_id IS NULL AND post_id IS NULL AND (
            (kind = 'TOP_UP' AND amount_vnd > 0 AND actor_id IS NULL)
            OR (kind = 'ADMIN_CREDIT' AND amount_vnd > 0 AND actor_id IS NOT NULL)
            OR (kind = 'ADMIN_DEBIT' AND amount_vnd < 0 AND actor_id IS NOT NULL)
        ))
        OR (kind = 'PURCHASE' AND amount_vnd < 0 AND request_id IS NULL AND
            order_id IS NOT NULL AND sale_order_id IS NULL AND post_id IS NOT NULL AND actor_id IS NULL)
        OR (kind = 'SALE_EARNING' AND amount_vnd > 0 AND request_id IS NULL AND
            order_id IS NULL AND sale_order_id IS NOT NULL AND post_id IS NOT NULL AND actor_id IS NULL)
    ))
    OR (kind = 'REFUND' AND amount_vnd > 0 AND request_id IS NULL AND order_id IS NULL AND
        sale_order_id IS NULL AND post_id IS NOT NULL AND actor_id IS NOT NULL AND refund_order_id IS NOT NULL)
);
COMMIT;
