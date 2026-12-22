-- =============================================================================
-- Migration: Recruitment Highest Qualification Management (Phase 1)
-- File: database/migrations/add_recruitment_qualifications.sql
-- Module: Recruitment Management
-- Target: Supabase PostgreSQL (Postgres 14+)
-- =============================================================================
--
-- DESCRIPTION:
-- Introduces managed Highest Qualification options for the Recruitment module:
--   1. Creates public.recruitment_qualifications master table with non-blank
--      CHECK constraint and case-insensitive, trimmed unique index.
--   2. Adds BEFORE UPDATE trigger to maintain updated_at automatically.
--   3. Seeds the 12 existing options from CandidateFormDialog.tsx idempotently.
--   4. Creates atomic RPC public.rename_recruitment_qualification(...) to rename
--      a qualification (and optionally update description) while synchronizing
--      matching public.recruitment_leads.highest_qualification values.
--   5. Creates atomic RPC public.delete_recruitment_qualification(...) to block
--      deletion when any candidate (active or archived) uses the qualification.
--   6. Enables RLS with service_role-only access (matching Recruitment tables).
--   7. Registers 'manage_recruitment_qualifications' in public.permissions and
--      assigns it to 'admin', 'hr_&_administration', and 'developer' (testing)
--      in both public.role_permissions and public.roles.permission_keys.
--
-- SAFETY & ASSUMPTIONS:
--   - Does NOT modify public.recruitment_leads or its highest_qualification column.
--   - Does NOT modify public.recruitment_categories or Category Management RPCs.
--   - Does NOT delete, overwrite, or alter any existing candidate records.
--   - Does NOT modify existing 'view_recruitment', 'manage_recruitment', or
--     'manage_recruitment_categories' assignments.
--     NOTE: If 'developer' does not currently hold 'view_recruitment', it will
--     still need 'view_recruitment' separately to open /recruitment or call
--     GET /api/recruitment/qualifications.
-- =============================================================================

/*
-- OPTIONAL PRE-FLIGHT READ-ONLY AUDIT QUERIES (Run before migration):

-- 1. Confirm current distinct highest_qualification values on recruitment_leads:
SELECT highest_qualification, COUNT(*) AS candidate_count
FROM public.recruitment_leads
GROUP BY highest_qualification
ORDER BY highest_qualification NULLS LAST;

-- 2. Confirm expected roles exist and inspect current recruitment permissions:
SELECT
    r.role_id,
    r.role_key,
    r.display_name,
    ARRAY(
        SELECT p.permission_key
        FROM public.role_permissions rp
        JOIN public.permissions p ON p.permission_id = rp.permission_id
        WHERE rp.role_id = r.role_id AND p.module = 'recruitment'
        ORDER BY p.permission_key
    ) AS junction_recruitment_perms,
    ARRAY(
        SELECT perm
        FROM unnest(COALESCE(r.permission_keys, ARRAY[]::TEXT[])) AS perm
        WHERE perm LIKE '%recruitment%'
        ORDER BY perm
    ) AS array_recruitment_perms
FROM public.roles r
WHERE r.role_key IN ('admin', 'hr_&_administration', 'developer')
ORDER BY r.role_id;
*/

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Qualification Master Table: public.recruitment_qualifications
-- -----------------------------------------------------------------------------
-- Note: Deliberately omits a redundant case-sensitive UNIQUE constraint on
-- 'name'; uniqueness is enforced exclusively by the case-insensitive, trimmed
-- unique expression index uq_recruitment_qualifications_name_ci below.
CREATE TABLE IF NOT EXISTS public.recruitment_qualifications (
    qualification_id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    CONSTRAINT chk_recruitment_qualifications_name_nonblank
        CHECK (length(TRIM(name)) > 0)
);

COMMENT ON TABLE public.recruitment_qualifications IS 'Master Highest Qualification options for Recruitment candidate forms';

