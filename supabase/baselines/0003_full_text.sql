-- Full-text baseline for a new, empty CareDesk database on PostgreSQL 15+.
-- Schema equivalent to numbered migrations 0001 through 0003, without installing
-- any vector extension or creating intermediate embedding columns/indexes.
-- This is an explicit, independently checksummed baseline, not a rewrite of the
-- historical migration files. The runner records this file as actually executed
-- and then applies numbered migration 0004 onward. Legacy databases continue
-- their original numbered history without executing this baseline.
-- Run only through pnpm db:migrate, inside its advisory-locked transaction.

SET LOCAL search_path = public, pg_catalog;

CREATE TABLE public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 320),
  google_id text NOT NULL UNIQUE,
  refresh_token_encrypted text NOT NULL,
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_unique_idx ON public.users (lower(email));

CREATE TABLE public.family_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  relation text NOT NULL CHECK (relation IN ('father', 'mother', 'self', 'other')),
  date_of_birth date,
  aliases text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT family_members_owner_key UNIQUE (id, user_id),
  CONSTRAINT family_members_aliases_valid CHECK (
    cardinality(aliases) <= 20 AND array_position(aliases, NULL) IS NULL
  )
);
CREATE INDEX family_members_user_idx ON public.family_members(user_id);

CREATE TABLE public.sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('drive', 'gmail')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  last_synced_at timestamptz,
  CONSTRAINT sources_one_per_type UNIQUE (user_id, type),
  CONSTRAINT sources_owner_type_key UNIQUE (id, user_id, type)
);

CREATE TABLE public.items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  source_id uuid NOT NULL,
  external_id text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 1024),
  source_type text NOT NULL CHECK (source_type IN ('drive', 'gmail')),
  title text NOT NULL,
  mime_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'done', 'needs_review', 'failed')),
  external_link text NOT NULL,
  modified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT items_source_owner_fk FOREIGN KEY (source_id, user_id, source_type)
    REFERENCES public.sources(id, user_id, type) ON DELETE CASCADE,
  CONSTRAINT items_external_unique UNIQUE (user_id, source_type, external_id),
  CONSTRAINT items_owner_key UNIQUE (id, user_id)
);
CREATE INDEX items_user_status_idx ON public.items(user_id, status);
CREATE INDEX items_user_source_modified_idx
  ON public.items(user_id, source_type, modified_at DESC NULLS LAST, id);
CREATE INDEX items_source_idx ON public.items(source_id);

-- user_id is deliberately included: it enables the requested tenant/expiry index
-- and prevents an extraction being assigned to another account's family member.
CREATE TABLE public.extractions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  member_id uuid,
  doc_type text NOT NULL CHECK (doc_type IN (
    'health_insurance', 'term_insurance', 'motor_insurance',
    'vehicle_registration', 'puc', 'driving_licence', 'aadhaar', 'pan',
    'rent_agreement', 'property_tax', 'electricity_bill', 'gas_bill',
    'lab_report', 'other'
  )),
  fields jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fields) = 'object'),
  confidence numeric(5,4) CHECK (confidence BETWEEN 0 AND 1),
  expiry_date date,
  issue_date date,
  amount numeric(18,2) CHECK (amount >= 0),
  currency text DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  provider text,
  reference_last4 text CHECK (char_length(reference_last4) <= 4),
  summary text CHECK (char_length(summary) <= 2000),
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT extractions_item_owner_fk FOREIGN KEY (item_id, user_id)
    REFERENCES public.items(id, user_id) ON DELETE CASCADE,
  CONSTRAINT extractions_member_owner_fk FOREIGN KEY (member_id, user_id)
    REFERENCES public.family_members(id, user_id) ON DELETE SET NULL (member_id)
);
CREATE INDEX extractions_user_expiry_idx ON public.extractions(user_id, expiry_date);
CREATE INDEX extractions_item_idx ON public.extractions(item_id);
CREATE INDEX extractions_member_idx ON public.extractions(member_id);

CREATE TABLE public.chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
  idx integer NOT NULL CHECK (idx >= 0),
  CONSTRAINT chunks_item_position_unique UNIQUE (item_id, idx)
);

