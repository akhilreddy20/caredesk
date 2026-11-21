-- Reusable local label rules. No corrected values or source bodies are retained here.
CREATE TABLE public.correction_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  scope_type text NOT NULL CHECK(scope_type IN('provider','sender')),
  scope_key text NOT NULL CHECK(char_length(scope_key) BETWEEN 1 AND 160),
  field text NOT NULL CHECK(field IN('issue_date','coverage_start_date','expiry_date','due_date','amount','reference_last4','vehicle_reg','person_name')),
  label text NOT NULL CHECK(char_length(label) BETWEEN 2 AND 80),
  normalized_label text NOT NULL CHECK(char_length(normalized_label) BETWEEN 2 AND 80),
  source_page integer CHECK(source_page BETWEEN 1 AND 10000),
  source_line integer CHECK(source_line BETWEEN 1 AND 100000),
  support_count integer NOT NULL DEFAULT 0 CHECK(support_count BETWEEN 0 AND 1000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT correction_rules_owner_key UNIQUE(id,user_id),
  CONSTRAINT correction_rules_label_key UNIQUE(user_id,scope_type,scope_key,field,normalized_label)
);
CREATE INDEX correction_rules_scope_idx ON public.correction_rules(user_id,scope_type,scope_key);

CREATE TABLE public.correction_rule_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rule_id uuid,
  -- Stable identifier remains in the audit after deleting a reusable rule.
  origin_rule_id uuid NOT NULL,
  item_id uuid,
  event text NOT NULL CHECK(event IN('created','reinforced','applied','deleted')),
  source_version text CHECK(char_length(source_version) BETWEEN 1 AND 1024),
  correction_version integer CHECK(correction_version>=0),
  field text NOT NULL CHECK(field IN('issue_date','coverage_start_date','expiry_date','due_date','amount','reference_last4','vehicle_reg','person_name')),
  scope_type text NOT NULL CHECK(scope_type IN('provider','sender')),
  scope_key text NOT NULL CHECK(char_length(scope_key) BETWEEN 1 AND 160),
  label text NOT NULL CHECK(char_length(label) BETWEEN 2 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT correction_rule_audit_rule_owner_fk FOREIGN KEY(rule_id,user_id)
    REFERENCES public.correction_rules(id,user_id) ON DELETE SET NULL(rule_id),
  CONSTRAINT correction_rule_audit_item_owner_fk FOREIGN KEY(item_id,user_id)
    REFERENCES public.items(id,user_id) ON DELETE SET NULL(item_id)
);
CREATE INDEX correction_rule_audit_user_created_idx ON public.correction_rule_audit(user_id,created_at DESC,id);
-- Repeated edits of the same source are not independent training examples.
CREATE UNIQUE INDEX correction_rule_observation_unique_idx ON public.correction_rule_audit(origin_rule_id,item_id,source_version)
  WHERE event IN('created','reinforced');
CREATE UNIQUE INDEX correction_rule_application_unique_idx
  ON public.correction_rule_audit(origin_rule_id,item_id,source_version,correction_version) WHERE event='applied';

DO $$
DECLARE table_name text; client_role text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['correction_rules','correction_rule_audit'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',table_name);
    FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=client_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',table_name,client_role);
      END IF;
    END LOOP;
  END LOOP;
END;
$$;
COMMENT ON TABLE public.correction_rules IS 'Local per-user source-label rules. Templates only; never corrected literal values.';
COMMENT ON TABLE public.correction_rule_audit IS 'Rule lifecycle/application metadata; retained after rule deletion, cascaded with account deletion.';

-- Preserve historical consent/audit tables, but retire every previous opt-in.
UPDATE public.users SET local_only=true,allow_external_ai=false;
UPDATE public.external_ai_approvals SET revoked_at=COALESCE(revoked_at,now()) WHERE revoked_at IS NULL;

-- Older records have no local-rules provenance and may contain model output.
-- Retain them for review/history, but rebuild current facts before using alerts.
UPDATE public.action_items SET resolved_at=now(),updated_at=now()
WHERE resolved_at IS NULL AND status IN('open','snoozed') AND user_id IN (
  SELECT DISTINCT e.user_id FROM public.extractions e JOIN public.items i ON i.id=e.item_id AND i.user_id=e.user_id
  WHERE i.in_scope AND e.fields->'processing'->>'engine' IS DISTINCT FROM 'local_rules'
);
UPDATE public.items i SET status='pending',processed_version=NULL,requested_version=i.content_version,
  queued_version=NULL,correction_version=i.correction_version+1,failure_reason=NULL,
  review_reasons=ARRAY['local_rules_reprocessing_required']::text[]
FROM public.extractions e
WHERE e.item_id=i.id AND e.user_id=i.user_id AND i.in_scope AND i.content_version IS NOT NULL
  AND e.fields->'processing'->>'engine' IS DISTINCT FROM 'local_rules';
