-- Local text parsing, human review, and keyword search replace hosted AI.
-- Keep prior migrations immutable so existing installations can upgrade safely.
-- Original extracted facts, manual corrections, source links, and action decisions remain intact.
DROP INDEX IF EXISTS public.chunks_embedding_hnsw_idx;
ALTER TABLE public.chunks DROP COLUMN embedding, DROP COLUMN embedding_model;

ALTER TABLE public.action_items DROP CONSTRAINT action_items_translation_status_check;
ALTER TABLE public.action_items ADD CONSTRAINT action_items_translation_status_check
  CHECK (translation_status IN ('pending', 'generated', 'template'));
ALTER TABLE public.action_items ALTER COLUMN translation_status SET DEFAULT 'template';
UPDATE public.action_items SET translation_fingerprint=NULL WHERE translation_status<>'template';

-- The vector extension belongs to the database and may be used by other apps.
-- CareDesk no longer uses it; deliberately do not drop a shared extension.
