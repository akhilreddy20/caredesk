-- Phase 2 is additive. Do not modify the already-applied Phase 1 migration.
SELECT set_config('search_path', format('public, %I, pg_catalog', n.nspname), true)
FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='vector';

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
  ADD COLUMN embedding_model text,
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
