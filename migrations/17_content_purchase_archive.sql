BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.purchased_post_archives (
    post_id uuid PRIMARY KEY REFERENCES public.posts(id) ON DELETE RESTRICT,
    title text NOT NULL,
    archived_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.purchased_asset_archives (
    post_id uuid NOT NULL REFERENCES public.purchased_post_archives(post_id) ON DELETE RESTRICT,
    asset_id uuid NOT NULL REFERENCES public.assets(id) ON DELETE RESTRICT,
    filename text NOT NULL,
    position integer NOT NULL,
    variant text NOT NULL DEFAULT 'ORIGINAL' CHECK (variant = 'ORIGINAL'),
    PRIMARY KEY (post_id, asset_id),
    FOREIGN KEY (asset_id, variant) REFERENCES public.asset_blobs(asset_id, variant) ON DELETE RESTRICT
);

COMMIT;
