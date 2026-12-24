-- =============================================================================
-- Migration: Integrate Candidate Status History with Permanent Lead Deletion
-- File: database/migrations/integrate_status_history_with_lead_delete.sql
-- Module: Recruitment Management
-- Target: Supabase PostgreSQL (Postgres 14+)
-- Prerequisites:
--   1. add_recruitment_lead_permanent_delete.sql
--   2. add_recruitment_status_history.sql
-- =============================================================================
--
-- PROBLEM:
--   public.recruitment_status_history.lead_id uses ON DELETE RESTRICT and is
--   protected by trg_prevent_recruitment_status_history_mutation, which blocks
--   all UPDATE and DELETE operations. As a result, delete_recruitment_lead()
--   cannot permanently delete any candidate that has status history entries.
--
-- SOLUTION (matches existing recruitment_activities deletion pattern):
--   1. Keeps ON DELETE RESTRICT on recruitment_status_history.lead_id.
--   2. Keeps UPDATE unconditionally blocked on recruitment_status_history.
--   3. Allows DELETE on recruitment_status_history ONLY when transaction-local
--      GUC 'app.allow_recruitment_history_delete' = 'on'.
--   4. Updates delete_recruitment_lead(p_lead_id) to atomically:
--        a. Lock candidate row FOR UPDATE.
--        b. Set 'app.allow_recruitment_history_delete' = 'on' (local), delete
--           that lead's history rows, immediately reset to 'off'.
--        c. Set 'app.allow_recruitment_activity_delete' = 'on' (local), delete
--           that lead's activity rows, immediately reset to 'off'.
--        d. Delete the candidate row from recruitment_leads.
--      Any failure rolls back all deletes and resets both local GUCs.
--   5. Keeps execution restricted strictly to service_role (FastAPI backend
--      enforces valid Bearer JWT + 'manage_recruitment' permission).
--   6. Introduces NO general-purpose history deletion endpoint or privilege.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Scoped transaction-local DELETE bypass in status-history trigger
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
        IF current_setting('app.allow_recruitment_history_delete', true) = 'on' THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'recruitment_status_history records are append-only and cannot be deleted. Use delete_recruitment_lead() for permanent candidate deletion.';
    END IF;
    RETURN NULL;
END;
$$;

-- Re-create trigger only if missing (keeps existing trigger intact)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgname = 'trg_prevent_recruitment_status_history_mutation'
          AND tgrelid = 'public.recruitment_status_history'::regclass
    ) THEN
        CREATE TRIGGER trg_prevent_recruitment_status_history_mutation
        BEFORE UPDATE OR DELETE ON public.recruitment_status_history
        FOR EACH ROW
        EXECUTE FUNCTION public.prevent_recruitment_status_history_mutation();
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Update atomic permanent deletion RPC to include status history
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_recruitment_lead(
    p_lead_id INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_lead public.recruitment_leads%ROWTYPE;
    v_deleted_history INTEGER := 0;
    v_deleted_activities INTEGER := 0;
BEGIN
    -- Lock candidate row to serialize concurrent status changes/comments/activities
    SELECT * INTO v_lead
    FROM public.recruitment_leads
    WHERE lead_id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Candidate lead with id % not found.', p_lead_id
            USING ERRCODE = 'P0002';
    END IF;

    -- 1. Delete status history rows for this lead (scoped local GUC)
    PERFORM set_config('app.allow_recruitment_history_delete', 'on', true);

    DELETE FROM public.recruitment_status_history
    WHERE lead_id = p_lead_id;

    GET DIAGNOSTICS v_deleted_history = ROW_COUNT;

    PERFORM set_config('app.allow_recruitment_history_delete', 'off', true);

    -- 2. Delete activity rows for this lead (scoped local GUC)
    PERFORM set_config('app.allow_recruitment_activity_delete', 'on', true);

    DELETE FROM public.recruitment_activities
    WHERE lead_id = p_lead_id;

    GET DIAGNOSTICS v_deleted_activities = ROW_COUNT;

    PERFORM set_config('app.allow_recruitment_activity_delete', 'off', true);

    -- 3. Delete candidate record (categories & unrelated data untouched)
    DELETE FROM public.recruitment_leads
    WHERE lead_id = p_lead_id;

    RETURN jsonb_build_object(
        'deleted', TRUE,
        'lead_id', v_lead.lead_id,
        'lead_code', v_lead.lead_code,
        'candidate_name', v_lead.candidate_name,
        'deleted_activities_count', v_deleted_activities,
        'deleted_history_count', v_deleted_history
    );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_recruitment_lead(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_recruitment_lead(INTEGER) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- =============================================================================
-- End of Migration Script
-- =============================================================================

/*
-- =============================================================================
-- ROLLBACK SCRIPT (Review before executing)
-- =============================================================================
BEGIN;

-- Restore unconditional append-only protection on recruitment_status_history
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

-- Restore previous delete_recruitment_lead() (activities only)
CREATE OR REPLACE FUNCTION public.delete_recruitment_lead(
    p_lead_id INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_lead public.recruitment_leads%ROWTYPE;
    v_deleted_activities INTEGER := 0;
BEGIN
    SELECT * INTO v_lead
    FROM public.recruitment_leads
    WHERE lead_id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Candidate lead with id % not found.', p_lead_id
            USING ERRCODE = 'P0002';
    END IF;

    PERFORM set_config('app.allow_recruitment_activity_delete', 'on', true);
    DELETE FROM public.recruitment_activities WHERE lead_id = p_lead_id;
    GET DIAGNOSTICS v_deleted_activities = ROW_COUNT;
    PERFORM set_config('app.allow_recruitment_activity_delete', 'off', true);

    DELETE FROM public.recruitment_leads WHERE lead_id = p_lead_id;

    RETURN jsonb_build_object(
        'deleted', TRUE,
        'lead_id', v_lead.lead_id,
        'lead_code', v_lead.lead_code,
        'candidate_name', v_lead.candidate_name,
        'deleted_activities_count', v_deleted_activities
    );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_recruitment_lead(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_recruitment_lead(INTEGER) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
-- =============================================================================
*/

