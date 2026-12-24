"""
Recruitment Module Router
-------------------------
Handles recruitment categories, candidate profiles, Google Drive resume validation,
duplicate candidate detection, and initial candidate lifecycle tracking.
Strictly isolated from commercial Sales Leads tables.
"""
import logging
import os
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

import pytz
import requests
from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from models import (
    RecruitmentCategory,
    RecruitmentCategoryCreate,
    RecruitmentCategoryUpdate,
    RecruitmentQualification,
    RecruitmentQualificationCreate,
    RecruitmentQualificationUpdate,
    RecruitmentLeadCreate,
    RecruitmentLeadUpdate,
    RecruitmentActivityCreate,
    RecruitmentStatusChange,
    RecruitmentGeneralCommentCreate,
)
from rbac_utils import get_user_permissions, verify_permission
from supabase_db import SupabaseClient, get_db

logger = logging.getLogger(__name__)
router = APIRouter()

ALLOWED_STATUSES = {
    "Lead Generated",
    "Profile in Process",
    "Shortlisted",
    "Profile on Hold",
    "Rejected",
}
ALLOWED_ACTIVITY_TYPES = {
    "Note",
    "Call",
    "Interview",
    "Follow-up",
    "Status Change",
    "Email",
    "Review",
    "Creation",
    "Other",
}
EMAIL_REGEX = re.compile(r"^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$")
MONTH_REGEX = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
IST = pytz.timezone("Asia/Kolkata")


def compute_month_range_utc(month_str: str) -> tuple[str, str]:
    """
    Validate a 'YYYY-MM' month string and return (start_utc_iso, end_utc_iso)
    representing [start of month 00:00:00 IST, start of next month 00:00:00 IST)
    converted to URL-safe UTC ISO-8601 strings ending with 'Z'.
    """
    cleaned = (month_str or "").strip()
    if not MONTH_REGEX.match(cleaned):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid month '{month_str}'. Format must be YYYY-MM (01-12).",
        )
    year, month = int(cleaned[:4]), int(cleaned[5:7])
    next_year, next_month = (year + 1, 1) if month == 12 else (year, month + 1)

    start_ist = IST.localize(datetime(year, month, 1, 0, 0, 0))
    end_ist = IST.localize(datetime(next_year, next_month, 1, 0, 0, 0))

    start_utc = start_ist.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    end_utc = end_ist.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return start_utc, end_utc


# ─── Validation Helpers ───────────────────────────────────────────────────────

def validate_candidate_phone(phone: Optional[str]) -> str:
    """Validate 10-digit mobile number, stripping common Indian prefixes and punctuation."""
    if not phone or not phone.strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Phone number is required",
        )
    cleaned = re.sub(r"[\s\-\(\)\.]", "", phone.strip())
    if cleaned.startswith("+91"):
        cleaned = cleaned[3:]
    elif cleaned.startswith("91") and len(cleaned) == 12:
        cleaned = cleaned[2:]

    if not re.match(r"^[0-9]{10}$", cleaned):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Please enter a valid 10-digit mobile number",
        )
    return cleaned


def validate_candidate_email(email: Optional[str]) -> Optional[str]:
    """Validate standard email format if provided."""
    if not email or not email.strip():
        return None
    cleaned = email.strip()
    if not EMAIL_REGEX.match(cleaned):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid email address format",
        )
    return cleaned.lower()


def validate_google_drive_url(url: Optional[str]) -> Optional[str]:
    """
    Validate that resume_url is a legitimate HTTP/HTTPS Google Drive URL.
    Checks scheme and hostname strictly (drive.google.com or docs.google.com).
    """
    if not url or not url.strip():
        return None
    cleaned = url.strip()
    try:
        parsed = urlparse(cleaned)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid resume URL format",
        )

    if parsed.scheme.lower() not in ("http", "https"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Resume URL must use http or https protocol",
        )

    hostname = (parsed.hostname or "").lower()
    allowed_hostnames = {"drive.google.com", "docs.google.com"}

    is_valid = (
        hostname in allowed_hostnames
        or any(hostname.endswith("." + allowed) for allowed in allowed_hostnames)
    )

    if not is_valid:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Resume URL must be a valid Google Drive URL (drive.google.com or docs.google.com)",
        )

    return cleaned


def validate_candidate_status(status_val: Optional[str]) -> str:
    """Validate candidate status against the database check constraint set."""
    if not status_val or not status_val.strip():
        return "Lead Generated"
    cleaned = status_val.strip()
    if cleaned not in ALLOWED_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid status '{cleaned}'. Allowed statuses: {', '.join(sorted(ALLOWED_STATUSES))}",
        )
    return cleaned


def validate_iso_date(date_str: Optional[str], field_name: str = "date") -> Optional[str]:
    """Validate that date_str is a valid YYYY-MM-DD ISO date string."""
    if not date_str or not date_str.strip():
        return None
    cleaned = date_str.strip()
    try:
        parsed = datetime.strptime(cleaned, "%Y-%m-%d").date()
        return parsed.isoformat()
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid {field_name} '{cleaned}'. Format must be YYYY-MM-DD",
        )


def validate_activity_type(act_type: Optional[str]) -> str:
    """Validate activity type against allowed set (case-insensitive lookup)."""
    if not act_type or not act_type.strip():
        return "Note"
    cleaned = act_type.strip()
    matched = next((t for t in ALLOWED_ACTIVITY_TYPES if t.lower() == cleaned.lower()), None)
    if not matched:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid activity type '{cleaned}'. Allowed types: {', '.join(sorted(ALLOWED_ACTIVITY_TYPES))}",
        )
    return matched


def validate_category_name(name: Optional[str]) -> str:
    """Trim recruitment category name and reject empty or whitespace-only values."""
    if name is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Category name is required",
        )
    cleaned = name.strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Category name cannot be empty or whitespace only",
        )
    return cleaned


def _format_category_response(cat: dict) -> dict:
    """Normalize category response shape while preserving all DB columns."""
    item = dict(cat)
    if "category_name" not in item or item.get("category_name") is None:
        item["category_name"] = item.get("name", "")
    return item


def _extract_postgrest_error(exc: Exception) -> tuple[Optional[int], Optional[str], str]:
    """
    Extract (http_status, pg_or_postgrest_code, message) from a requests.HTTPError
    raised by SupabaseClient / PostgREST.
    """
    http_status = None
    code = None
    message = str(exc)

    response = getattr(exc, "response", None)
    if response is not None:
        http_status = getattr(response, "status_code", None)
        try:
            payload = response.json()
            if isinstance(payload, dict):
                code = payload.get("code")
                message = payload.get("message") or payload.get("detail") or message
        except Exception:
            text = getattr(response, "text", None)
            if text:
                message = text

    return http_status, code, message


def find_duplicate_category(
    db: SupabaseClient,
    name: str,
    exclude_category_id: Optional[int] = None,
) -> Optional[dict]:
    """
    Case-insensitive, whitespace-trimmed duplicate check for recruitment categories.
    Performed in Python instead of PostgREST ilike so wildcard characters ('%', '_')
    in user input are matched literally. The DB unique index on LOWER(TRIM(name))
    enforces concurrency safety.
    """
    normalized_target = name.strip().lower()
    res = db.table("recruitment_categories").select("category_id, name").execute()
    for row in (res.data or []):
        row_id = row.get("category_id")
        if exclude_category_id is not None and row_id == exclude_category_id:
            continue
        existing_name = (row.get("name") or "").strip().lower()
        if existing_name == normalized_target:
            return row
    return None