CREATE TABLE public.links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  to_item_id uuid NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
  relation text NOT NULL
    CHECK (relation IN ('renewal_notice_for', 'receipt_for', 'report_for', 'duplicate_of')),
  score numeric(5,4) NOT NULL CHECK (score BETWEEN 0 AND 1),
  CONSTRAINT links_distinct_items CHECK (from_item_id <> to_item_id),
  CONSTRAINT links_relationship_unique UNIQUE (from_item_id, to_item_id, relation)
);
CREATE INDEX links_to_item_idx ON public.links(to_item_id);

-- Links inherit ownership from their items without adding an extra owner column.
CREATE FUNCTION public.caredesk_check_link_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.items AS a
    JOIN public.items AS b ON b.user_id = a.user_id
    WHERE a.id = NEW.from_item_id AND b.id = NEW.to_item_id
  ) THEN
    RAISE EXCEPTION 'Linked items must belong to the same account'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER links_same_owner
  BEFORE INSERT OR UPDATE OF from_item_id, to_item_id ON public.links
  FOR EACH ROW EXECUTE FUNCTION public.caredesk_check_link_owner();

CREATE TABLE public.action_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  member_id uuid,
  kind text NOT NULL CHECK (kind IN ('expiring', 'overdue', 'missing', 'mismatch', 'payment_due')),
  severity text NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
  title text NOT NULL,
  detail text NOT NULL,
  due_date date,
  evidence_item_ids uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'snoozed', 'handled')),
  handled_at timestamptz,
  dedupe_key text NOT NULL UNIQUE,
  CONSTRAINT action_items_owner_key UNIQUE (id, user_id),
  CONSTRAINT action_items_member_owner_fk FOREIGN KEY (member_id, user_id)
    REFERENCES public.family_members(id, user_id) ON DELETE SET NULL (member_id),
  CONSTRAINT action_items_handled_date CHECK (
    (status = 'handled' AND handled_at IS NOT NULL)
    OR (status <> 'handled' AND handled_at IS NULL)
  ),
  CONSTRAINT action_items_evidence_no_nulls CHECK (
    array_position(evidence_item_ids, NULL) IS NULL
  )
);
CREATE INDEX action_items_user_status_idx ON public.action_items(user_id, status);
CREATE INDEX action_items_user_due_idx ON public.action_items(user_id, due_date);
CREATE INDEX action_items_member_idx ON public.action_items(member_id);

CREATE FUNCTION public.caredesk_check_action_evidence_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM unnest(NEW.evidence_item_ids) AS requested(id)
    LEFT JOIN public.items AS item
      ON item.id = requested.id AND item.user_id = NEW.user_id
    WHERE item.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Action evidence must belong to the same account'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER action_items_same_owner_evidence
  BEFORE INSERT OR UPDATE OF user_id, evidence_item_ids ON public.action_items
  FOR EACH ROW EXECUTE FUNCTION public.caredesk_check_action_evidence_owner();

CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  action_item_id uuid NOT NULL,
  channel text NOT NULL CHECK (char_length(channel) BETWEEN 1 AND 32),
  sent_at timestamptz,
  CONSTRAINT notifications_action_owner_fk FOREIGN KEY (action_item_id, user_id)
    REFERENCES public.action_items(id, user_id) ON DELETE CASCADE
);
CREATE INDEX notifications_user_idx ON public.notifications(user_id);
CREATE INDEX notifications_action_idx ON public.notifications(action_item_id);

-- RLS provides a second boundary against accidentally using Supabase's public API.
-- The backend connects as a trusted database role; application SQL must still
-- scope every read/write to the authenticated owner.
DO $$
DECLARE
  table_name text;
  client_role text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'users', 'family_members', 'sources', 'items', 'extractions',
    'chunks', 'links', 'action_items', 'notifications'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', table_name);
    FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = client_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', table_name, client_role);
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.caredesk_check_link_owner() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.caredesk_check_action_evidence_owner() FROM PUBLIC;

COMMENT ON TABLE public.items IS
  'Metadata-only inventory. Never store original file bytes, complete email bodies, or full sensitive identifiers.';
COMMENT ON COLUMN public.extractions.user_id IS
  'Tenant key added to enforce member/item ownership and support the (user_id, expiry_date) index.';
COMMENT ON COLUMN public.extractions.reference_last4 IS
  'Only the final four characters; never the full Aadhaar, PAN, policy, or other sensitive reference.';
COMMENT ON TABLE public.chunks IS
  'Short, redacted text chunks only. Phase 1 does not populate this table.';

