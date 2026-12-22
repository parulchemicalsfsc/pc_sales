-- =============================================================================
-- Migration: Recruitment Category Management (Phase 1)
-- File: database/migrations/add_recruitment_category_management.sql
-- Module: Recruitment Management
-- Target: Supabase PostgreSQL (Postgres 14+)
-- =============================================================================
--
-- DESCRIPTION:
-- Prepares the database schema, transactional RPC helpers, and RBAC permission
-- for managing recruitment categories:
--   1. Pre-flight checks for existing blank or case-insensitive duplicate names
--      in public.recruitment_categories (aborts safely without altering data).
--   2. Case-insensitive, whitespace-trimmed unique index on category names.
--   3. Non-blank CHECK constraint on category name (if not already present).
--   4. BEFORE UPDATE trigger to maintain public.recruitment_categories.updated_at.
--   5. Atomic RPC public.rename_recruitment_category(...) to rename a category
--      and synchronize public.recruitment_leads.category_name in a single DB
--      transaction while preserving category_id.
--   6. Atomic RPC public.delete_recruitment_category(...) using row-level
--      locking (FOR UPDATE) to prevent race conditions and block deletion when
--      any candidate (active or archived) references the category.
--   7. Registers 'manage_recruitment_categories' in public.permissions and
--      grants it to 'admin' and 'hr_&_administration' in both
--      public.role_permissions and public.roles.permission_keys.
--
-- IMPORTANT SAFETY & ASSUMPTIONS:
--   - Does NOT modify or delete any existing recruitment_leads or categories.
--   - Assumes public.recruitment_categories, public.recruitment_leads,
--     public.permissions, public.roles, and public.role_permissions exist as
--     defined in database/migrations/create_recruitment_tables.sql.
--   - Does NOT modify existing 'view_recruitment' or 'manage_recruitment'
--     assignments (both 'admin' and 'hr_&_administration' already hold them
--     in the live database).
--   - Review and run the pre-flight audit queries below before applying.
-- =============================================================================

/*
-- OPTIONAL PRE-FLIGHT READ-ONLY AUDIT QUERIES (Run before migration):

-- 1. Check for existing case-insensitive / trimmed duplicates:
SELECT
    LOWER(TRIM(name)) AS normalized_name,
    COUNT(*) AS duplicate_count,
    string_agg(category_id || ':' || quote_literal(name), ', ' ORDER BY category_id) AS rows
FROM public.recruitment_categories
GROUP BY LOWER(TRIM(name))
HAVING COUNT(*) > 1;

-- 2. Check for existing blank/whitespace-only category names:
SELECT category_id, name
FROM public.recruitment_categories
WHERE TRIM(name) = '';

-- 3. Inspect current role keys and recruitment permission assignments:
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
WHERE r.role_key IN ('admin', 'hr_&_administration')
ORDER BY r.role_id;
*/

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Pre-flight Safety Checks (Read-only guards inside transaction)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_blank_count INTEGER;
    v_dups TEXT;
BEGIN
    SELECT COUNT(*) INTO v_blank_count
    FROM public.recruitment_categories
    WHERE name IS NULL OR TRIM(name) = '';

    IF v_blank_count > 0 THEN
        RAISE EXCEPTION
            'Migration aborted: found % recruitment_categories row(s) with blank or whitespace-only name. Resolve manually before applying this migration.',
            v_blank_count;
    END IF;

    SELECT string_agg(
        format('"%s" (ids: %s)', d.normalized_name, d.ids),
        '; '
    )
    INTO v_dups
    FROM (
        SELECT
            LOWER(TRIM(name)) AS normalized_name,
            string_agg(category_id::TEXT || ':' || quote_literal(name), ', ' ORDER BY category_id) AS ids
        FROM public.recruitment_categories
        GROUP BY LOWER(TRIM(name))
        HAVING COUNT(*) > 1
    ) d;

    IF v_dups IS NOT NULL THEN
        RAISE EXCEPTION
            'Migration aborted: found case-insensitive/whitespace duplicate recruitment category names: %. Resolve duplicates manually before creating unique index.',
            v_dups;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Non-blank CHECK Constraint & Case-Insensitive Unique Index
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_recruitment_categories_name_nonblank'
          AND conrelid = 'public.recruitment_categories'::regclass
    ) THEN
        ALTER TABLE public.recruitment_categories
            ADD CONSTRAINT chk_recruitment_categories_name_nonblank
            CHECK (length(TRIM(name)) > 0);
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_recruitment_categories_name_ci
    ON public.recruitment_categories (LOWER(TRIM(name)));

