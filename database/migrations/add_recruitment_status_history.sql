-- =============================================================================
-- Migration: Candidate Status History & General Comments
-- File: database/migrations/add_recruitment_status_history.sql
-- Module: Recruitment Management
-- Target: Supabase PostgreSQL (Postgres 14+)
-- =============================================================================
--
-- DESCRIPTION:
-- Introduces an append-only status history and comment timeline for candidates:
--   1. Table public.recruitment_status_history storing both:
--        - 'status_change'   (initial creation and every real status transition)
--        - 'general_comment' (HR notes without changing status)
--   2. Append-only BEFORE UPDATE OR DELETE trigger preventing edits/deletions.
--   3. AFTER INSERT trigger on public.recruitment_leads to atomically record
--      the initial status history entry when a candidate is created.
--   4. Atomic SECURITY DEFINER RPC public.change_recruitment_lead_status(...)
--      updating recruitment_leads.status, inserting into
--      recruitment_status_history, and logging to recruitment_activities inside
--      a single PostgreSQL transaction (prevents duplicate rows when unchanged).
--   5. Explicit service_role table/sequence/RPC grants and RLS policy.
--
-- CONVENTIONS & DECISIONS:
--   - User identity ('changed_by') stores app_users.email as TEXT, matching
--     recruitment_leads.created_by and recruitment_activities.logged_by.
--   - Timestamps ('changed_at') are TIMESTAMPTZ generated on the DB side via now().
--   - lead_id uses ON DELETE RESTRICT (matches recruitment_activities).
--     Apply integrate_status_history_with_lead_delete.sql alongside this
--     migration so delete_recruitment_lead() can remove history atomically.
--   - Does NOT modify, backfill, or delete any existing recruitment_leads rows.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Status History & Comments Table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recruitment_status_history (
    id SERIAL PRIMARY KEY,
    lead_id INTEGER NOT NULL
        REFERENCES public.recruitment_leads(lead_id) ON DELETE RESTRICT,
    old_status TEXT,
    new_status TEXT,
    comment TEXT NOT NULL,
    entry_type TEXT NOT NULL
        CHECK (entry_type IN ('status_change', 'general_comment')),
    changed_by TEXT NOT NULL,
    changed_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT chk_rec_status_history_comment_nonblank
        CHECK (length(TRIM(comment)) > 0),
    CONSTRAINT chk_rec_status_history_changed_by_nonblank
        CHECK (length(TRIM(changed_by)) > 0),
    CONSTRAINT chk_rec_status_history_entry_shape
        CHECK (
            (entry_type = 'status_change' AND new_status IS NOT NULL)
            OR (entry_type = 'general_comment' AND old_status IS NULL AND new_status IS NULL)
        )
);

COMMENT ON TABLE public.recruitment_status_history IS 'Append-only chronological history of candidate status changes and general HR comments';
COMMENT ON COLUMN public.recruitment_status_history.old_status IS 'Previous status; NULL for initial candidate creation and general comments';
COMMENT ON COLUMN public.recruitment_status_history.new_status IS 'New status; NULL for general comments';
COMMENT ON COLUMN public.recruitment_status_history.entry_type IS 'Distinguishes status_change vs general_comment entries';
COMMENT ON COLUMN public.recruitment_status_history.changed_by IS 'Authenticated app_users.email derived from verified JWT';

-- Fast newest-first timeline index
CREATE INDEX IF NOT EXISTS idx_rec_status_history_lead_changed_at
    ON public.recruitment_status_history (lead_id, changed_at DESC, id DESC);

-- -----------------------------------------------------------------------------
-- 2. Append-Only Immutability Trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_recruitment_status_history_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'recruitment_status_history records are append-only and cannot be modified.';
    ELSIF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'recruitment_status_history records are append-only and cannot be deleted.';
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_recruitment_status_history_mutation ON public.recruitment_status_history;
CREATE TRIGGER trg_prevent_recruitment_status_history_mutation
BEFORE UPDATE OR DELETE ON public.recruitment_status_history
FOR EACH ROW
EXECUTE FUNCTION public.prevent_recruitment_status_history_mutation();