ALTER TABLE public.sources ADD COLUMN last_inventory_at timestamptz,
 ADD COLUMN sync_error text CHECK(char_length(sync_error)<=500);

ALTER TABLE public.items
  ADD COLUMN content_version text NOT NULL DEFAULT '',
  ADD COLUMN processed_version text,
  ADD COLUMN requested_version text,
  ADD COLUMN queued_version text,
  ADD COLUMN failure_reason text CHECK (char_length(failure_reason)<=500),
  ADD COLUMN review_reasons text[] NOT NULL DEFAULT '{}',
  ADD COLUMN email_excerpt text CHECK (char_length(email_excerpt)<=1500),
  ADD COLUMN email_sender text CHECK (char_length(email_sender)<=500),
  ADD COLUMN email_date timestamptz,
  ADD COLUMN processed_at timestamptz,
  ADD COLUMN in_scope boolean NOT NULL DEFAULT true,
  ADD COLUMN correction_version integer NOT NULL DEFAULT 0;
CREATE INDEX items_pending_work_idx ON public.items(user_id,status) WHERE in_scope;

ALTER TABLE public.extractions DROP CONSTRAINT extractions_doc_type_check;
UPDATE public.extractions SET doc_type=CASE doc_type
  WHEN 'vehicle_registration' THEN 'rc' WHEN 'aadhaar' THEN 'identity' WHEN 'pan' THEN 'identity'
  WHEN 'electricity_bill' THEN 'utility_bill' WHEN 'gas_bill' THEN 'utility_bill' ELSE doc_type END;
ALTER TABLE public.extractions ADD CONSTRAINT extractions_doc_type_check CHECK(doc_type IN(
 'health_insurance','term_insurance','motor_insurance','rc','puc','driving_licence','identity',
 'rent_agreement','property_tax','utility_bill','premium_receipt','renewal_notice','lab_report','warranty','other'));
ALTER TABLE public.extractions
  ADD COLUMN person_name text,
  ADD COLUMN due_date date,
  ADD COLUMN covered_persons text[] NOT NULL DEFAULT '{}',
  ADD COLUMN covered_member_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN vehicle_reg text,
  ADD COLUMN assignment_score numeric(5,4) CHECK(assignment_score BETWEEN 0 AND 1),
  ADD COLUMN assignment_reason text,
  ADD COLUMN manual_overrides jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(manual_overrides)='object'),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT extractions_one_per_item UNIQUE(item_id);
CREATE INDEX extractions_user_due_idx ON public.extractions(user_id,due_date);
CREATE INDEX extractions_user_vehicle_idx ON public.extractions(user_id,vehicle_reg);
CREATE FUNCTION public.caredesk_check_covered_members() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM unnest(NEW.covered_member_ids) AS covered(id) LEFT JOIN public.family_members m
   ON m.id=covered.id AND m.user_id=NEW.user_id WHERE m.id IS NULL) THEN
  RAISE EXCEPTION 'Covered members must belong to the same account' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER extractions_covered_members_owner BEFORE INSERT OR UPDATE OF covered_member_ids,user_id
 ON public.extractions FOR EACH ROW EXECUTE FUNCTION public.caredesk_check_covered_members();
REVOKE ALL ON FUNCTION public.caredesk_check_covered_members() FROM PUBLIC;

CREATE FUNCTION public.caredesk_remove_covered_member() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
 -- A whole-account cascade removes extractions itself. Updating them after the
 -- owner row has gone would recheck the owner FK against a deleted account.
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=OLD.user_id) THEN RETURN OLD; END IF;
 UPDATE public.extractions SET covered_member_ids=array_remove(covered_member_ids,OLD.id)
 WHERE user_id=OLD.user_id AND OLD.id=ANY(covered_member_ids);
 RETURN OLD;
END; $$;
CREATE TRIGGER family_remove_covered_member BEFORE DELETE ON public.family_members
 FOR EACH ROW EXECUTE FUNCTION public.caredesk_remove_covered_member();
REVOKE ALL ON FUNCTION public.caredesk_remove_covered_member() FROM PUBLIC;

ALTER TABLE public.chunks
  ADD COLUMN origin text NOT NULL DEFAULT 'source' CHECK(origin IN('source','extraction','correction')),
  ADD COLUMN search_vector tsvector GENERATED ALWAYS AS(to_tsvector('simple',content)) STORED;
CREATE INDEX chunks_search_gin_idx ON public.chunks USING gin(search_vector);