-- Ensure non-blank CHECK constraint exists even if the table pre-existed
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_recruitment_qualifications_name_nonblank'
          AND conrelid = 'public.recruitment_qualifications'::regclass
    ) THEN
        ALTER TABLE public.recruitment_qualifications
            ADD CONSTRAINT chk_recruitment_qualifications_name_nonblank
            CHECK (length(TRIM(name)) > 0);
    END IF;
END $$;

-- Case-insensitive, whitespace-trimmed uniqueness guard
CREATE UNIQUE INDEX IF NOT EXISTS uq_recruitment_qualifications_name_ci
    ON public.recruitment_qualifications (LOWER(TRIM(name)));

-- -----------------------------------------------------------------------------
-- 2. Automatic updated_at Trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_recruitment_qualification_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_recruitment_qualifications_updated_at ON public.recruitment_qualifications;
CREATE TRIGGER trg_recruitment_qualifications_updated_at
BEFORE UPDATE ON public.recruitment_qualifications
FOR EACH ROW
EXECUTE FUNCTION public.set_recruitment_qualification_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Seed Existing 12 Qualification Options (Exact Spelling, Conflict-Safe)
-- -----------------------------------------------------------------------------
INSERT INTO public.recruitment_qualifications (name)
SELECT v.name
FROM (
    VALUES
        ('B.Sc Chemistry'),
        ('M.Sc Chemistry'),
        ('B.Tech / B.E. Chemical'),
        ('Diploma in Chemical Engineering'),
        ('B.Sc Agriculture'),
        ('M.Sc Agriculture'),
        ('B.Com'),
        ('BBA'),
        ('MBA / PGDM Marketing'),
        ('Higher Secondary (12th)'),
        ('Graduate - Other'),
        ('Postgraduate - Other')
) AS v(name)
WHERE NOT EXISTS (
    SELECT 1
    FROM public.recruitment_qualifications rq
    WHERE LOWER(TRIM(rq.name)) = LOWER(TRIM(v.name))
);

