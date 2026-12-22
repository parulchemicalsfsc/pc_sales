-- =============================================================================
-- Migration: Permanent Candidate Deletion (Atomic RPC)
-- File: database/migrations/add_recruitment_lead_permanent_delete.sql
-- Module: Recruitment Management
-- Target: Supabase PostgreSQL (Postgres 14+)
-- =============================================================================
--
-- WHY THIS MIGRATION IS REQUIRED:
--   1. public.recruitment_activities.lead_id references
--      public.recruitment_leads(lead_id) with ON DELETE RESTRICT.
--   2. Trigger trg_prevent_recruitment_activity_mutation unconditionally blocks
--      both UPDATE and DELETE on public.recruitment_activities.
--   3. Because PostgREST REST calls cannot span a multi-table transaction and
--      cannot bypass the append-only trigger, permanent deletion requires an
--      atomic PostgreSQL RPC function.
--
-- DESIGN & SAFETY:
--   - Keeps ON DELETE RESTRICT on recruitment_activities.lead_id (prevents
--     accidental ad-hoc deletes from wiping audit logs outside this RPC).
--   - Keeps UPDATE unconditionally blocked on public.recruitment_activities.
--   - Allows DELETE on public.recruitment_activities ONLY when the
--     transaction-local GUC 'app.allow_recruitment_activity_delete' is 'on'.
--   - RPC delete_recruitment_lead(p_lead_id) locks the candidate row FOR UPDATE,
--     enables the flag strictly for the single DELETE on that lead's activities,
--     immediately resets the flag to 'off', and then deletes the lead row in
--     the same transaction.
--   - Never modifies or deletes recruitment_categories or unrelated records.
--   - Restricted strictly to service_role (FastAPI backend enforces JWT +
--     'manage_recruitment' permission).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Allow transaction-local scoped DELETE in append-only activity trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_recruitment_activity_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'recruitment_activities records are append-only audit entries and cannot be modified.';
    ELSIF TG_OP = 'DELETE' THEN
        IF current_setting('app.allow_recruitment_activity_delete', true) = 'on' THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'recruitment_activities records are append-only audit entries and cannot be deleted. Soft archival on recruitment_leads (is_archived = TRUE) or delete_recruitment_lead() must be used instead.';
    END IF;
    RETURN NULL;
END;
$$;

-- Trigger trg_prevent_recruitment_activity_mutation already points to this
-- function; re-create only if missing to remain safe and idempotent.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_trigger
        WHERE tgname = 'trg_prevent_recruitment_activity_mutation'
          AND tgrelid = 'public.recruitment_activities'::regclass
    ) THEN
        CREATE TRIGGER trg_prevent_recruitment_activity_mutation
        BEFORE UPDATE OR DELETE ON public.recruitment_activities
        FOR EACH ROW
        EXECUTE FUNCTION public.prevent_recruitment_activity_mutation();
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Atomic Permanent Candidate Delete RPC: delete_recruitment_lead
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
    v_deleted_activities INTEGER := 0;
BEGIN
    -- Lock the candidate row to serialize concurrent updates/activity inserts
    SELECT * INTO v_lead
    FROM public.recruitment_leads
    WHERE lead_id = p_lead_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Candidate lead with id % not found.', p_lead_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Enable transaction-local activity delete ONLY for this lead's rows
    PERFORM set_config('app.allow_recruitment_activity_delete', 'on', true);

    DELETE FROM public.recruitment_activities
    WHERE lead_id = p_lead_id;

    GET DIAGNOSTICS v_deleted_activities = ROW_COUNT;

    -- Immediately disable the flag for the remainder of the transaction
    PERFORM set_config('app.allow_recruitment_activity_delete', 'off', true);

    -- Permanently delete the candidate record (categories & unrelated data untouched)
    DELETE FROM public.recruitment_leads
    WHERE lead_id = p_lead_id;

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

-- Immediately notify PostgREST to expose the new RPC function
NOTIFY pgrst, 'reload schema';

-- =============================================================================
-- End of Migration Script
-- =============================================================================

/*
-- =============================================================================
-- ROLLBACK SCRIPT (Review before executing)
-- =============================================================================
BEGIN;

DROP FUNCTION IF EXISTS public.delete_recruitment_lead(INTEGER);

-- Restore original unconditional append-only trigger function
CREATE OR REPLACE FUNCTION public.prevent_recruitment_activity_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'recruitment_activities records are append-only audit entries and cannot be modified.';
    ELSIF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'recruitment_activities records are append-only audit entries and cannot be deleted. Soft archival on recruitment_leads (is_archived = TRUE) must be used instead.';
    END IF;
    RETURN NULL;
END;
$$;

COMMIT;

NOTIFY pgrst, 'reload schema';
-- =============================================================================
*/