def validate_qualification_name(name: Optional[str]) -> str:
    """Trim recruitment qualification name and reject empty or whitespace-only values."""
    if name is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Qualification name is required",
        )
    cleaned = name.strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Qualification name cannot be empty or whitespace only",
        )
    return cleaned


def find_duplicate_qualification(
    db: SupabaseClient,
    name: str,
    exclude_qualification_id: Optional[int] = None,
) -> Optional[dict]:
    """
    Case-insensitive, whitespace-trimmed duplicate check for recruitment qualifications.
    Performed in Python instead of PostgREST ilike so wildcard characters ('%', '_')
    in user input are matched literally. The DB unique index on LOWER(TRIM(name))
    enforces concurrency safety.
    """
    normalized_target = name.strip().lower()
    res = db.table("recruitment_qualifications").select("qualification_id, name").execute()
    for row in (res.data or []):
        row_id = row.get("qualification_id")
        if exclude_qualification_id is not None and row_id == exclude_qualification_id:
            continue
        existing_name = (row.get("name") or "").strip().lower()
        if existing_name == normalized_target:
            return row
    return None


def resolve_category(db: SupabaseClient, category_id: Optional[int]) -> tuple[Optional[int], str]:
    """
    Validate category existence in recruitment_categories and return (category_id, category_name).
    Maintains denormalized category_name consistency.
    """
    if category_id is None:
        return None, "Unassigned"

    cat_res = (
        db.table("recruitment_categories")
        .select("category_id, name, is_active")
        .eq("category_id", category_id)
        .execute()
    )
    if not cat_res.data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Recruitment category with id {category_id} does not exist",
        )

    cat = cat_res.data[0]
    if not cat.get("is_active", True):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Recruitment category '{cat.get('name')}' is inactive",
        )

    return cat["category_id"], cat["name"]


def find_duplicate_candidates(
    db: SupabaseClient,
    phone: Optional[str],
    email: Optional[str] = None,
    exclude_id: Optional[int] = None,
) -> list[dict]:
    """Search for existing unarchived candidates matching phone or email."""
    matches = []
    if phone:
        q = (
            db.table("recruitment_leads")
            .select("lead_id, lead_code, candidate_name, phone, email, status, category_name, created_at")
            .eq("is_archived", False)
            .eq("phone", phone)
        )
        if exclude_id is not None:
            q = q.neq("lead_id", exclude_id)
        res = q.limit(5).execute()
        if res.data:
            matches.extend(res.data)

    if email and not matches:
        q = (
            db.table("recruitment_leads")
            .select("lead_id, lead_code, candidate_name, phone, email, status, category_name, created_at")
            .eq("is_archived", False)
            .eq("email", email.lower())
        )
        if exclude_id is not None:
            q = q.neq("lead_id", exclude_id)
        res = q.limit(5).execute()
        if res.data:
            matches.extend(res.data)

    return matches


# ─── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/categories")
def get_recruitment_categories(
    include_inactive: bool = Query(
        False,
        description="Include inactive categories (requires manage_recruitment_categories permission)",
    ),
    include_counts: bool = Query(
        False,
        description="Include assigned candidate counts per category (requires manage_recruitment_categories permission)",
    ),
    current_user: str = Depends(verify_permission("view_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    List recruitment categories.
    Default behavior returns active categories ordered by name for users with
    'view_recruitment'. Requesting inactive categories or candidate counts
    requires 'manage_recruitment_categories'.
    """
    if include_inactive or include_counts:
        perms = get_user_permissions(current_user, db)
        if "manage_recruitment_categories" not in perms:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied. Missing permission: 'manage_recruitment_categories'.",
            )

    try:
        query = db.table("recruitment_categories").select("*")
        if not include_inactive:
            query = query.eq("is_active", True)
        res = query.order("name").execute()

        categories = [_format_category_response(cat) for cat in (res.data or [])]

        if include_counts:
            for item in categories:
                cat_id = item.get("category_id")
                if cat_id is None:
                    item["candidate_count"] = 0
                    continue
                cnt_res = (
                    db.table("recruitment_leads")
                    .select("lead_id", count="exact")
                    .eq("category_id", cat_id)
                    .limit(1)
                    .execute()
                )
                item["candidate_count"] = (
                    cnt_res.count if cnt_res.count is not None else len(cnt_res.data or [])
                )

        return categories
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching recruitment categories: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching recruitment categories: {str(e)}",
        )


@router.post("/categories", status_code=status.HTTP_201_CREATED)
def create_recruitment_category(
    payload: RecruitmentCategoryCreate,
    current_user: str = Depends(verify_permission("manage_recruitment_categories")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Create a new recruitment category.
    Requires 'manage_recruitment_categories' permission and a valid Bearer JWT.
    Trims the category name, rejects empty names, and prevents case-insensitive
    / whitespace duplicates.
    """
    clean_name = validate_category_name(payload.name)
    clean_description = payload.description.strip() if payload.description else None
    if clean_description == "":
        clean_description = None

    try:
        duplicate = find_duplicate_category(db, clean_name)
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error checking duplicate category '{clean_name}': {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database error validating recruitment category uniqueness",
        )

    if duplicate:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A recruitment category named '{duplicate.get('name')}' already exists.",
        )

    try:
        res = db.table("recruitment_categories").insert({
            "name": clean_name,
            "description": clean_description,
            "is_active": True,
        }).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to create recruitment category",
            )
        logger.info(f"[RECRUITMENT] Category '{clean_name}' created by {current_user}")
        return _format_category_response(res.data[0])
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        http_status, code, message = _extract_postgrest_error(http_err)
        if code == "23505" or http_status == 409:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A recruitment category named '{clean_name}' already exists.",
            )
        if code == "22023" or code == "23514":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=message or "Invalid recruitment category data.",
            )
        logger.error(f"[RECRUITMENT] HTTP error creating category '{clean_name}': {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error creating recruitment category: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error creating recruitment category '{clean_name}': {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error creating recruitment category: {str(e)}",
        )


