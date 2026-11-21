-- Vehicle registrations are transient matching input, never retained in full.
-- HMACs require the application key and cannot safely be derived by SQL here.
-- Existing suffixes therefore do not become identities during this migration.
CREATE FUNCTION public.caredesk_migration_mask_vehicle_text(value text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=public,pg_catalog AS $$
DECLARE result text := value; found text[]; compact text;
BEGIN
  FOR found IN SELECT regexp_matches(value,
    '\m(?:[A-Z]{2}[[:space:]‐‑‒–—-]*[0-9०-९]{1,2}[[:space:]‐‑‒–—-]*[A-Z]{1,3}[[:space:]‐‑‒–—-]*[0-9०-९]{1,4}|[0-9०-९]{2}[[:space:]‐‑‒–—-]*BH[[:space:]‐‑‒–—-]*[0-9०-९]{4}[[:space:]‐‑‒–—-]*[A-Z]{1,2})\M', 'gi') LOOP
    compact := regexp_replace(translate(upper(found[1]),'०१२३४५६७८९','0123456789'),'[^A-Z0-9]','','g');
    result := replace(result,found[1],'••••' || right(compact,4));
  END LOOP;
  RETURN result;
END;
$$;

CREATE FUNCTION public.caredesk_migration_mask_vehicle_json(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=public,pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  CASE jsonb_typeof(value)
    WHEN 'object' THEN
      SELECT COALESCE(jsonb_object_agg(key,public.caredesk_migration_mask_vehicle_json(entry)),'{}'::jsonb)
      INTO result FROM jsonb_each(value) AS entries(key,entry);
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(public.caredesk_migration_mask_vehicle_json(entry) ORDER BY idx),'[]'::jsonb)
      INTO result FROM jsonb_array_elements(value) WITH ORDINALITY AS entries(entry,idx);
    WHEN 'string' THEN result := to_jsonb(public.caredesk_migration_mask_vehicle_text(value #>> '{}'));
    ELSE result := value;
  END CASE;
  RETURN result;
END;
$$;

CREATE TEMP TABLE caredesk_vehicle_reprocessing ON COMMIT DROP AS
SELECT e.item_id,e.user_id FROM public.extractions e
WHERE COALESCE(e.vehicle_reg,e.fields->>'vehicle_reg',e.manual_overrides->>'vehicle_reg') IS NOT NULL
  AND (COALESCE(e.fields->>'vehicle_match_key','') !~ '^[a-f0-9]{64}$'
    OR length(COALESCE(e.fields->>'vehicle_reg',''))<>4
    OR e.vehicle_reg IS DISTINCT FROM e.fields->>'vehicle_reg'
    OR (e.manual_overrides->>'vehicle_reg' IS NOT NULL
      AND (COALESCE(e.manual_overrides->>'vehicle_match_key','') !~ '^[a-f0-9]{64}$'
        OR length(e.manual_overrides->>'vehicle_reg')<>4)));

-- Do not change handled decisions. Active alerts await refreshed, trusted facts.
UPDATE public.action_items SET resolved_at=now(),updated_at=now()
WHERE resolved_at IS NULL AND status IN('open','snoozed')
  AND user_id IN(SELECT user_id FROM caredesk_vehicle_reprocessing);

UPDATE public.items i SET status='pending',processed_version=NULL,requested_version=i.content_version,
  queued_version=NULL,correction_version=i.correction_version+1,failure_reason=NULL,
  review_reasons=ARRAY(SELECT DISTINCT reason FROM unnest(i.review_reasons || ARRAY['vehicle_identity_reprocessing_required']) AS reasons(reason))
FROM caredesk_vehicle_reprocessing old
WHERE old.item_id=i.id AND old.user_id=i.user_id AND i.in_scope AND i.content_version IS NOT NULL;

-- Clear untrustworthy fingerprints before retaining masked historical fields.
UPDATE public.extractions e SET fields=e.fields-'vehicle_match_key',
  manual_overrides=e.manual_overrides-'vehicle_match_key'
FROM caredesk_vehicle_reprocessing old WHERE old.item_id=e.item_id AND old.user_id=e.user_id;

UPDATE public.extractions SET
  fields=public.caredesk_migration_mask_vehicle_json(fields),
  manual_overrides=public.caredesk_migration_mask_vehicle_json(manual_overrides),
  evidence=public.caredesk_migration_mask_vehicle_json(evidence),
  summary=public.caredesk_migration_mask_vehicle_text(summary),
  provider=public.caredesk_migration_mask_vehicle_text(provider),
  person_name=public.caredesk_migration_mask_vehicle_text(person_name),
  covered_persons=ARRAY(SELECT public.caredesk_migration_mask_vehicle_text(person) FROM unnest(covered_persons) AS persons(person)),
  assignment_reason=public.caredesk_migration_mask_vehicle_text(assignment_reason),
  vehicle_reg=CASE WHEN vehicle_reg IS NULL THEN NULL
    ELSE right(regexp_replace(translate(upper(vehicle_reg),'०१२३४५६७८९','0123456789'),'[^A-Z0-9]','','g'),4) END;

-- Structured display values use the suffix alone, without a masking prefix.
UPDATE public.extractions SET fields=jsonb_set(fields,'{vehicle_reg}',
  to_jsonb(right(regexp_replace(translate(upper(fields->>'vehicle_reg'),'०१२३४५६७८९','0123456789'),'[^A-Z0-9]','','g'),4)))
WHERE fields->>'vehicle_reg' IS NOT NULL;
UPDATE public.extractions SET manual_overrides=jsonb_set(manual_overrides,'{vehicle_reg}',
  to_jsonb(right(regexp_replace(translate(upper(manual_overrides->>'vehicle_reg'),'०१२३४५६७८९','0123456789'),'[^A-Z0-9]','','g'),4)))
WHERE manual_overrides->>'vehicle_reg' IS NOT NULL;

-- Provider identifiers and source links are retained to open the original file.
-- Only document-derived display text is scrubbed; source selectors/IDs stay intact.
UPDATE public.items SET title=public.caredesk_migration_mask_vehicle_text(title),
  email_excerpt=public.caredesk_migration_mask_vehicle_text(email_excerpt),
  email_sender=public.caredesk_migration_mask_vehicle_text(email_sender),
  failure_reason=public.caredesk_migration_mask_vehicle_text(failure_reason);
UPDATE public.chunks SET content=public.caredesk_migration_mask_vehicle_text(content);
UPDATE public.links SET reason=public.caredesk_migration_mask_vehicle_text(reason),
  conflicts=public.caredesk_migration_mask_vehicle_json(conflicts);

UPDATE public.action_items SET title=public.caredesk_migration_mask_vehicle_text(title),
  detail=public.caredesk_migration_mask_vehicle_text(detail),
  title_en=public.caredesk_migration_mask_vehicle_text(title_en),
  detail_en=public.caredesk_migration_mask_vehicle_text(detail_en),
  title_hi=public.caredesk_migration_mask_vehicle_text(title_hi),
  detail_hi=public.caredesk_migration_mask_vehicle_text(detail_hi),
  suggested_next_step=public.caredesk_migration_mask_vehicle_text(suggested_next_step),
  suggested_next_step_hi=public.caredesk_migration_mask_vehicle_text(suggested_next_step_hi),
  -- Two different vehicles can share a suffix. Keep historical keys unique and
  -- retire them; new action keys will use the application's scoped fingerprint.
  dedupe_key=CASE WHEN dedupe_key IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(dedupe_key)
    THEN 'retired-vehicle:' || user_id::text || ':' || id::text ELSE dedupe_key END;

-- Rule audit stores labels rather than values, but older provider scopes could
-- still contain an identifier supplied in an edited provider field.
-- A masked scope cannot safely identify the original provider, and can collide
-- with another provider's suffix. Retire these rare rules and keep their audit.
INSERT INTO public.correction_rule_audit(user_id,rule_id,origin_rule_id,event,field,scope_type,scope_key,label)
SELECT user_id,id,id,'deleted',field,scope_type,
  public.caredesk_migration_mask_vehicle_text(scope_key),public.caredesk_migration_mask_vehicle_text(label)
FROM public.correction_rules
WHERE scope_key IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(scope_key)
  OR label IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(label)
  OR normalized_label IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(normalized_label);
DELETE FROM public.correction_rules
WHERE scope_key IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(scope_key)
  OR label IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(label)
  OR normalized_label IS DISTINCT FROM public.caredesk_migration_mask_vehicle_text(normalized_label);
UPDATE public.correction_rule_audit SET label=public.caredesk_migration_mask_vehicle_text(label),
  scope_key=public.caredesk_migration_mask_vehicle_text(scope_key);
UPDATE public.audit_log SET model=public.caredesk_migration_mask_vehicle_text(model);

COMMENT ON COLUMN public.extractions.vehicle_reg IS 'Last four registration characters only. Identity uses server-owned fields.vehicle_match_key: a purpose-separated, per-user HMAC.';
DROP FUNCTION public.caredesk_migration_mask_vehicle_json(jsonb);
DROP FUNCTION public.caredesk_migration_mask_vehicle_text(text);
