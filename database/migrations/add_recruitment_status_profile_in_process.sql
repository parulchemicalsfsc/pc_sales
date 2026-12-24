-- =============================================================================
-- Migration: Add 'Profile in Process' Candidate Status
-- File: database/migrations/add_recruitment_status_profile_in_process.sql
-- Module: Recruitment Management
-- Target: Supabase PostgreSQL (Postgres 14+)
-- =============================================================================
--
-- WHY THIS MIGRATION IS REQUIRED:
--   public.recruitment_leads.status is a TEXT column guarded by an inline CHECK
--   constraint created in create_recruitment_tables.sql:
--     CHECK (status IN ('Lead Generated', 'Shortlisted', 'Profile on Hold', 'Rejected'))
--   Without updating this constraint, PostgreSQL rejects any INSERT or UPDATE
--   setting status = 'Profile in Process' with ERRCODE 23514 (check_violation).
--
-- SAFETY:
--   - Does NOT modify, rename, or delete any existing candidate records.
--   - Preserves all four existing statuses ('Lead Generated', 'Shortlisted',
--     'Profile on Hold', 'Rejected').
--   - Dynamically drops any existing CHECK constraint referencing the 'status'
--     column on public.recruitment_leads so it works regardless of auto-generated
--     constraint naming.
--   - public.recruitment_activities.old_status and new_status are unconstrained
--     TEXT columns and require no change.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    v_con RECORD;
BEGIN
    -- Drop existing CHECK constraint(s) on public.recruitment_leads.status
    FOR v_con IN
        SELECT conname
        FROM pg_constraint c
        WHERE c.conrelid = 'public.recruitment_leads'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) ~* '\mstatus\M'
    LOOP
        EXECUTE format(
            'ALTER TABLE public.recruitment_leads DROP CONSTRAINT IF EXISTS %I',
            v_con.conname
        );
    END LOOP;
END $$;

ALTER TABLE public.recruitment_leads
    ADD CONSTRAINT recruitment_leads_status_check
    CHECK (
        status IN (
            'Lead Generated',
            'Profile in Process',
            'Shortlisted',
            'Profile on Hold',
            'Rejected'
        )
    );

COMMIT;

-- =============================================================================
-- End of Migration Script
-- =============================================================================

/*
-- =============================================================================
-- ROLLBACK SCRIPT (Review before executing)
-- =============================================================================
-- Pre-check: verify no candidate currently uses 'Profile in Process' before
-- tightening the constraint back to the original four statuses.
SELECT lead_id, lead_code, candidate_name, status
FROM public.recruitment_leads
WHERE status = 'Profile in Process';

BEGIN;

ALTER TABLE public.recruitment_leads
    DROP CONSTRAINT IF EXISTS recruitment_leads_status_check;

ALTER TABLE public.recruitment_leads
    ADD CONSTRAINT recruitment_leads_status_check
    CHECK (
        status IN (
            'Lead Generated',
            'Shortlisted',
            'Profile on Hold',
            'Rejected'
        )
    );

COMMIT;
-- =============================================================================
*/