@router.patch("/categories/{category_id}")
def update_recruitment_category(
    category_id: int,
    payload: RecruitmentCategoryUpdate,
    current_user: str = Depends(verify_permission("manage_recruitment_categories")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Rename a recruitment category and/or update its description.
    Requires 'manage_recruitment_categories' permission and a valid Bearer JWT.

    When 'name' is provided, delegates to the PostgreSQL RPC
    'rename_recruitment_category' so updating recruitment_categories.name and
    synchronizing recruitment_leads.category_name happen atomically in one
    database transaction while preserving category_id.
    """
    update_fields = payload.model_dump(exclude_unset=True)
    if not update_fields:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="At least one field ('name' or 'description') must be provided.",
        )

    has_name = "name" in update_fields
    has_description = "description" in update_fields

    clean_description = None
    if has_description:
        raw_desc = update_fields["description"]
        if raw_desc is not None:
            stripped = raw_desc.strip()
            clean_description = stripped if stripped else None

    if has_name:
        clean_name = validate_category_name(update_fields["name"])

        try:
            duplicate = find_duplicate_category(db, clean_name, exclude_category_id=category_id)
        except Exception as e:
            logger.error(f"[RECRUITMENT] Error checking duplicate category '{clean_name}': {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Database error validating recruitment category uniqueness",
            )

        if duplicate:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A recruitment category named '{duplicate.get('name')}' already exists.",
            )

        try:
            rpc_res = db.rpc(
                "rename_recruitment_category",
                {
                    "p_category_id": category_id,
                    "p_new_name": clean_name,
                    "p_description": clean_description,
                    "p_update_description": has_description,
                },
            )
            if isinstance(rpc_res, list):
                rpc_res = rpc_res[0] if rpc_res else None
            if not rpc_res:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to rename recruitment category",
                )
            logger.info(
                f"[RECRUITMENT] Category {category_id} renamed to '{clean_name}' "
                f"by {current_user} (synced {rpc_res.get('updated_leads_count', 0)} lead(s))"
            )
            return _format_category_response(rpc_res)
        except HTTPException:
            raise
        except requests.HTTPError as http_err:
            http_status, code, message = _extract_postgrest_error(http_err)
            if code == "P0002":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Recruitment category with id {category_id} not found.",
                )
            if code == "23505" or http_status == 409:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"A recruitment category named '{clean_name}' already exists.",
                )
            if code == "22023":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=message or "Category name cannot be empty.",
                )
            if code == "PGRST202":
                logger.error(
                    "[RECRUITMENT] RPC 'rename_recruitment_category' not found. "
                    "Apply add_recruitment_category_management.sql migration."
                )
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=(
                        "Atomic category rename database function is not installed yet. "
                        "Apply the recruitment category management migration first."
                    ),
                )
            logger.error(f"[RECRUITMENT] HTTP error renaming category {category_id}: {message}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database error renaming recruitment category: {message}",
            )
        except Exception as e:
            logger.error(f"[RECRUITMENT] Error renaming category {category_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database error renaming recruitment category: {str(e)}",
            )

    # Description-only update (does not affect category name or recruitment_leads)
    try:
        existing_res = (
            db.table("recruitment_categories")
            .select("category_id")
            .eq("category_id", category_id)
            .execute()
        )
        if not existing_res.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Recruitment category with id {category_id} not found.",
            )

        res = (
            db.table("recruitment_categories")
            .eq("category_id", category_id)
            .update({
                "description": clean_description,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            })
            .execute()
        )
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to update recruitment category {category_id}",
            )
        logger.info(f"[RECRUITMENT] Category {category_id} description updated by {current_user}")
        return _format_category_response(res.data[0])
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error updating category {category_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error updating recruitment category: {str(e)}",
        )


@router.delete("/categories/{category_id}")
def delete_recruitment_category(
    category_id: int,
    current_user: str = Depends(verify_permission("manage_recruitment_categories")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Permanently delete a recruitment category ONLY when no candidates (active or
    archived) are assigned to it.
    Requires 'manage_recruitment_categories' permission and a valid Bearer JWT.

    Delegates to the PostgreSQL RPC 'delete_recruitment_category', which holds a
    row-level FOR UPDATE lock on the category row to prevent concurrent candidate
    creation from racing with deletion and triggering ON DELETE SET NULL.
    """
    try:
        rpc_res = db.rpc("delete_recruitment_category", {"p_category_id": category_id})
        if isinstance(rpc_res, list):
            rpc_res = rpc_res[0] if rpc_res else None
        if not rpc_res:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to delete recruitment category",
            )
        cat_name = rpc_res.get("name", "")
        logger.info(f"[RECRUITMENT] Category {category_id} ('{cat_name}') deleted by {current_user}")
        return {
            "deleted": True,
            "category_id": rpc_res.get("category_id", category_id),
            "name": cat_name,
            "message": f"Category '{cat_name}' deleted successfully.",
        }
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        http_status, code, message = _extract_postgrest_error(http_err)
        if code == "P0002":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Recruitment category with id {category_id} not found.",
            )
        if code == "23503":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=message or (
                    "Cannot delete this category because candidates are assigned to it. "
                    "Reassign those candidates to another category first."
                ),
            )
        if code == "PGRST202":
            logger.error(
                "[RECRUITMENT] RPC 'delete_recruitment_category' not found. "
                "Apply add_recruitment_category_management.sql migration."
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "Safe category deletion database function is not installed yet. "
                    "Apply the recruitment category management migration first."
                ),
            )
        logger.error(f"[RECRUITMENT] HTTP error deleting category {category_id}: {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error deleting recruitment category: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error deleting category {category_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error deleting recruitment category: {str(e)}",
        )


# ─── Qualification Management Endpoints ───────────────────────────────────────

@router.get("/qualifications")
def get_recruitment_qualifications(
    include_inactive: bool = Query(
        False,
        description="Include inactive qualifications (requires manage_recruitment_qualifications permission)",
    ),
    include_counts: bool = Query(
        False,
        description="Include assigned candidate counts per qualification (requires manage_recruitment_qualifications permission)",
    ),
    current_user: str = Depends(verify_permission("view_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    List recruitment highest qualification options.
    Default behavior returns active qualifications ordered by name for users with
    'view_recruitment'. Requesting inactive options or candidate counts requires
    'manage_recruitment_qualifications'.
    """
    if include_inactive or include_counts:
        perms = get_user_permissions(current_user, db)
        if "manage_recruitment_qualifications" not in perms:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied. Missing permission: 'manage_recruitment_qualifications'.",
            )

    try:
        query = db.table("recruitment_qualifications").select("*")
        if not include_inactive:
            query = query.eq("is_active", True)
        res = query.order("name").execute()
        qualifications = [dict(q) for q in (res.data or [])]

        if include_counts:
            leads_res = (
                db.table("recruitment_leads")
                .select("highest_qualification")
                .not_null("highest_qualification")
                .execute_all()
            )
            counts: dict[str, int] = {}
            for row in (leads_res.data or []):
                raw = row.get("highest_qualification")
                if raw is None:
                    continue
                norm = raw.strip().lower()
                if norm:
                    counts[norm] = counts.get(norm, 0) + 1

            for item in qualifications:
                norm_name = (item.get("name") or "").strip().lower()
                item["candidate_count"] = counts.get(norm_name, 0)

        return qualifications
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching recruitment qualifications: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching recruitment qualifications: {str(e)}",
        )


@router.post("/qualifications", status_code=status.HTTP_201_CREATED)
def create_recruitment_qualification(
    payload: RecruitmentQualificationCreate,
    current_user: str = Depends(verify_permission("manage_recruitment_qualifications")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Create a new recruitment highest qualification option.
    Requires 'manage_recruitment_qualifications' permission and a valid Bearer JWT.
    """
    clean_name = validate_qualification_name(payload.name)
    clean_description = payload.description.strip() if payload.description else None
    if clean_description == "":
        clean_description = None

    try:
        duplicate = find_duplicate_qualification(db, clean_name)
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error checking duplicate qualification '{clean_name}': {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Database error validating recruitment qualification uniqueness",
        )

    if duplicate:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A recruitment qualification named '{duplicate.get('name')}' already exists.",
        )

    try:
        res = db.table("recruitment_qualifications").insert({
            "name": clean_name,
            "description": clean_description,
            "is_active": True,
        }).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to create recruitment qualification",
            )
        logger.info(f"[RECRUITMENT] Qualification '{clean_name}' created by {current_user}")
        return dict(res.data[0])
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        http_status, code, message = _extract_postgrest_error(http_err)
        if code == "23505" or http_status == 409:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A recruitment qualification named '{clean_name}' already exists.",
            )
        if code == "22023" or code == "23514":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=message or "Invalid recruitment qualification data.",
            )
        logger.error(f"[RECRUITMENT] HTTP error creating qualification '{clean_name}': {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error creating recruitment qualification: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error creating recruitment qualification '{clean_name}': {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error creating recruitment qualification: {str(e)}",
        )


