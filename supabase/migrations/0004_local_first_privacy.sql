-- Explicit consent is a separate permission from Google read-only access.
-- Existing and new accounts stay local-only until the owner deliberately opts in.
ALTER TABLE public.users
  ADD COLUMN local_only boolean NOT NULL DEFAULT true,
  ADD COLUMN allow_external_ai boolean NOT NULL DEFAULT false,
  ADD COLUMN sender_allowlist text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT users_sender_allowlist_bounded CHECK (
    cardinality(sender_allowlist)<=100 AND array_position(sender_allowlist,NULL) IS NULL
  );

CREATE TABLE public.external_ai_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  purpose text NOT NULL CHECK(purpose IN('extraction','draft_polish')),
  content_version text NOT NULL CHECK(char_length(content_version) BETWEEN 1 AND 1024),
  correction_version integer NOT NULL CHECK(correction_version>=0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
  consumed_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT external_ai_approval_item_owner_fk FOREIGN KEY(item_id,user_id)
    REFERENCES public.items(id,user_id) ON DELETE CASCADE,
  CONSTRAINT external_ai_approval_owner_key UNIQUE(id,user_id),
  CONSTRAINT external_ai_approval_document_purpose_key UNIQUE(id,user_id,item_id,purpose),
  CONSTRAINT external_ai_approval_expiry CHECK(expires_at>created_at)
);
CREATE UNIQUE INDEX external_ai_approval_active_unique_idx
  ON public.external_ai_approvals(user_id,item_id,purpose)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX external_ai_approvals_user_created_idx ON public.external_ai_approvals(user_id,created_at DESC);

CREATE TABLE public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  item_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  purpose text NOT NULL CHECK(purpose IN('extraction','draft_polish')),
  provider text NOT NULL CHECK(provider='anthropic'),
  model text NOT NULL CHECK(char_length(model) BETWEEN 1 AND 160),
  redacted_text_sha256 text NOT NULL CHECK(redacted_text_sha256 ~ '^[a-f0-9]{64}$'),
  redacted_text_bytes integer NOT NULL CHECK(redacted_text_bytes BETWEEN 1 AND 400000),
  status text NOT NULL CHECK(status IN('prepared','dispatching','succeeded','failed','blocked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  completed_at timestamptz,
  failure_code text CHECK(failure_code IN('consent_changed','request_failed','invalid_response','audit_update_failed')),
  CONSTRAINT audit_log_item_owner_fk FOREIGN KEY(item_id,user_id)
    REFERENCES public.items(id,user_id) ON DELETE CASCADE,
  CONSTRAINT audit_log_approval_owner_fk FOREIGN KEY(approval_id,user_id,item_id,purpose)
    REFERENCES public.external_ai_approvals(id,user_id,item_id,purpose) ON DELETE CASCADE,
  CONSTRAINT audit_log_one_send_per_approval UNIQUE(approval_id)
);
CREATE INDEX audit_log_user_created_idx ON public.audit_log(user_id,created_at DESC,id);

-- Opting out invalidates every unconsumed approval, even if preferences later change.
CREATE FUNCTION public.caredesk_revoke_external_ai_approvals() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_catalog AS $$
BEGIN
  IF NEW.local_only OR NOT NEW.allow_external_ai THEN
    UPDATE public.external_ai_approvals SET revoked_at=COALESCE(revoked_at,now())
      WHERE user_id=NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_revoke_external_ai_approvals
  AFTER UPDATE OF local_only,allow_external_ai ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.caredesk_revoke_external_ai_approvals();

-- A browser role must never access consent, hashes, or one-time approvals directly.
DO $$
DECLARE table_name text; client_role text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['external_ai_approvals','audit_log'] LOOP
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
REVOKE ALL ON FUNCTION public.caredesk_revoke_external_ai_approvals() FROM PUBLIC;
COMMENT ON TABLE public.audit_log IS
  'External AI dispatch metadata only: hash/byte count of redacted text, provider, purpose, outcome. Never raw text or redaction mappings.';