-- -----------------------------------------------------------------------------
-- 4. Atomic Rename RPC: public.rename_recruitment_qualification
-- -----------------------------------------------------------------------------
-- Updates recruitment_qualifications.name (and optionally description) AND
-- synchronizes matching recruitment_leads.highest_qualification values using
-- case-insensitive, trimmed comparison within a single PostgreSQL transaction.
-- Preserves qualification_id and leaves candidate updated_at untouched.
--
-- CONCURRENCY LOCKING:
--   1. Acquires FOR UPDATE row lock on the target recruitment_qualifications row.
--   2. Acquires SHARE ROW EXCLUSIVE lock on public.recruitment_leads until the
--      RPC transaction completes. Because recruitment_leads.highest_qualification
--      is a TEXT column without a foreign key, this prevents concurrent
--      INSERT/UPDATE/DELETE statements on recruitment_leads from writing the old
--      qualification name between the check and synchronization update.
--   Lock impact: Concurrent SELECT reads on recruitment_leads remain unblocked;
--   concurrent writes (INSERT/UPDATE/DELETE) wait briefly until the RPC commits.
CREATE OR REPLACE FUNCTION public.rename_recruitment_qualification(
    p_qualification_id INTEGER,
    p_new_name TEXT,
    p_description TEXT DEFAULT NULL,
    p_update_description BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_clean_name TEXT;
    v_existing public.recruitment_qualifications%ROWTYPE;
    v_updated public.recruitment_qualifications%ROWTYPE;
    v_conflict_id INTEGER;
    v_updated_leads INTEGER := 0;
BEGIN
    v_clean_name := TRIM(COALESCE(p_new_name, ''));
    IF v_clean_name = '' THEN
        RAISE EXCEPTION 'Qualification name cannot be empty.'
            USING ERRCODE = '22023';
    END IF;

    -- 1. Lock target qualification row first (consistent lock ordering)
    SELECT * INTO v_existing
    FROM public.recruitment_qualifications
    WHERE qualification_id = p_qualification_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Recruitment qualification with id % not found.', p_qualification_id
            USING ERRCODE = 'P0002';
    END IF;

    -- 2. Block concurrent INSERT/UPDATE/DELETE on recruitment_leads until commit
    --    (SELECT reads remain allowed). Avoids deadlock on self-UPDATE because
    --    SHARE ROW EXCLUSIVE also conflicts with concurrent SHARE/RPC locks.
    LOCK TABLE public.recruitment_leads IN SHARE ROW EXCLUSIVE MODE;

    -- Case-insensitive, trimmed duplicate check excluding current row
    SELECT qualification_id INTO v_conflict_id
    FROM public.recruitment_qualifications
    WHERE LOWER(TRIM(name)) = LOWER(v_clean_name)
      AND qualification_id <> p_qualification_id
    LIMIT 1;

    IF v_conflict_id IS NOT NULL THEN
        RAISE EXCEPTION 'A recruitment qualification named "%" already exists (qualification_id %).', v_clean_name, v_conflict_id
            USING ERRCODE = '23505';
    END IF;

    -- Update master record (trigger maintains updated_at)
    UPDATE public.recruitment_qualifications
    SET
        name = v_clean_name,
        description = CASE
            WHEN p_update_description THEN NULLIF(TRIM(COALESCE(p_description, '')), '')
            ELSE description
        END
    WHERE qualification_id = p_qualification_id
    RETURNING * INTO v_updated;

    -- Synchronize matching candidate highest_qualification values (case-insensitive, trimmed)
    -- Includes archived candidates; leaves candidate updated_at untouched.
    UPDATE public.recruitment_leads
    SET highest_qualification = v_clean_name
    WHERE highest_qualification IS NOT NULL
      AND LOWER(TRIM(highest_qualification)) = LOWER(TRIM(v_existing.name))
      AND highest_qualification IS DISTINCT FROM v_clean_name;

    GET DIAGNOSTICS v_updated_leads = ROW_COUNT;

    RETURN to_jsonb(v_updated) || jsonb_build_object(
        'updated_leads_count', v_updated_leads
    );
END;
$$;

REVOKE ALL ON FUNCTION public.rename_recruitment_qualification(INTEGER, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rename_recruitment_qualification(INTEGER, TEXT, TEXT, BOOLEAN) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Atomic Safe Delete RPC: public.delete_recruitment_qualification
-- -----------------------------------------------------------------------------
-- Locks target qualification row FOR UPDATE, then acquires SHARE ROW EXCLUSIVE
-- on public.recruitment_leads until commit so concurrent candidate INSERT/UPDATE
-- statements cannot assign this qualification name between the usage count check
-- and DELETE (since highest_qualification has no foreign key).
-- Lock impact: Concurrent SELECT reads on recruitment_leads remain unblocked;
-- concurrent writes wait briefly until the RPC commits.
-- Blocks deletion with ERRCODE '23503' (maps to HTTP 409 Conflict) if any
-- candidate (active or archived) uses the qualification. Never touches candidates.
CREATE OR REPLACE FUNCTION public.delete_recruitment_qualification(
    p_qualification_id INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_existing public.recruitment_qualifications%ROWTYPE;
    v_lead_count INTEGER := 0;
BEGIN
    -- 1. Lock target qualification row first (consistent lock ordering)
    SELECT * INTO v_existing
    FROM public.recruitment_qualifications
    WHERE qualification_id = p_qualification_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Recruitment qualification with id % not found.', p_qualification_id
            USING ERRCODE = 'P0002';
    END IF;

    -- 2. Block concurrent INSERT/UPDATE/DELETE on recruitment_leads until commit
    --    (SELECT reads remain allowed).
    LOCK TABLE public.recruitment_leads IN SHARE ROW EXCLUSIVE MODE;

    SELECT COUNT(*) INTO v_lead_count
    FROM public.recruitment_leads
    WHERE highest_qualification IS NOT NULL
      AND LOWER(TRIM(highest_qualification)) = LOWER(TRIM(v_existing.name));

    IF v_lead_count > 0 THEN
        RAISE EXCEPTION
            'Cannot delete qualification "%" because % candidate(s) use it. Update those candidates to another qualification first.',
            v_existing.name, v_lead_count
            USING ERRCODE = '23503';
    END IF;

    DELETE FROM public.recruitment_qualifications
    WHERE qualification_id = p_qualification_id;

    RETURN jsonb_build_object(
        'deleted', TRUE,
        'qualification_id', v_existing.qualification_id,
        'name', v_existing.name
    );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_recruitment_qualification(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_recruitment_qualification(INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Explicit Table/Sequence Grants & Row Level Security (Service Role Only)
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE public.recruitment_qualifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recruitment_qualifications TO service_role;

-- Resolve the actual SERIAL sequence name dynamically instead of assuming it
DO $$
DECLARE
    v_seq_name TEXT;
BEGIN
    v_seq_name := pg_get_serial_sequence('public.recruitment_qualifications', 'qualification_id');
    IF v_seq_name IS NULL THEN
        RAISE EXCEPTION 'Could not resolve SERIAL sequence for public.recruitment_qualifications.qualification_id.';
    END IF;

    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated', v_seq_name);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO service_role', v_seq_name);
END $$;

ALTER TABLE public.recruitment_qualifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access recruitment_qualifications" ON public.recruitment_qualifications;
CREATE POLICY "Service role full access recruitment_qualifications" ON public.recruitment_qualifications
    FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Note: No policies or table/sequence grants given to 'anon' or 'authenticated'.
-- All client access must go through FastAPI using SUPABASE_SERVICE_ROLE_KEY + RBAC.

-- -----------------------------------------------------------------------------
-- 7. Register Dedicated Permission: manage_recruitment_qualifications
-- -----------------------------------------------------------------------------
INSERT INTO public.permissions (permission_key, display_name, description, module)
VALUES (
    'manage_recruitment_qualifications',
    'Manage Recruitment Qualifications',
    'Add, rename, and delete recruitment highest qualification options',
    'recruitment'
)
ON CONFLICT (permission_key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 8. Assign Permission to 'admin', 'hr_&_administration', and 'developer' (testing)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_role_key TEXT;
BEGIN
    FOREACH v_role_key IN ARRAY ARRAY['admin', 'hr_&_administration', 'developer'] LOOP
        IF NOT EXISTS (SELECT 1 FROM public.roles WHERE role_key = v_role_key) THEN
            RAISE NOTICE 'Role key "%" not found in public.roles; permission assignment skipped for this role.', v_role_key;
        END IF;
    END LOOP;
END $$;

-- 8.1 Junction table: public.role_permissions
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.role_key IN ('admin', 'hr_&_administration', 'developer')
  AND p.permission_key = 'manage_recruitment_qualifications'
  AND NOT EXISTS (
      SELECT 1 FROM public.role_permissions rp
      WHERE rp.role_id = r.role_id AND rp.permission_id = p.permission_id
  );

-- 8.2 Fast-path array: public.roles.permission_keys (kept strictly in sync)
UPDATE public.roles
SET permission_keys = (
    SELECT array_agg(DISTINCT perm ORDER BY perm)
    FROM unnest(
        array_cat(
            COALESCE(permission_keys, ARRAY[]::TEXT[]),
            ARRAY['manage_recruitment_qualifications']::TEXT[]
        )
    ) AS perm
)
WHERE role_key IN ('admin', 'hr_&_administration', 'developer');

COMMIT;

-- Immediately notify PostgREST to reload schema and expose new table/RPCs
NOTIFY pgrst, 'reload schema';

-- =============================================================================
-- End of Migration Script
-- =============================================================================

/*
-- =============================================================================
-- ROLLBACK SCRIPT (Review carefully before executing)
-- =============================================================================
-- SAFETY NOTES & LIMITATIONS:
--   1. Does NOT delete or modify any recruitment_leads or recruitment_categories rows.
--   2. Does NOT automatically revoke 'manage_recruitment_qualifications' from roles
--      or delete the permission row from public.permissions, because PostgreSQL
--      does not record whether that permission definition or any specific role
--      assignment existed BEFORE this migration ran.
--   3. Dropping public.recruitment_qualifications permanently removes any custom
--      qualification options created after this migration (candidate text values
--      in public.recruitment_leads.highest_qualification remain intact).
--   4. If you have a verified pre-migration snapshot proving the permission and
--      assignments did NOT exist before running this migration, you may manually
--      run ONLY the specific statements you verified in the optional section below.

-- Step 0: Read-only audit of current permission definition and role assignments:
SELECT permission_id, permission_key, display_name, description, module
FROM public.permissions
WHERE permission_key = 'manage_recruitment_qualifications';

SELECT r.role_id, r.role_key, r.display_name,
       EXISTS (
           SELECT 1
           FROM public.role_permissions rp
           JOIN public.permissions p ON p.permission_id = rp.permission_id
           WHERE rp.role_id = r.role_id
             AND p.permission_key = 'manage_recruitment_qualifications'
       ) AS in_role_permissions,
       ('manage_recruitment_qualifications' = ANY(COALESCE(r.permission_keys, ARRAY[]::TEXT[]))) AS in_permission_keys_array
FROM public.roles r
WHERE r.role_key IN ('admin', 'hr_&_administration', 'developer')
   OR 'manage_recruitment_qualifications' = ANY(COALESCE(r.permission_keys, ARRAY[]::TEXT[]))
   OR EXISTS (
       SELECT 1
       FROM public.role_permissions rp
       JOIN public.permissions p ON p.permission_id = rp.permission_id
       WHERE rp.role_id = r.role_id
         AND p.permission_key = 'manage_recruitment_qualifications'
   )
ORDER BY r.role_id;

-- Safe schema rollback (does NOT touch pre-existing permissions or assignments):
BEGIN;

-- 1. Drop RLS policy
DROP POLICY IF EXISTS "Service role full access recruitment_qualifications" ON public.recruitment_qualifications;

-- 2. Drop RPC functions
DROP FUNCTION IF EXISTS public.delete_recruitment_qualification(INTEGER);
DROP FUNCTION IF EXISTS public.rename_recruitment_qualification(INTEGER, TEXT, TEXT, BOOLEAN);

-- 3. Drop trigger, trigger function, index, and master table
DROP TRIGGER IF EXISTS trg_recruitment_qualifications_updated_at ON public.recruitment_qualifications;
DROP FUNCTION IF EXISTS public.set_recruitment_qualification_updated_at();
DROP INDEX IF EXISTS public.uq_recruitment_qualifications_name_ci;
DROP TABLE IF EXISTS public.recruitment_qualifications;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- -----------------------------------------------------------------------------
-- OPTIONAL MANUAL PERMISSION CLEANUP (DO NOT RUN BLINDLY)
-- -----------------------------------------------------------------------------
-- Execute ONLY for roles/definitions verified from a pre-migration snapshot to
-- have been CREATED by this migration (not pre-existing):
--
-- BEGIN;
--
-- DELETE FROM public.role_permissions
-- WHERE role_id IN (
--     SELECT role_id FROM public.roles
--     WHERE role_key IN (/* verified newly assigned role_keys only */)
-- )
-- AND permission_id = (
--     SELECT permission_id FROM public.permissions
--     WHERE permission_key = 'manage_recruitment_qualifications'
-- );
--
-- UPDATE public.roles
-- SET permission_keys = (
--     SELECT COALESCE(array_agg(perm ORDER BY perm), ARRAY[]::TEXT[])
--     FROM unnest(permission_keys) AS perm
--     WHERE perm <> 'manage_recruitment_qualifications'
-- )
-- WHERE role_key IN (/* verified newly assigned role_keys only */)
--   AND permission_keys IS NOT NULL;
--
-- DELETE FROM public.permissions p
-- WHERE p.permission_key = 'manage_recruitment_qualifications'
--   AND NOT EXISTS (
--       SELECT 1 FROM public.role_permissions rp
--       WHERE rp.permission_id = p.permission_id
--   );
--
-- COMMIT;
-- =============================================================================
*/