@router.patch("/qualifications/{qualification_id}")
def update_recruitment_qualification(
    qualification_id: int,
    payload: RecruitmentQualificationUpdate,
    current_user: str = Depends(verify_permission("manage_recruitment_qualifications")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Rename a recruitment highest qualification option and/or update its description.
    Requires 'manage_recruitment_qualifications' permission and a valid Bearer JWT.

    When 'name' is provided, delegates to the PostgreSQL RPC
    'rename_recruitment_qualification' so updating the master record and
    synchronizing recruitment_leads.highest_qualification happen atomically.
    """
    update_fields = payload.model_dump(exclude_unset=True)
    if not update_fields:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="At least one field ('name' or 'description') must be provided.",
        )

    has_name = "name" in update_fields
    has_description = "description" in update_fields

    clean_description = None
    if has_description:
        raw_desc = update_fields["description"]
        if raw_desc is not None:
            stripped = raw_desc.strip()
            clean_description = stripped if stripped else None

    if has_name:
        clean_name = validate_qualification_name(update_fields["name"])

        try:
            duplicate = find_duplicate_qualification(
                db, clean_name, exclude_qualification_id=qualification_id
            )
        except Exception as e:
            logger.error(f"[RECRUITMENT] Error checking duplicate qualification '{clean_name}': {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Database error validating recruitment qualification uniqueness",
            )

        if duplicate:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A recruitment qualification named '{duplicate.get('name')}' already exists.",
            )

        try:
            rpc_res = db.rpc(
                "rename_recruitment_qualification",
                {
                    "p_qualification_id": qualification_id,
                    "p_new_name": clean_name,
                    "p_description": clean_description,
                    "p_update_description": has_description,
                },
            )
            if isinstance(rpc_res, list):
                rpc_res = rpc_res[0] if rpc_res else None
            if not rpc_res:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Failed to rename recruitment qualification",
                )
            logger.info(
                f"[RECRUITMENT] Qualification {qualification_id} renamed to '{clean_name}' "
                f"by {current_user} (synced {rpc_res.get('updated_leads_count', 0)} lead(s))"
            )
            return dict(rpc_res)
        except HTTPException:
            raise
        except requests.HTTPError as http_err:
            http_status, code, message = _extract_postgrest_error(http_err)
            if code == "P0002":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Recruitment qualification with id {qualification_id} not found.",
                )
            if code == "23505" or http_status == 409:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"A recruitment qualification named '{clean_name}' already exists.",
                )
            if code == "22023":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=message or "Qualification name cannot be empty.",
                )
            if code == "PGRST202":
                logger.error(
                    "[RECRUITMENT] RPC 'rename_recruitment_qualification' not found. "
                    "Apply add_recruitment_qualifications.sql migration."
                )
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=(
                        "Atomic qualification rename database function is not installed yet. "
                        "Apply the recruitment qualifications migration first."
                    ),
                )
            logger.error(f"[RECRUITMENT] HTTP error renaming qualification {qualification_id}: {message}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database error renaming recruitment qualification: {message}",
            )
        except Exception as e:
            logger.error(f"[RECRUITMENT] Error renaming qualification {qualification_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database error renaming recruitment qualification: {str(e)}",
            )

    # Description-only update (does not affect name or recruitment_leads)
    try:
        existing_res = (
            db.table("recruitment_qualifications")
            .select("qualification_id")
            .eq("qualification_id", qualification_id)
            .execute()
        )
        if not existing_res.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Recruitment qualification with id {qualification_id} not found.",
            )

        res = (
            db.table("recruitment_qualifications")
            .eq("qualification_id", qualification_id)
            .update({"description": clean_description})
            .execute()
        )
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to update recruitment qualification {qualification_id}",
            )
        logger.info(
            f"[RECRUITMENT] Qualification {qualification_id} description updated by {current_user}"
        )
        return dict(res.data[0])
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error updating qualification {qualification_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error updating recruitment qualification: {str(e)}",
        )


@router.delete("/qualifications/{qualification_id}")
def delete_recruitment_qualification(
    qualification_id: int,
    current_user: str = Depends(verify_permission("manage_recruitment_qualifications")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Permanently delete a recruitment qualification option ONLY when no candidates
    (active or archived) use it.
    Requires 'manage_recruitment_qualifications' permission and a valid Bearer JWT.
    """
    try:
        rpc_res = db.rpc(
            "delete_recruitment_qualification",
            {"p_qualification_id": qualification_id},
        )
        if isinstance(rpc_res, list):
            rpc_res = rpc_res[0] if rpc_res else None
        if not rpc_res:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to delete recruitment qualification",
            )
        qual_name = rpc_res.get("name", "")
        logger.info(
            f"[RECRUITMENT] Qualification {qualification_id} ('{qual_name}') deleted by {current_user}"
        )
        return {
            "deleted": True,
            "qualification_id": rpc_res.get("qualification_id", qualification_id),
            "name": qual_name,
            "message": f"Qualification '{qual_name}' deleted successfully.",
        }
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        http_status, code, message = _extract_postgrest_error(http_err)
        if code == "P0002":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Recruitment qualification with id {qualification_id} not found.",
            )
        if code == "23503":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=message or (
                    "Cannot delete this qualification because candidates use it. "
                    "Update those candidates to another qualification first."
                ),
            )
        if code == "PGRST202":
            logger.error(
                "[RECRUITMENT] RPC 'delete_recruitment_qualification' not found. "
                "Apply add_recruitment_qualifications.sql migration."
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "Safe qualification deletion database function is not installed yet. "
                    "Apply the recruitment qualifications migration first."
                ),
            )
        logger.error(f"[RECRUITMENT] HTTP error deleting qualification {qualification_id}: {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error deleting recruitment qualification: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error deleting qualification {qualification_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error deleting recruitment qualification: {str(e)}",
        )