-- -----------------------------------------------------------------------------
-- 3. Initial Creation History Trigger (Atomic with Candidate INSERT)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_initial_recruitment_status_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_created_by TEXT;
BEGIN
    v_created_by := TRIM(COALESCE(NEW.created_by, ''));
    IF v_created_by = '' THEN
        RAISE EXCEPTION 'recruitment_leads.created_by must be a non-empty user email to log initial status history.'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.recruitment_status_history (
        lead_id,
        old_status,
        new_status,
        comment,
        entry_type,
        changed_by,
        changed_at
    ) VALUES (
        NEW.lead_id,
        NULL,
        NEW.status,
        COALESCE(NULLIF(TRIM(COALESCE(NEW.status_notes, '')), ''), 'Candidate profile created.'),
        'status_change',
        v_created_by,
        now()
    );
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_log_initial_recruitment_status_history ON public.recruitment_leads;
CREATE TRIGGER trg_log_initial_recruitment_status_history
AFTER INSERT ON public.recruitment_leads
FOR EACH ROW
EXECUTE FUNCTION public.log_initial_recruitment_status_history();

-- -----------------------------------------------------------------------------
-- 4. Atomic Status Change RPC: public.change_recruitment_lead_status
-- -----------------------------------------------------------------------------
-- Locks the candidate row FOR UPDATE.
-- If status is unchanged: does NOT insert a duplicate history row (optionally
-- updates follow_up_date only).
-- If status changed: requires a non-blank comment, updates recruitment_leads,
-- inserts recruitment_status_history, and inserts recruitment_activities inside
-- one atomic transaction. Any failure rolls back the entire status update.
CREATE OR REPLACE FUNCTION public.change_recruitment_lead_status(
    p_lead_id INTEGER,
    p_new_status TEXT,
    p_comment TEXT,
    p_changed_by TEXT,
    p_follow_up_date DATE DEFAULT NULL,
    p_update_follow_up BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_existing public.recruitment_leads%ROWTYPE;
    v_updated public.recruitment_leads%ROWTYPE;
    v_history public.recruitment_status_history%ROWTYPE;
    v_activity public.recruitment_activities%ROWTYPE;
    v_clean_status TEXT;
    v_clean_comment TEXT;
    v_clean_by TEXT;
BEGIN
    v_clean_status := TRIM(COALESCE(p_new_status, ''));
    IF v_clean_status = '' THEN
        RAISE EXCEPTION 'Candidate status is required.'
            USING ERRCODE = '22023';
    END IF;

    v_clean_by := TRIM(COALESCE(p_changed_by, ''));
    IF v_clean_by = '' THEN
        RAISE EXCEPTION 'Authenticated user identity is required.'
            USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_existing
    FROM public.recruitment_leads
    WHERE lead_id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Candidate lead with id % not found.', p_lead_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Avoid duplicate history entries when status has not actually changed
    IF v_existing.status = v_clean_status THEN
        IF p_update_follow_up THEN
            UPDATE public.recruitment_leads
            SET
                follow_up_date = p_follow_up_date,
                updated_at = now()
            WHERE lead_id = p_lead_id
            RETURNING * INTO v_updated;
        ELSE
            v_updated := v_existing;
        END IF;

        RETURN jsonb_build_object(
            'changed', FALSE,
            'lead', to_jsonb(v_updated),
            'history_entry', NULL,
            'activity', NULL
        );
    END IF;

    v_clean_comment := TRIM(COALESCE(p_comment, ''));
    IF v_clean_comment = '' THEN
        RAISE EXCEPTION 'A comment is required when changing a candidate''s status.'
            USING ERRCODE = '22023';
    END IF;

    -- Update candidate status (enforced by recruitment_leads_status_check)
    UPDATE public.recruitment_leads
    SET
        status = v_clean_status,
        status_notes = v_clean_comment,
        follow_up_date = CASE
            WHEN p_update_follow_up THEN p_follow_up_date
            ELSE follow_up_date
        END,
        updated_at = now()
    WHERE lead_id = p_lead_id
    RETURNING * INTO v_updated;

    -- Insert immutable status history entry (failure rolls back lead UPDATE)
    INSERT INTO public.recruitment_status_history (
        lead_id,
        old_status,
        new_status,
        comment,
        entry_type,
        changed_by,
        changed_at
    ) VALUES (
        p_lead_id,
        v_existing.status,
        v_clean_status,
        v_clean_comment,
        'status_change',
        v_clean_by,
        now()
    )
    RETURNING * INTO v_history;

    -- Keep existing recruitment_activities audit log in sync atomically
    INSERT INTO public.recruitment_activities (
        lead_id,
        activity_type,
        old_status,
        new_status,
        summary,
        details,
        follow_up_date,
        logged_by,
        is_auto
    ) VALUES (
        p_lead_id,
        'Status Change',
        v_existing.status,
        v_clean_status,
        format('Status changed from %s to %s', v_existing.status, v_clean_status),
        v_clean_comment,
        CASE WHEN p_update_follow_up THEN p_follow_up_date ELSE NULL END,
        v_clean_by,
        FALSE
    )
    RETURNING * INTO v_activity;

    RETURN jsonb_build_object(
        'changed', TRUE,
        'lead', to_jsonb(v_updated),
        'history_entry', to_jsonb(v_history),
        'activity', to_jsonb(v_activity)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.change_recruitment_lead_status(INTEGER, TEXT, TEXT, TEXT, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_recruitment_lead_status(INTEGER, TEXT, TEXT, TEXT, DATE, BOOLEAN) TO service_role;

-- -----------------------------------------------------------------------------
-- 4b. Atomic Mixed PATCH RPC: public.update_recruitment_lead_with_status
-- -----------------------------------------------------------------------------
-- Ensures PATCH /api/recruitment/leads/{lead_id} updates scalar candidate
-- fields, status, status_history, and recruitment_activities inside a single
-- PostgreSQL transaction so partial commits cannot occur.
-- Uses an explicit static column allowlist (no dynamic SQL).
CREATE OR REPLACE FUNCTION public.update_recruitment_lead_with_status(
    p_lead_id INTEGER,
    p_fields JSONB,
    p_new_status TEXT,
    p_comment TEXT,
    p_changed_by TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_existing public.recruitment_leads%ROWTYPE;
    v_updated public.recruitment_leads%ROWTYPE;
    v_history public.recruitment_status_history%ROWTYPE;
    v_activity public.recruitment_activities%ROWTYPE;
    v_clean_status TEXT;
    v_clean_comment TEXT;
    v_clean_by TEXT;
    v_fields JSONB := COALESCE(p_fields, '{}'::jsonb);
    v_unknown_keys TEXT[];
BEGIN
    v_clean_status := TRIM(COALESCE(p_new_status, ''));
    IF v_clean_status = '' THEN
        RAISE EXCEPTION 'Candidate status is required.'
            USING ERRCODE = '22023';
    END IF;

    v_clean_by := TRIM(COALESCE(p_changed_by, ''));
    IF v_clean_by = '' THEN
        RAISE EXCEPTION 'Authenticated user identity is required.'
            USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(v_fields) <> 'object' THEN
        RAISE EXCEPTION 'p_fields must be a JSON object.'
            USING ERRCODE = '22023';
    END IF;

    -- Reject unexpected JSON keys instead of silently discarding them
    SELECT array_agg(k ORDER BY k) INTO v_unknown_keys
    FROM jsonb_object_keys(v_fields) AS k
    WHERE k NOT IN (
        'candidate_name',
        'email',
        'phone',
        'alternate_phone',
        'city',
        'state',
        'category_id',
        'category_name',
        'source',
        'current_company',
        'current_designation',
        'total_experience_years',
        'highest_qualification',
        'current_ctc',
        'expected_ctc',
        'notice_period_days',
        'key_skills',
        'resume_url',
        'questionnaire_responses',
        'follow_up_date',
        'assigned_to',
        'is_archived',
        'status_notes'
    );

    IF v_unknown_keys IS NOT NULL THEN
        RAISE EXCEPTION 'Unexpected field(s) in p_fields: %', array_to_string(v_unknown_keys, ', ')
            USING ERRCODE = '22023';
    END IF;

    -- Validate non-null / JSON-type constraints cleanly as 22023 (HTTP 422)
    IF v_fields ? 'candidate_name' AND (jsonb_typeof(v_fields->'candidate_name') <> 'string' OR TRIM(v_fields->>'candidate_name') = '') THEN
        RAISE EXCEPTION 'candidate_name must be a non-empty string.'
            USING ERRCODE = '22023';
    END IF;
    IF v_fields ? 'phone' AND (jsonb_typeof(v_fields->'phone') <> 'string' OR TRIM(v_fields->>'phone') = '') THEN
        RAISE EXCEPTION 'phone must be a non-empty string.'
            USING ERRCODE = '22023';
    END IF;
    IF v_fields ? 'category_name' AND (jsonb_typeof(v_fields->'category_name') <> 'string' OR TRIM(v_fields->>'category_name') = '') THEN
        RAISE EXCEPTION 'category_name must be a non-empty string.'
            USING ERRCODE = '22023';
    END IF;
    IF v_fields ? 'total_experience_years' AND jsonb_typeof(v_fields->'total_experience_years') <> 'number' THEN
        RAISE EXCEPTION 'total_experience_years must be a number and cannot be null.'
            USING ERRCODE = '22023';
    END IF;
    IF v_fields ? 'is_archived' AND jsonb_typeof(v_fields->'is_archived') <> 'boolean' THEN
        RAISE EXCEPTION 'is_archived must be a boolean and cannot be null.'
            USING ERRCODE = '22023';
    END IF;
    IF v_fields ? 'questionnaire_responses' AND jsonb_typeof(v_fields->'questionnaire_responses') <> 'object' THEN
        RAISE EXCEPTION 'questionnaire_responses must be a JSON object.'
            USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_existing
    FROM public.recruitment_leads
    WHERE lead_id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Candidate lead with id % not found.', p_lead_id
            USING ERRCODE = 'P0002';
    END IF;

    IF v_existing.status <> v_clean_status THEN
        v_clean_comment := TRIM(COALESCE(p_comment, ''));
        IF v_clean_comment = '' THEN
            RAISE EXCEPTION 'A comment is required when changing a candidate''s status.'
                USING ERRCODE = '22023';
        END IF;
    END IF;

    UPDATE public.recruitment_leads
    SET
        candidate_name          = CASE WHEN v_fields ? 'candidate_name' THEN v_fields->>'candidate_name' ELSE candidate_name END,
        email                   = CASE WHEN v_fields ? 'email' THEN NULLIF(v_fields->>'email', '') ELSE email END,
        phone                   = CASE WHEN v_fields ? 'phone' THEN v_fields->>'phone' ELSE phone END,
        alternate_phone         = CASE WHEN v_fields ? 'alternate_phone' THEN NULLIF(v_fields->>'alternate_phone', '') ELSE alternate_phone END,
        city                    = CASE WHEN v_fields ? 'city' THEN NULLIF(v_fields->>'city', '') ELSE city END,
        state                   = CASE WHEN v_fields ? 'state' THEN COALESCE(NULLIF(v_fields->>'state', ''), state) ELSE state END,
        category_id             = CASE WHEN v_fields ? 'category_id' THEN NULLIF(v_fields->>'category_id', '')::INTEGER ELSE category_id END,
        category_name           = CASE WHEN v_fields ? 'category_name' THEN v_fields->>'category_name' ELSE category_name END,
        source                  = CASE WHEN v_fields ? 'source' THEN COALESCE(NULLIF(v_fields->>'source', ''), source) ELSE source END,
        current_company         = CASE WHEN v_fields ? 'current_company' THEN NULLIF(v_fields->>'current_company', '') ELSE current_company END,
        current_designation     = CASE WHEN v_fields ? 'current_designation' THEN NULLIF(v_fields->>'current_designation', '') ELSE current_designation END,
        total_experience_years  = CASE WHEN v_fields ? 'total_experience_years' THEN (v_fields->>'total_experience_years')::NUMERIC(4,1) ELSE total_experience_years END,
        highest_qualification   = CASE WHEN v_fields ? 'highest_qualification' THEN NULLIF(v_fields->>'highest_qualification', '') ELSE highest_qualification END,
        current_ctc             = CASE WHEN v_fields ? 'current_ctc' THEN NULLIF(v_fields->>'current_ctc', '')::NUMERIC(12,2) ELSE current_ctc END,
        expected_ctc            = CASE WHEN v_fields ? 'expected_ctc' THEN NULLIF(v_fields->>'expected_ctc', '')::NUMERIC(12,2) ELSE expected_ctc END,
        notice_period_days      = CASE WHEN v_fields ? 'notice_period_days' THEN NULLIF(v_fields->>'notice_period_days', '')::INTEGER ELSE notice_period_days END,
        key_skills              = CASE WHEN v_fields ? 'key_skills' THEN NULLIF(v_fields->>'key_skills', '') ELSE key_skills END,
        resume_url              = CASE WHEN v_fields ? 'resume_url' THEN NULLIF(v_fields->>'resume_url', '') ELSE resume_url END,
        questionnaire_responses = CASE WHEN v_fields ? 'questionnaire_responses' THEN v_fields->'questionnaire_responses' ELSE questionnaire_responses END,
        follow_up_date          = CASE WHEN v_fields ? 'follow_up_date' THEN NULLIF(v_fields->>'follow_up_date', '')::DATE ELSE follow_up_date END,
        assigned_to             = CASE WHEN v_fields ? 'assigned_to' THEN NULLIF(v_fields->>'assigned_to', '') ELSE assigned_to END,
        is_archived             = CASE WHEN v_fields ? 'is_archived' THEN (v_fields->>'is_archived')::BOOLEAN ELSE is_archived END,
        status                  = v_clean_status,
        status_notes            = CASE WHEN v_existing.status <> v_clean_status THEN v_clean_comment WHEN v_fields ? 'status_notes' THEN NULLIF(v_fields->>'status_notes', '') ELSE status_notes END,
        updated_at              = now()
    WHERE lead_id = p_lead_id
    RETURNING * INTO v_updated;

    IF v_existing.status <> v_clean_status THEN
        INSERT INTO public.recruitment_status_history (
            lead_id, old_status, new_status, comment, entry_type, changed_by, changed_at
        ) VALUES (
            p_lead_id, v_existing.status, v_clean_status, v_clean_comment, 'status_change', v_clean_by, now()
        )
        RETURNING * INTO v_history;

        INSERT INTO public.recruitment_activities (
            lead_id, activity_type, old_status, new_status, summary, details, follow_up_date, logged_by, is_auto
        ) VALUES (
            p_lead_id,
            'Status Change',
            v_existing.status,
            v_clean_status,
            format('Status changed from %s to %s', v_existing.status, v_clean_status),
            v_clean_comment,
            CASE WHEN v_fields ? 'follow_up_date' THEN NULLIF(v_fields->>'follow_up_date', '')::DATE ELSE NULL END,
            v_clean_by,
            FALSE
        )
        RETURNING * INTO v_activity;

        RETURN jsonb_build_object(
            'changed', TRUE,
            'lead', to_jsonb(v_updated),
            'history_entry', to_jsonb(v_history),
            'activity', to_jsonb(v_activity)
        );
    END IF;

    RETURN jsonb_build_object(
        'changed', FALSE,
        'lead', to_jsonb(v_updated),
        'history_entry', NULL,
        'activity', NULL
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_recruitment_lead_with_status(INTEGER, JSONB, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_recruitment_lead_with_status(INTEGER, JSONB, TEXT, TEXT, TEXT) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Explicit Grants & Row Level Security (Service Role Only)
-- -----------------------------------------------------------------------------
-- Only SELECT and INSERT are granted on the append-only table (no UPDATE/DELETE).
REVOKE ALL ON TABLE public.recruitment_status_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.recruitment_status_history TO service_role;

DO $$
DECLARE
    v_seq_name TEXT;
BEGIN
    v_seq_name := pg_get_serial_sequence('public.recruitment_status_history', 'id');
    IF v_seq_name IS NULL THEN
        RAISE EXCEPTION 'Could not resolve SERIAL sequence for public.recruitment_status_history.id.';
    END IF;

    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated', v_seq_name);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO service_role', v_seq_name);
END $$;

ALTER TABLE public.recruitment_status_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access recruitment_status_history" ON public.recruitment_status_history;
CREATE POLICY "Service role full access recruitment_status_history" ON public.recruitment_status_history
    FOR ALL TO service_role USING (true) WITH CHECK (true);

COMMIT;

NOTIFY pgrst, 'reload schema';

-- =============================================================================
-- End of Migration Script
-- =============================================================================

/*
-- =============================================================================
-- ROLLBACK SCRIPT (Review carefully before executing)
-- =============================================================================
-- WARNING: Dropping public.recruitment_status_history permanently deletes
-- recorded status-history and general-comment entries. Candidate rows in
-- public.recruitment_leads and public.recruitment_activities are untouched.

BEGIN;

DROP FUNCTION IF EXISTS public.update_recruitment_lead_with_status(INTEGER, JSONB, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.change_recruitment_lead_status(INTEGER, TEXT, TEXT, TEXT, DATE, BOOLEAN);
DROP TRIGGER IF EXISTS trg_log_initial_recruitment_status_history ON public.recruitment_leads;
DROP FUNCTION IF EXISTS public.log_initial_recruitment_status_history();
DROP POLICY IF EXISTS "Service role full access recruitment_status_history" ON public.recruitment_status_history;
DROP TRIGGER IF EXISTS trg_prevent_recruitment_status_history_mutation ON public.recruitment_status_history;
DROP FUNCTION IF EXISTS public.prevent_recruitment_status_history_mutation();
DROP INDEX IF EXISTS public.idx_rec_status_history_lead_changed_at;
DROP TABLE IF EXISTS public.recruitment_status_history;

COMMIT;

NOTIFY pgrst, 'reload schema';
-- =============================================================================
*/

