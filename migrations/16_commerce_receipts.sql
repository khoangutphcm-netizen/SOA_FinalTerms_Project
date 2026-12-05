BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.receipts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    order_id uuid UNIQUE REFERENCES public.orders(id),
    wallet_entry_id uuid UNIQUE REFERENCES public.wallet_entries(id),
    provider text NOT NULL CHECK (provider IN ('PCK_WALLET_TEST', 'PCK_TOP_UP_TEST', 'STRIPE_TEST', 'LEGACY')),
    provider_reference text,
    amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
    post_title text,
    issued_at timestamptz NOT NULL DEFAULT now(),
    email_state text NOT NULL DEFAULT 'PENDING'
        CHECK (email_state IN ('PENDING', 'SENT', 'FAILED', 'NO_EMAIL', 'HISTORICAL')),
    recipient_email text,
    sent_at timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    claim_token uuid,
    CHECK (num_nonnulls(order_id, wallet_entry_id) = 1)
);

CREATE INDEX IF NOT EXISTS receipts_user_history_idx ON public.receipts(user_id, issued_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS receipts_history_idx ON public.receipts(issued_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS receipts_delivery_idx ON public.receipts(next_attempt_at) WHERE email_state = 'PENDING';

-- Existing transactions are available for reconciliation without sending retroactive email.
INSERT INTO public.receipts (user_id, order_id, provider, provider_reference, amount_vnd, issued_at, email_state)
SELECT buyer_id, id, 'LEGACY', provider_transaction_id, amount_vnd, COALESCE(paid_at, created_at), 'HISTORICAL'
FROM public.orders WHERE status = 'PAID'
ON CONFLICT (order_id) DO NOTHING;

INSERT INTO public.receipts (user_id, wallet_entry_id, provider, provider_reference, amount_vnd, issued_at, email_state)
SELECT user_id, id, 'LEGACY', request_id::text, amount_vnd, created_at, 'HISTORICAL'
FROM public.wallet_entries WHERE kind = 'TOP_UP'
ON CONFLICT (wallet_entry_id) DO NOTHING;

COMMIT;