-- -----------------------------------------------------------------------------
-- 3. Automatic updated_at Trigger on public.recruitment_categories
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_recruitment_category_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_recruitment_categories_updated_at ON public.recruitment_categories;
CREATE TRIGGER trg_recruitment_categories_updated_at
BEFORE UPDATE ON public.recruitment_categories
FOR EACH ROW
EXECUTE FUNCTION public.set_recruitment_category_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Atomic Rename RPC: rename_recruitment_category
-- -----------------------------------------------------------------------------
-- Updates recruitment_categories.name (and optionally description) AND syncs
-- recruitment_leads.category_name for every candidate referencing category_id
-- within a single PostgreSQL transaction, preserving category_id.
CREATE OR REPLACE FUNCTION public.rename_recruitment_category(
    p_category_id INTEGER,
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
    v_existing public.recruitment_categories%ROWTYPE;
    v_updated public.recruitment_categories%ROWTYPE;
    v_conflict_id INTEGER;
    v_updated_leads INTEGER := 0;
BEGIN
    v_clean_name := TRIM(COALESCE(p_new_name, ''));
    IF v_clean_name = '' THEN
        RAISE EXCEPTION 'Category name cannot be empty.'
            USING ERRCODE = '22023';
    END IF;

    -- Lock the category row to serialize concurrent rename/delete operations
    SELECT * INTO v_existing
    FROM public.recruitment_categories
    WHERE category_id = p_category_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Recruitment category with id % not found.', p_category_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Explicit case-insensitive, trimmed duplicate check excluding current row
    SELECT category_id INTO v_conflict_id
    FROM public.recruitment_categories
    WHERE LOWER(TRIM(name)) = LOWER(v_clean_name)
      AND category_id <> p_category_id
    LIMIT 1;

    IF v_conflict_id IS NOT NULL THEN
        RAISE EXCEPTION 'A recruitment category named "%" already exists (category_id %).', v_clean_name, v_conflict_id
            USING ERRCODE = '23505';
    END IF;

    -- Update category record (preserving category_id; trigger updates updated_at)
    UPDATE public.recruitment_categories
    SET
        name = v_clean_name,
        description = CASE
            WHEN p_update_description THEN NULLIF(TRIM(COALESCE(p_description, '')), '')
            ELSE description
        END
    WHERE category_id = p_category_id
    RETURNING * INTO v_updated;

    -- Synchronize denormalized category_name on all associated candidate leads
    -- (includes archived leads; preserves category_id and candidate updated_at)
    UPDATE public.recruitment_leads
    SET category_name = v_clean_name
    WHERE category_id = p_category_id
      AND category_name IS DISTINCT FROM v_clean_name;

    GET DIAGNOSTICS v_updated_leads = ROW_COUNT;

    RETURN to_jsonb(v_updated) || jsonb_build_object(
        'category_name', v_updated.name,
        'updated_leads_count', v_updated_leads
    );
END;
$$;

REVOKE ALL ON FUNCTION public.rename_recruitment_category(INTEGER, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rename_recruitment_category(INTEGER, TEXT, TEXT, BOOLEAN) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Atomic Safe Delete RPC: delete_recruitment_category
-- -----------------------------------------------------------------------------
-- Locks the category row FOR UPDATE so concurrent candidate INSERT/UPDATE
-- statements referencing p_category_id cannot slip between the count check
-- and DELETE (FK checks acquire FOR KEY SHARE, which conflicts with FOR UPDATE).
-- Blocks permanent deletion if ANY candidate (active or archived) is assigned.
CREATE OR REPLACE FUNCTION public.delete_recruitment_category(
    p_category_id INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_existing public.recruitment_categories%ROWTYPE;
    v_lead_count INTEGER := 0;
BEGIN
    SELECT * INTO v_existing
    FROM public.recruitment_categories
    WHERE category_id = p_category_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Recruitment category with id % not found.', p_category_id
            USING ERRCODE = 'P0002';
    END IF;

    SELECT COUNT(*) INTO v_lead_count
    FROM public.recruitment_leads
    WHERE category_id = p_category_id;

    IF v_lead_count > 0 THEN
        RAISE EXCEPTION
            'Cannot delete category "%" because % candidate(s) are assigned to it. Reassign those candidates to another category first.',
            v_existing.name, v_lead_count
            USING ERRCODE = '23503';
    END IF;

    DELETE FROM public.recruitment_categories
    WHERE category_id = p_category_id;

    RETURN jsonb_build_object(
        'deleted', TRUE,
        'category_id', v_existing.category_id,
        'name', v_existing.name
    );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_recruitment_category(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_recruitment_category(INTEGER) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Register Dedicated Permission: manage_recruitment_categories
-- -----------------------------------------------------------------------------
INSERT INTO public.permissions (permission_key, display_name, description, module)
VALUES (
    'manage_recruitment_categories',
    'Manage Recruitment Categories',
    'Add, rename, and delete recruitment categories',
    'recruitment'
)
ON CONFLICT (permission_key) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    description = EXCLUDED.description,
    module = EXCLUDED.module;

-- -----------------------------------------------------------------------------
-- 7. Assign Permission to 'admin' and 'hr_&_administration'
-- -----------------------------------------------------------------------------
-- Check that both expected roles exist; emit NOTICE if either role_key differs
-- in the live database so the operator can verify manually.
DO $$
DECLARE
    v_role_key TEXT;
BEGIN
    FOREACH v_role_key IN ARRAY ARRAY['admin', 'hr_&_administration'] LOOP
        IF NOT EXISTS (SELECT 1 FROM public.roles WHERE role_key = v_role_key) THEN
            RAISE NOTICE 'Role key "%" not found in public.roles; permission assignment skipped for this role.', v_role_key;
        END IF;
    END LOOP;
END $$;

-- 7.1 Junction table: public.role_permissions
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.role_id, p.permission_id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.role_key IN ('admin', 'hr_&_administration')
  AND p.permission_key = 'manage_recruitment_categories'
  AND NOT EXISTS (
      SELECT 1 FROM public.role_permissions rp
      WHERE rp.role_id = r.role_id AND rp.permission_id = p.permission_id
  );

-- 7.2 Fast-path array: public.roles.permission_keys (kept strictly in sync)
UPDATE public.roles
SET permission_keys = (
    SELECT array_agg(DISTINCT perm ORDER BY perm)
    FROM unnest(
        array_cat(
            COALESCE(permission_keys, ARRAY[]::TEXT[]),
            ARRAY['manage_recruitment_categories']::TEXT[]
        )
    ) AS perm
)
WHERE role_key IN ('admin', 'hr_&_administration');

COMMIT;

-- Immediately notify PostgREST to reload exposed RPC functions
NOTIFY pgrst, 'reload schema';

-- =============================================================================
-- End of Migration Script
-- =============================================================================

/*
-- =============================================================================
-- ROLLBACK SCRIPT (Review before executing)
-- =============================================================================
-- NOTE: Does NOT delete any recruitment_categories or recruitment_leads rows.

-- Step 0: Check which roles currently hold 'manage_recruitment_categories':
SELECT r.role_id, r.role_key, r.display_name
FROM public.role_permissions rp
JOIN public.roles r ON r.role_id = rp.role_id
JOIN public.permissions p ON p.permission_id = rp.permission_id
WHERE p.permission_key = 'manage_recruitment_categories';

BEGIN;

-- 1. Revoke from admin and hr_&_administration in junction table
DELETE FROM public.role_permissions
WHERE role_id IN (
    SELECT role_id FROM public.roles
    WHERE role_key IN ('admin', 'hr_&_administration')
)
AND permission_id = (
    SELECT permission_id FROM public.permissions
    WHERE permission_key = 'manage_recruitment_categories'
);

-- 2. Strip from roles.permission_keys array
UPDATE public.roles
SET permission_keys = (
    SELECT COALESCE(array_agg(perm ORDER BY perm), ARRAY[]::TEXT[])
    FROM unnest(permission_keys) AS perm
    WHERE perm <> 'manage_recruitment_categories'
)
WHERE role_key IN ('admin', 'hr_&_administration')
  AND permission_keys IS NOT NULL;

-- 3. Delete permission definition only if no other role references it
DELETE FROM public.permissions p
WHERE p.permission_key = 'manage_recruitment_categories'
  AND NOT EXISTS (
      SELECT 1 FROM public.role_permissions rp
      WHERE rp.permission_id = p.permission_id
  );

-- 4. Drop RPC functions
DROP FUNCTION IF EXISTS public.delete_recruitment_category(INTEGER);
DROP FUNCTION IF EXISTS public.rename_recruitment_category(INTEGER, TEXT, TEXT, BOOLEAN);

-- 5. Drop trigger, trigger function, index, and check constraint
DROP TRIGGER IF EXISTS trg_recruitment_categories_updated_at ON public.recruitment_categories;
DROP FUNCTION IF EXISTS public.set_recruitment_category_updated_at();
DROP INDEX IF EXISTS public.uq_recruitment_categories_name_ci;
ALTER TABLE public.recruitment_categories
    DROP CONSTRAINT IF EXISTS chk_recruitment_categories_name_nonblank;

COMMIT;

NOTIFY pgrst, 'reload schema';
-- =============================================================================
*/