@router.get("/leads/check-duplicate", dependencies=[Depends(verify_permission("view_recruitment"))])
def check_duplicate_candidate(
    phone: Optional[str] = Query(None, description="Phone number to check"),
    email: Optional[str] = Query(None, description="Email address to check"),
    exclude_id: Optional[int] = Query(None, description="Exclude candidate lead_id"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Check if a candidate phone or email already exists in the talent pool.
    Informational endpoint used by UI warning dialogs.
    """
    try:
        clean_phone = None
        if phone:
            clean = re.sub(r"[\s\-\(\)\.]", "", phone.strip())
            if clean.startswith("+91"):
                clean = clean[3:]
            elif clean.startswith("91") and len(clean) == 12:
                clean = clean[2:]
            clean_phone = clean

        clean_email = email.strip().lower() if email else None
        duplicates = find_duplicate_candidates(
            db, phone=clean_phone, email=clean_email, exclude_id=exclude_id
        )
        return {
            "duplicate_found": len(duplicates) > 0,
            "matches": duplicates,
        }
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error checking duplicates: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error checking duplicates: {str(e)}",
        )


@router.get("/leads/follow-ups", dependencies=[Depends(verify_permission("view_recruitment"))])
def get_recruitment_follow_ups(
    filter_type: str = Query("all", pattern="^(all|overdue|today|upcoming)$", description="Filter type: all, overdue, today, upcoming"),
    reference_date: Optional[str] = Query(None, description="Reference ISO date YYYY-MM-DD, defaults to current UTC date"),
    category_id: Optional[int] = Query(None, description="Optional category filter"),
    limit: int = Query(50, ge=1, le=100, description="Page limit"),
    offset: int = Query(0, ge=0, description="Page offset"),
    db: SupabaseClient = Depends(get_db),
):
    """
    List candidate leads with scheduled follow-ups.
    Supports filtering by overdue, today, upcoming, or all scheduled follow-ups.
    """
    try:
        ref_date = validate_iso_date(reference_date, "reference_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d")

        query = db.table("recruitment_leads").select("*", count="exact")
        query = query.eq("is_archived", False).not_null("follow_up_date")

        if category_id is not None:
            query = query.eq("category_id", category_id)

        if filter_type == "overdue":
            query = query.lt("follow_up_date", ref_date).order("follow_up_date", desc=False)
        elif filter_type == "today":
            query = query.eq("follow_up_date", ref_date).order("candidate_name", desc=False)
        elif filter_type == "upcoming":
            query = query.gt("follow_up_date", ref_date).order("follow_up_date", desc=False)
        else:  # "all"
            query = query.order("follow_up_date", desc=False)

        resp = query.range(offset, offset + limit - 1).execute()
        leads = resp.data or []
        total = resp.count if resp.count is not None else len(leads)
        _attach_latest_comments(db, leads)

        return {
            "leads": leads,
            "total": total,
            "filter_type": filter_type,
            "reference_date": ref_date,
            "limit": limit,
            "offset": offset,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching candidate follow-ups: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching candidate follow-ups: {str(e)}",
        )


def _attach_latest_comments(db: SupabaseClient, leads: List[Dict[str, Any]]) -> None:
    """Attach the most recent recruitment_status_history entry to each lead in one batched query.

    Uses changed_at DESC, id DESC ordering. Gracefully leaves latest_comment as None if the
    history table is unavailable (for example, before its migration is applied).
    """
    if not leads:
        return

    for lead in leads:
        lead["latest_comment"] = None

    lead_ids = [lead["lead_id"] for lead in leads if lead.get("lead_id") is not None]
    if not lead_ids:
        return

    try:
        hist_resp = (
            db.table("recruitment_status_history")
            .select("id, lead_id, entry_type, old_status, new_status, comment, changed_by, changed_at")
            .in_("lead_id", lead_ids)
            .order("changed_at", desc=True)
            .order("id", desc=True)
            .execute_all()
        )
        latest_by_lead: Dict[int, Dict[str, Any]] = {}
        for row in hist_resp.data or []:
            if not isinstance(row, dict) or "entry_type" not in row or "comment" not in row:
                continue
            lid = row.get("lead_id")
            if lid is not None and lid not in latest_by_lead:
                latest_by_lead[lid] = row

        for lead in leads:
            lid = lead.get("lead_id")
            if lid is not None:
                lead["latest_comment"] = latest_by_lead.get(lid)
    except Exception as hist_err:
        logger.warning(f"[RECRUITMENT] Could not fetch latest status history comments: {hist_err}")


@router.get("/leads", dependencies=[Depends(verify_permission("view_recruitment"))])
def get_recruitment_leads(
    status_filter: Optional[str] = Query(None, alias="status", description="Filter by candidate status"),
    category_id: Optional[int] = Query(None, description="Filter by category ID"),
    search: Optional[str] = Query(None, description="Search candidate name, phone, email, lead_code"),
    follow_up: Optional[str] = Query(None, description="Filter: overdue, today, upcoming, or has_follow_up"),
    month: Optional[str] = Query(None, description="Filter created_at by month (YYYY-MM in IST)"),
    is_archived: bool = Query(False, description="Filter archived candidates"),
    limit: int = Query(25, ge=1, le=100, description="Page limit"),
    offset: int = Query(0, ge=0, description="Page offset"),
    db: SupabaseClient = Depends(get_db),
):
    """List candidate leads with filtering and pagination."""
    try:
        query = db.table("recruitment_leads").select("*", count="exact")
        query = query.eq("is_archived", is_archived)

        if status_filter:
            query = query.eq("status", status_filter)
        if category_id is not None:
            query = query.eq("category_id", category_id)

        if month and month.strip():
            start_utc, end_utc = compute_month_range_utc(month)
            query = query.gte("created_at", start_utc).lt("created_at", end_utc)

        if follow_up:
            today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
            f_clean = follow_up.strip().lower()
            if f_clean == "overdue":
                query = query.not_null("follow_up_date").lt("follow_up_date", today_str)
            elif f_clean == "today":
                query = query.eq("follow_up_date", today_str)
            elif f_clean == "upcoming":
                query = query.gt("follow_up_date", today_str)
            elif f_clean in ("has_follow_up", "all"):
                query = query.not_null("follow_up_date")
            else:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Invalid follow_up filter '{follow_up}'. Allowed: overdue, today, upcoming, has_follow_up",
                )

        if search and search.strip():
            clean_search = re.sub(r'[,.()"\']', "", search.strip())
            clean_search = clean_search.replace("%", "\\%").replace("_", "\\_")
            term = f"%{clean_search}%"
            query = query.or_(
                f"candidate_name.ilike.{term},"
                f"phone.ilike.{term},"
                f"email.ilike.{term},"
                f"lead_code.ilike.{term}"
            )

        resp = (
            query.order("created_at", desc=True)
            .range(offset, offset + limit - 1)
            .execute()
        )
        leads = resp.data or []
        total = resp.count if resp.count is not None else len(leads)
        _attach_latest_comments(db, leads)

        return {
            "leads": leads,
            "total": total,
            "limit": limit,
            "offset": offset,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching candidate leads: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching recruitment leads: {str(e)}",
        )


@router.get("/leads/{lead_id}", dependencies=[Depends(verify_permission("view_recruitment"))])
def get_recruitment_lead(
    lead_id: int,
    db: SupabaseClient = Depends(get_db),
):
    """Retrieve details for a single candidate lead."""
    try:
        res = db.table("recruitment_leads").select("*").eq("lead_id", lead_id).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
        return res.data[0]
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching candidate lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching candidate lead: {str(e)}",
        )


@router.get("/leads/{lead_id}/activities", dependencies=[Depends(verify_permission("view_recruitment"))])
def get_candidate_activities(
    lead_id: int,
    order: str = Query("asc", pattern="^(asc|desc)$", description="Chronological ordering: 'asc' (oldest first) or 'desc' (newest first)"),
    limit: int = Query(50, ge=1, le=200, description="Page limit"),
    offset: int = Query(0, ge=0, description="Page offset"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Retrieve activity history for a candidate lead, ordered chronologically.
    Verifies candidate existence and respects immutability.
    """
    try:
        lead_check = db.table("recruitment_leads").select("lead_id, lead_code, candidate_name").eq("lead_id", lead_id).execute()
        if not lead_check.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
        candidate = lead_check.data[0]

        is_desc = (order.lower() == "desc")
        query = (
            db.table("recruitment_activities")
            .select("*", count="exact")
            .eq("lead_id", lead_id)
            .order("logged_at", desc=is_desc)
            .order("activity_id", desc=is_desc)
            .range(offset, offset + limit - 1)
        )
        resp = query.execute()
        activities = resp.data or []
        total = resp.count if resp.count is not None else len(activities)

        return {
            "lead_id": lead_id,
            "candidate_name": candidate.get("candidate_name"),
            "lead_code": candidate.get("lead_code"),
            "activities": activities,
            "total": total,
            "order": order.lower(),
            "limit": limit,
            "offset": offset,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching activities for lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching candidate activities: {str(e)}",
        )


@router.post("/leads/{lead_id}/activities", status_code=status.HTTP_201_CREATED)
def record_candidate_activity(
    lead_id: int,
    payload: RecruitmentActivityCreate,
    current_user: str = Depends(verify_permission("manage_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Record an activity (Note, Call, Interview, Follow-up, etc.) for a candidate lead.
    Identity is strictly derived from the authenticated context (current_user).
    Client-provided logged_by or created_by values are never accepted.
    If follow_up_date is provided, recruitment_leads.follow_up_date is synchronized.
    """
    try:
        lead_check = db.table("recruitment_leads").select("lead_id, status").eq("lead_id", lead_id).execute()
        if not lead_check.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error checking lead {lead_id} for activity recording: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error checking candidate lead: {str(e)}",
        )

    summary = (payload.summary or "").strip()
    if not summary:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Activity summary is required",
        )

    activity_type = validate_activity_type(payload.activity_type)
    follow_up_date = validate_iso_date(payload.follow_up_date, "follow_up_date")

    activity_data = {
        "lead_id": lead_id,
        "activity_type": activity_type,
        "summary": summary,
        "details": payload.details.strip() if payload.details else None,
        "outcome": payload.outcome.strip() if payload.outcome else None,
        "next_action": payload.next_action.strip() if payload.next_action else None,
        "follow_up_date": follow_up_date,
        "logged_by": current_user,  # Derived strictly from trusted auth context
        "is_auto": False,
    }

    try:
        res = db.table("recruitment_activities").insert(activity_data).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to record activity in database",
            )
        created_activity = res.data[0]
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error inserting activity for lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error inserting activity: {str(e)}",
        )

    # If follow_up_date is provided, synchronize it to recruitment_leads
    if follow_up_date:
        try:
            db.table("recruitment_leads").eq("lead_id", lead_id).update({
                "follow_up_date": follow_up_date,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }).execute()
        except Exception as sync_err:
            logger.warning(
                f"[RECRUITMENT] Recorded activity {created_activity.get('activity_id')} "
                f"but failed to sync follow_up_date to lead {lead_id}: {sync_err}"
            )

    return created_activity


@router.get("/leads/{lead_id}/status-history", dependencies=[Depends(verify_permission("view_recruitment"))])
def get_candidate_status_history(
    lead_id: int,
    limit: int = Query(50, ge=1, le=200, description="Page limit"),
    offset: int = Query(0, ge=0, description="Page offset"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Retrieve status change history and general comments for a candidate,
    ordered newest entry first.
    Requires 'view_recruitment' permission and a valid Bearer JWT.
    """
    try:
        lead_check = (
            db.table("recruitment_leads")
            .select("lead_id, lead_code, candidate_name, status")
            .eq("lead_id", lead_id)
            .execute()
        )
        if not lead_check.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
        candidate = lead_check.data[0]

        resp = (
            db.table("recruitment_status_history")
            .select("*", count="exact")
            .eq("lead_id", lead_id)
            .order("changed_at", desc=True)
            .order("id", desc=True)
            .range(offset, offset + limit - 1)
            .execute()
        )
        history = resp.data or []
        total = resp.count if resp.count is not None else len(history)

        return {
            "lead_id": lead_id,
            "lead_code": candidate.get("lead_code"),
            "candidate_name": candidate.get("candidate_name"),
            "current_status": candidate.get("status"),
            "history": history,
            "total": total,
            "limit": limit,
            "offset": offset,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error fetching status history for lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error fetching candidate status history: {str(e)}",
        )


@router.post("/leads/{lead_id}/status-history/comments", status_code=status.HTTP_201_CREATED)
def add_candidate_general_comment(
    lead_id: int,
    payload: RecruitmentGeneralCommentCreate,
    current_user: str = Depends(verify_permission("manage_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Add a general comment to a candidate's history without changing their status.
    Acting user ('changed_by') is derived strictly from the verified JWT.
    Timestamp ('changed_at') is generated by PostgreSQL.
    """
    clean_comment = (payload.comment or "").strip()
    if not clean_comment:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Comment text is required and cannot be empty.",
        )

    try:
        lead_check = (
            db.table("recruitment_leads")
            .select("lead_id")
            .eq("lead_id", lead_id)
            .execute()
        )
        if not lead_check.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error verifying lead {lead_id} for comment: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error checking candidate lead: {str(e)}",
        )

    entry_data = {
        "lead_id": lead_id,
        "old_status": None,
        "new_status": None,
        "comment": clean_comment,
        "entry_type": "general_comment",
        "changed_by": current_user,  # Strictly from verified JWT
    }

    try:
        res = db.table("recruitment_status_history").insert(entry_data).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to save comment to candidate status history",
            )
        return res.data[0]
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        _, code, message = _extract_postgrest_error(http_err)
        if code == "23514" or code == "22023":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=message or "Invalid comment data.",
            )
        logger.error(f"[RECRUITMENT] HTTP error inserting comment for lead {lead_id}: {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error saving comment: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error inserting comment for lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error saving comment: {str(e)}",
        )


@router.post("/leads/{lead_id}/status")
def change_candidate_status(
    lead_id: int,
    payload: RecruitmentStatusChange,
    current_user: str = Depends(verify_permission("manage_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Atomic status transition endpoint for candidate leads.
    Validates against the five permitted statuses:
      - Lead Generated
      - Profile in Process
      - Shortlisted
      - Profile on Hold
      - Rejected
    Requires a non-empty comment when the status actually changes.
    Delegates to PostgreSQL RPC 'change_recruitment_lead_status' so updating the
    candidate status, inserting into recruitment_status_history, and syncing
    recruitment_activities execute in a single atomic transaction.
    Does not create duplicate history entries when the status is unchanged.
    """
    try:
        existing_res = db.table("recruitment_leads").select("*").eq("lead_id", lead_id).execute()
        if not existing_res.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
        existing_lead = existing_res.data[0]
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error loading lead {lead_id} for status change: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error loading candidate lead: {str(e)}",
        )

    new_status = validate_candidate_status(payload.status)
    old_status = existing_lead.get("status", "Lead Generated")
    follow_up_date = validate_iso_date(payload.follow_up_date, "follow_up_date")
    has_follow_up = payload.follow_up_date is not None

    raw_comment = payload.comment if payload.comment is not None else payload.status_notes
    clean_comment = (raw_comment or "").strip()

    # Enforce mandatory comment whenever the status is actually changing
    if new_status != old_status and not clean_comment:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A comment is required when changing a candidate's status.",
        )

    try:
        rpc_res = db.rpc(
            "change_recruitment_lead_status",
            {
                "p_lead_id": lead_id,
                "p_new_status": new_status,
                "p_comment": clean_comment or "",
                "p_changed_by": current_user,  # Strictly from verified JWT
                "p_follow_up_date": follow_up_date,
                "p_update_follow_up": has_follow_up,
            },
        )
        if isinstance(rpc_res, list):
            rpc_res = rpc_res[0] if rpc_res else None
        if not rpc_res:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to update status for candidate lead {lead_id}",
            )
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        _, code, message = _extract_postgrest_error(http_err)
        if code == "P0002":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found.",
            )
        if code in ("22023", "23514"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=message or "Invalid status change request.",
            )
        if code == "PGRST202":
            logger.error(
                "[RECRUITMENT] RPC 'change_recruitment_lead_status' not found. "
                "Apply add_recruitment_status_history.sql migration."
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "Atomic status history database function is not installed yet. "
                    "Apply the add_recruitment_status_history.sql migration first."
                ),
            )
        logger.error(f"[RECRUITMENT] HTTP error updating status for lead {lead_id}: {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error updating candidate status: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Database error updating status for lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error updating candidate status: {str(e)}",
        )

    changed = bool(rpc_res.get("changed", False))
    activity_record = rpc_res.get("activity")
    return {
        "success": True,
        "changed": changed,
        "lead": rpc_res.get("lead", existing_lead),
        "history_entry": rpc_res.get("history_entry"),
        "activity_logged": bool(activity_record),
        "activity": activity_record,
        "activity_error": None,
    }


@router.post("/leads")
def create_recruitment_lead(
    payload: RecruitmentLeadCreate,
    current_user: str = Depends(verify_permission("manage_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Create a new candidate lead.
    Validates required fields, phone/email, Google Drive URL, and checks duplicates.
    lead_code is auto-generated by the PostgreSQL sequence trigger.
    created_by is populated strictly from the authenticated identity.
    """
    candidate_name = payload.candidate_name.strip()
    if not candidate_name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Candidate name is required",
        )

    phone = validate_candidate_phone(payload.phone)
    alternate_phone = validate_candidate_phone(payload.alternate_phone) if payload.alternate_phone else None
    email = validate_candidate_email(payload.email)
    resume_url = validate_google_drive_url(payload.resume_url)
    status_val = validate_candidate_status(payload.status)
    follow_up_date = validate_iso_date(payload.follow_up_date, "follow_up_date")

    if payload.total_experience_years < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Total experience years must be >= 0",
        )
    if payload.current_ctc is not None and payload.current_ctc < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Current CTC must be >= 0",
        )
    if payload.expected_ctc is not None and payload.expected_ctc < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Expected CTC must be >= 0",
        )
    if payload.notice_period_days is not None and payload.notice_period_days < 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Notice period days must be >= 0",
        )

    resolved_cat_id, category_name = resolve_category(db, payload.category_id)

    # Duplicate check: warn/conflict if duplicate exists and client has not confirmed allow_duplicate
    duplicates = find_duplicate_candidates(db, phone=phone, email=email)
    if duplicates and not payload.allow_duplicate:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "DUPLICATE_CANDIDATE",
                "message": f"A candidate with phone '{phone}' or email '{email or ''}' already exists.",
                "existing_candidate": duplicates[0],
            },
        )

    # Construct insert record. Notice lead_code is omitted so the DB trigger populates it.
    lead_record = {
        "candidate_name": candidate_name,
        "email": email,
        "phone": phone,
        "alternate_phone": alternate_phone,
        "city": payload.city.strip() if payload.city else None,
        "state": payload.state.strip() if payload.state else "Gujarat",
        "category_id": resolved_cat_id,
        "category_name": category_name,
        "source": payload.source.strip() if payload.source else "Manual",
        "current_company": payload.current_company.strip() if payload.current_company else None,
        "current_designation": payload.current_designation.strip() if payload.current_designation else None,
        "total_experience_years": payload.total_experience_years,
        "highest_qualification": payload.highest_qualification.strip() if payload.highest_qualification else None,
        "current_ctc": payload.current_ctc,
        "expected_ctc": payload.expected_ctc,
        "notice_period_days": payload.notice_period_days,
        "key_skills": payload.key_skills.strip() if payload.key_skills else None,
        "resume_url": resume_url,
        "questionnaire_responses": payload.questionnaire_responses or {},
        "status": status_val,
        "status_notes": payload.status_notes.strip() if payload.status_notes else None,
        "follow_up_date": follow_up_date,
        "assigned_to": payload.assigned_to.strip() if payload.assigned_to else None,
        "created_by": current_user,
        "is_archived": False,
    }

    try:
        res = db.table("recruitment_leads").insert(lead_record).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to create candidate lead record in database",
            )
        created_lead = res.data[0]
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Failed to insert candidate lead: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error creating candidate lead: {str(e)}",
        )

    # Initial append-only activity log entry.
    # Handled with graceful fallback: failure to log the audit entry does not invalidate
    # the created lead, as multi-table transactions are not supported over REST.
    new_lead_id = created_lead["lead_id"]
    try:
        activity_data = {
            "lead_id": new_lead_id,
            "activity_type": "Creation",
            "new_status": status_val,
            "summary": f"Candidate profile created by {current_user}",
            "logged_by": current_user,
            "is_auto": True,
        }
        db.table("recruitment_activities").insert(activity_data).execute()
    except Exception as act_err:
        logger.warning(
            f"[RECRUITMENT] Created lead {new_lead_id} but failed to log activity audit entry: {act_err}"
        )

    return created_lead


@router.patch("/leads/{lead_id}")
def update_recruitment_lead(
    lead_id: int,
    payload: RecruitmentLeadUpdate,
    current_user: str = Depends(verify_permission("manage_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Update editable fields of a candidate lead.
    Prohibits modifying lead_id, lead_code, created_by, or created_at.
    Maintains category consistency and updates updated_at.
    """
    try:
        existing_res = db.table("recruitment_leads").select("*").eq("lead_id", lead_id).execute()
        if not existing_res.data:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found",
            )
        existing_lead = existing_res.data[0]
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error loading candidate lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error loading candidate lead: {str(e)}",
        )

    update_payload = payload.model_dump(exclude_unset=True)

    # Explicitly prohibit immutable audit and identity fields
    for forbidden in ("lead_id", "lead_code", "created_by", "created_at"):
        update_payload.pop(forbidden, None)

    if not update_payload:
        return existing_lead

    update_data = {}

    if "candidate_name" in update_payload:
        val = (update_payload["candidate_name"] or "").strip()
        if not val:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Candidate name cannot be empty",
            )
        update_data["candidate_name"] = val

    if "phone" in update_payload:
        update_data["phone"] = validate_candidate_phone(update_payload["phone"])

    if "alternate_phone" in update_payload:
        val = update_payload["alternate_phone"]
        update_data["alternate_phone"] = validate_candidate_phone(val) if val else None

    if "email" in update_payload:
        update_data["email"] = validate_candidate_email(update_payload["email"])

    if "resume_url" in update_payload:
        update_data["resume_url"] = validate_google_drive_url(update_payload["resume_url"])

    if "category_id" in update_payload:
        cat_id, cat_name = resolve_category(db, update_payload["category_id"])
        update_data["category_id"] = cat_id
        update_data["category_name"] = cat_name

    if "status" in update_payload:
        update_data["status"] = validate_candidate_status(update_payload["status"])

    if "total_experience_years" in update_payload:
        exp = update_payload["total_experience_years"]
        if exp is not None and exp < 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Total experience years must be >= 0",
            )
        update_data["total_experience_years"] = exp

    if "current_ctc" in update_payload:
        ctc = update_payload["current_ctc"]
        if ctc is not None and ctc < 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Current CTC must be >= 0",
            )
        update_data["current_ctc"] = ctc

    if "expected_ctc" in update_payload:
        ctc = update_payload["expected_ctc"]
        if ctc is not None and ctc < 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Expected CTC must be >= 0",
            )
        update_data["expected_ctc"] = ctc

    if "notice_period_days" in update_payload:
        np_days = update_payload["notice_period_days"]
        if np_days is not None and np_days < 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Notice period days must be >= 0",
            )
        update_data["notice_period_days"] = np_days

    if "follow_up_date" in update_payload:
        update_data["follow_up_date"] = validate_iso_date(update_payload["follow_up_date"], "follow_up_date")

    # Simple scalar and dictionary fields
    for field in (
        "city",
        "state",
        "source",
        "current_company",
        "current_designation",
        "highest_qualification",
        "key_skills",
        "questionnaire_responses",
        "status_notes",
        "assigned_to",
        "is_archived",
    ):
        if field in update_payload:
            update_data[field] = update_payload[field]

    old_status = existing_lead.get("status")
    status_change_target: Optional[str] = None
    status_change_comment: Optional[str] = None
    if "status" in update_data:
        requested_status = update_data.pop("status")
        if requested_status != old_status:
            clean_comment = (update_data.get("status_notes") or "").strip()
            if not clean_comment:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="A comment (status_notes) is required when changing a candidate's status.",
                )
            status_change_target = requested_status
            status_change_comment = clean_comment

    # Execute status change + any accompanying scalar updates atomically in ONE RPC
    if status_change_target is not None:
        other_fields = {k: v for k, v in update_data.items() if k != "status_notes"}
        try:
            if other_fields:
                rpc_res = db.rpc(
                    "update_recruitment_lead_with_status",
                    {
                        "p_lead_id": lead_id,
                        "p_fields": other_fields,
                        "p_new_status": status_change_target,
                        "p_comment": status_change_comment or "",
                        "p_changed_by": current_user,
                    },
                )
            else:
                rpc_res = db.rpc(
                    "change_recruitment_lead_status",
                    {
                        "p_lead_id": lead_id,
                        "p_new_status": status_change_target,
                        "p_comment": status_change_comment or "",
                        "p_changed_by": current_user,
                        "p_follow_up_date": update_data.get("follow_up_date"),
                        "p_update_follow_up": "follow_up_date" in update_data,
                    },
                )
            if isinstance(rpc_res, list):
                rpc_res = rpc_res[0] if rpc_res else None
            if not rpc_res or not rpc_res.get("lead"):
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=f"Failed to update candidate lead {lead_id}",
                )
            return rpc_res["lead"]
        except HTTPException:
            raise
        except requests.HTTPError as http_err:
            _, code, message = _extract_postgrest_error(http_err)
            if code == "P0002":
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Candidate lead with id {lead_id} not found.",
                )
            if code in ("22023", "23514"):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=message or "Invalid status change request.",
                )
            if code == "PGRST202":
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=(
                        "Atomic status history database function is not installed yet. "
                        "Apply the add_recruitment_status_history.sql migration first."
                    ),
                )
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database error updating candidate status: {message}",
            )
        except Exception as e:
            logger.error(f"[RECRUITMENT] Error atomically updating lead {lead_id}: {e}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Database error updating candidate lead: {str(e)}",
            )

    if not update_data:
        return existing_lead

    update_data["updated_at"] = datetime.now(timezone.utc).isoformat()

    try:
        res = db.table("recruitment_leads").eq("lead_id", lead_id).update(update_data).execute()
        if not res.data:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to update candidate lead {lead_id}",
            )
        updated_lead = res.data[0]
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[RECRUITMENT] Failed to update candidate lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error updating candidate lead: {str(e)}",
        )

    return updated_lead