ALTER TABLE public.links
  ADD COLUMN user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  ADD COLUMN to_member_id uuid,
  ADD COLUMN reason text NOT NULL DEFAULT '' CHECK(char_length(reason)<=1500),
  ADD COLUMN conflicts jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(conflicts)='array');
UPDATE public.links l SET user_id=i.user_id FROM public.items i WHERE i.id=l.from_item_id;
ALTER TABLE public.links ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.links ALTER COLUMN to_item_id DROP NOT NULL;
ALTER TABLE public.links ADD CONSTRAINT links_one_target CHECK((to_item_id IS NOT NULL)::int+(to_member_id IS NOT NULL)::int=1);
ALTER TABLE public.links ADD CONSTRAINT links_person_relation CHECK(to_member_id IS NULL OR relation='report_for');
ALTER TABLE public.links ADD CONSTRAINT links_from_owner_fk FOREIGN KEY(from_item_id,user_id) REFERENCES public.items(id,user_id) ON DELETE CASCADE;
ALTER TABLE public.links ADD CONSTRAINT links_to_owner_fk FOREIGN KEY(to_item_id,user_id) REFERENCES public.items(id,user_id) ON DELETE CASCADE;
ALTER TABLE public.links ADD CONSTRAINT links_member_owner_fk FOREIGN KEY(to_member_id,user_id) REFERENCES public.family_members(id,user_id) ON DELETE CASCADE;
CREATE UNIQUE INDEX links_member_unique_idx ON public.links(from_item_id,to_member_id,relation) WHERE to_member_id IS NOT NULL;
CREATE INDEX links_user_idx ON public.links(user_id);
CREATE OR REPLACE FUNCTION public.caredesk_check_link_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.items a WHERE a.id=NEW.from_item_id AND a.user_id=NEW.user_id) OR
    (NEW.to_item_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.items b WHERE b.id=NEW.to_item_id AND b.user_id=NEW.user_id)) OR
    (NEW.to_member_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.family_members m WHERE m.id=NEW.to_member_id AND m.user_id=NEW.user_id)) THEN
   RAISE EXCEPTION 'Link targets must belong to the same account' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
DROP TRIGGER links_same_owner ON public.links;
CREATE TRIGGER links_same_owner BEFORE INSERT OR UPDATE OF from_item_id,to_item_id,to_member_id,user_id
 ON public.links FOR EACH ROW EXECUTE FUNCTION public.caredesk_check_link_owner();

ALTER TABLE public.action_items
  ADD COLUMN title_en text,
  ADD COLUMN detail_en text,
  ADD COLUMN title_hi text,
  ADD COLUMN detail_hi text,
  ADD COLUMN suggested_next_step text NOT NULL DEFAULT '',
  ADD COLUMN suggested_next_step_hi text NOT NULL DEFAULT '',
  ADD COLUMN translation_fingerprint text,
  ADD COLUMN translation_status text NOT NULL DEFAULT 'pending' CHECK(translation_status IN('pending','generated')),
  ADD COLUMN snoozed_until timestamptz,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
UPDATE public.action_items SET title_en=title,detail_en=detail;
CREATE INDEX action_items_active_priority_idx ON public.action_items(user_id,severity,due_date) WHERE resolved_at IS NULL;

COMMENT ON COLUMN public.items.email_excerpt IS 'Redacted excerpt only, at most1500characters. Never persist or queue full email bodies.';
COMMENT ON COLUMN public.items.content_version IS 'Content revision used in deterministic BullMQ job IDs; jobs contain identifiers only.';
COMMENT ON COLUMN public.items.requested_version IS 'Durable processing intent from a completed full inventory; previews alone do not request extraction.';
COMMENT ON COLUMN public.extractions.manual_overrides IS 'Validated user corrections retained across reprocessing of a changed source.';
COMMENT ON COLUMN public.links.to_member_id IS 'report_for can target a family member directly; other relations target items.';

ALTER TABLE public.action_items DROP CONSTRAINT action_items_translation_status_check;
ALTER TABLE public.action_items ADD CONSTRAINT action_items_translation_status_check
  CHECK (translation_status IN ('pending', 'generated', 'template'));
ALTER TABLE public.action_items ALTER COLUMN translation_status SET DEFAULT 'template';
UPDATE public.action_items SET translation_fingerprint=NULL WHERE translation_status<>'template';