@router.delete("/leads/{lead_id}")
def delete_recruitment_lead(
    lead_id: int,
    current_user: str = Depends(verify_permission("manage_recruitment")),
    db: SupabaseClient = Depends(get_db),
):
    """
    Permanently delete a candidate lead and its associated recruitment_activities
    atomically inside a single PostgreSQL transaction.

    Requires 'manage_recruitment' permission and a valid Bearer JWT.
    Does NOT use soft archival (is_archived) and never deletes recruitment categories
    or unrelated records.

    Delegates to the PostgreSQL RPC 'delete_recruitment_lead' because
    recruitment_activities.lead_id uses ON DELETE RESTRICT and is protected by the
    append-only trigger trg_prevent_recruitment_activity_mutation.
    """
    try:
        rpc_res = db.rpc("delete_recruitment_lead", {"p_lead_id": lead_id})
        if isinstance(rpc_res, list):
            rpc_res = rpc_res[0] if rpc_res else None
        if not rpc_res:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to delete candidate lead",
            )
        lead_code = rpc_res.get("lead_code", "")
        candidate_name = rpc_res.get("candidate_name", "")
        deleted_activities = rpc_res.get("deleted_activities_count", 0)
        deleted_history = rpc_res.get("deleted_history_count", 0)
        logger.info(
            f"[RECRUITMENT] Candidate {lead_id} ({lead_code}, '{candidate_name}') "
            f"permanently deleted by {current_user} "
            f"(removed {deleted_activities} activity record(s), "
            f"{deleted_history} status history record(s))"
        )
        return {
            "deleted": True,
            "lead_id": rpc_res.get("lead_id", lead_id),
            "lead_code": lead_code,
            "candidate_name": candidate_name,
            "deleted_activities_count": deleted_activities,
            "deleted_history_count": deleted_history,
            "message": f"Candidate '{candidate_name}' ({lead_code}) permanently deleted.",
        }
    except HTTPException:
        raise
    except requests.HTTPError as http_err:
        http_status, code, message = _extract_postgrest_error(http_err)
        if code == "P0002":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Candidate lead with id {lead_id} not found.",
            )
        if code == "23503":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=message or "Cannot delete candidate due to related database records.",
            )
        if code == "PGRST202":
            logger.error(
                "[RECRUITMENT] RPC 'delete_recruitment_lead' not found. "
                "Apply add_recruitment_lead_permanent_delete.sql migration."
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=(
                    "Permanent candidate deletion database function is not installed yet. "
                    "Apply the add_recruitment_lead_permanent_delete.sql migration first."
                ),
            )
        logger.error(f"[RECRUITMENT] HTTP error deleting candidate lead {lead_id}: {message}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error deleting candidate lead: {message}",
        )
    except Exception as e:
        logger.error(f"[RECRUITMENT] Error deleting candidate lead {lead_id}: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database error deleting candidate lead: {str(e)}",
        )
