"""
Calling List / Automation Router — v3
Handles telecaller call assignments, call logging, admin distribution,
and load-aware auto-distribution with APScheduler.
"""

import os
import math
import logging
from collections import defaultdict
from datetime import datetime, date, timedelta
import pytz
from typing import Optional, Dict, Any

from fastapi import APIRouter, Depends, Query, HTTPException, Header, Body
from pydantic import BaseModel
from supabase_db import SupabaseClient, get_db
from rbac_utils import verify_permission
from activity_logger import get_activity_logger

router = APIRouter()
logger = logging.getLogger("automation")

def get_today_ist() -> str:
    """Returns today's date in YYYY-MM-DD format using IST timezone."""
    ist = pytz.timezone('Asia/Kolkata')
    return datetime.now(ist).date().isoformat()

# ─── Pydantic Models ─────────────────────────────────────

class CallStatusUpdate(BaseModel):
    assignment_id: int
    call_outcome: str  # 'connected', 'not_reachable', 'callback', 'wrong_number'
    notes: Optional[str] = None
    callback_date: Optional[str] = None
    survey_data: Optional[Dict[str, Any]] = None

class ReassignRequest(BaseModel):
    assignment_id: int
    new_user_email: str

class BulkReassignRequest(BaseModel):
    target_email: str
    priority: str  # 'High', 'Medium', 'Low'
    count: int  # how many to assign

class TransferPendingRequest(BaseModel):
    from_user_email: str
    to_user_email: str

class AdhocCallRequest(BaseModel):
    entity_id: int          # customer_id or distributor_id
    entity_type: str        # 'customer' or 'distributor'
    call_outcome: str       # connected, not_reachable, callback, wrong_number
    notes: Optional[str] = None
    callback_date: Optional[str] = None
    survey_data: Optional[Dict[str, Any]] = None

class ReorderAssignmentsRequest(BaseModel):
    assignment_ids: list[int]

class CallOverrunReasonRequest(BaseModel):
    assignment_id: Optional[int] = None
    entity_id: Optional[int] = None
    entity_type: Optional[str] = None
    customer_name: Optional[str] = None
    elapsed_minutes: int
    reason: str
    log_id: Optional[int] = None

VALID_OUTCOMES = {'connected', 'not_reachable', 'callback', 'wrong_number', 'take_order'}

# ─── Distribution Logic ──────────────────────────────────

def _get_present_sales_managers(db: SupabaseClient) -> list:
    """Get sales manager users from app_users table, filtered by today's attendance."""
    try:
        res = db.table("app_users").select("email, name, role").execute()
        users = res.data or []
        
        all_sales_managers = [
            u for u in users
            if u.get("role", "").lower() == "sales_manager"
        ]
        
        # Filter by today's attendance (IST)
        today_str = get_today_ist()
        att_res = db.table("telecaller_attendance") \
            .select("user_email, is_present") \
            .eq("attendance_date", today_str) \
            .eq("is_present", True) \
            .execute()
            
        present_emails = {row["user_email"] for row in (att_res.data or [])}
        
        sales_managers = [t for t in all_sales_managers if t["email"] in present_emails]
        
        if not sales_managers:
            sales_managers = all_sales_managers
            
        return sales_managers
    except Exception as e:
        logger.error(f"[DIST] Error fetching sales managers: {e}", exc_info=True)
        return []

def _get_telecaller_emails(db: SupabaseClient) -> list:
    """Get active telecaller users from app_users table."""
    try:
        res = db.table("app_users").select("email, name, role, is_active").execute()
        users = res.data or []
        
        telecaller_roles = {"telecaller", "staff", "telecaller1", "telecaller2"}
        all_telecallers = [
            u for u in users
            if u.get("is_active", True) is not False
            and (u.get("role", "").lower().replace(" ", "_") in telecaller_roles
               or "telecaller" in u.get("role", "").lower())
        ]
        return all_telecallers
    except Exception as e:
        logger.error(f"[DIST] Error fetching telecallers: {e}", exc_info=True)
        return []


def _check_already_distributed(db: SupabaseClient, target_date: str, valid_emails: list = None) -> bool:
    """
    Idempotency check: are there assignments for this date for VALID telecallers?
    If valid_emails is provided, only count assignments where user_email is in that list.
    Ghost assignments (for removed users) are ignored.
    """
    try:
        res = db.table("calling_assignments") \
            .select("assignment_id, user_email") \
            .eq("assigned_date", target_date) \
            .execute()
        all_rows = res.data or []
        if valid_emails:
            # Only count assignments for currently active telecallers
            valid_rows = [r for r in all_rows if r.get("user_email") in valid_emails]
            ghost_rows = [r for r in all_rows if r.get("user_email") not in valid_emails]
            found = len(valid_rows) > 0
            logger.info(
                f"[DIST] Idempotency check for {target_date}: total_rows={len(all_rows)}, "
                f"valid_rows={len(valid_rows)}, ghost_rows={len(ghost_rows)}, "
                f"valid_emails={valid_emails}, already_distributed={found}"
            )
            if ghost_rows:
                logger.warning(f"[DIST] ⚠️ Found {len(ghost_rows)} ghost assignments for unknown users: "
                               f"{list(set(r['user_email'] for r in ghost_rows))} — these will be cleared")
        else:
            found = len(all_rows) > 0
            logger.info(f"[DIST] Idempotency check for {target_date}: already_distributed={found} (rows={len(all_rows)})")
        return found
    except Exception as ex:
        logger.warning(f"[DIST] Idempotency check failed ({ex}), falling back to False")
        return False


def _get_pending_counts(db: SupabaseClient, emails: list) -> dict:
    """Get current pending assignment counts per telecaller (load-aware)."""
    counts = {e: 0 for e in emails}
    try:
        res = db.table("calling_assignments") \
            .select("user_email") \
            .eq("status", "Pending") \
            .in_("user_email", emails) \
            .execute()
        for row in res.data or []:
            email = row.get("user_email")
            if email in counts:
                counts[email] += 1
        logger.info(f"[DIST] Pending counts per telecaller: {counts}")
    except Exception as e:
        logger.error(f"[DIST] Error fetching pending counts: {e}")
    return counts


def distribute_calls(db: SupabaseClient, admin_email: str = "system", force: bool = False) -> dict:
    """
    Load-aware, idempotent distribution of pending customers to telecallers.
    Queries the `customers` table — calling_assignments.customer_id = customers.customer_id.
    If force=True, clears any ghost/stale assignments for today before checking idempotency.
    """
    today_str = get_today_ist()
    logger.info(f"[DIST] ===== distribute_calls START (date={today_str}, triggered_by={admin_email}, force={force}) =====")

    # 1. Get sales managers FIRST so we can do smart idempotency check
    telecallers = _get_present_sales_managers(db)
    if not telecallers:
        logger.warning("[DIST] ❌ No active telecallers found (or none marked present) — aborting distribution!")
        try:
            db.table("notifications").insert({
                "user_email": admin_email if admin_email not in ("system", "system_scheduler") else "system@internal",
                "title": "⚠️ No Telecallers Present",
                "message": "Auto-distribution failed: Zero telecallers are marked as present today.",
                "notification_type": "warning",
                "entity_type": "calling_list",
                "is_read": False,
            }).execute()
        except Exception as ne:
            logger.error(f"[DIST] Failed to send no-telecaller notification: {ne}")
        return {"message": "No telecallers marked present", "status": "error", "total_calls": 0}

    valid_emails = [t["email"] for t in telecallers]
    logger.info(f"[DIST] Telecallers to distribute to: {valid_emails}")

    # 2. Clear ghost assignments (assignments for users no longer in the system)
    # (Removed old pending cleanup per user request - pending assignments now roll over)
    try:
        # Get ALL valid app_users
        users_res = db.table("app_users").select("email").execute()
        all_user_emails = {u["email"] for u in (users_res.data or [])}

        ghost_res = db.table("calling_assignments") \
            .select("assignment_id, user_email") \
            .eq("status", "Pending") \
            .execute()
            
        ghost_rows = [r for r in (ghost_res.data or []) if r.get("user_email") not in all_user_emails]
        if ghost_rows:
            ghost_ids = [r["assignment_id"] for r in ghost_rows]
            logger.warning(f"[DIST] 🗑️ Deleting {len(ghost_rows)} ghost assignments for unknown users: "
                           f"{list(set(r['user_email'] for r in ghost_rows))}")
            for gid in ghost_ids:
                db.table("calling_assignments").eq("assignment_id", gid).delete().execute()
            logger.info(f"[DIST] Ghost cleanup complete — deleted {len(ghost_ids)} rows")
    except Exception as ge:
        logger.warning(f"[DIST] Cleanup tasks failed (non-fatal): {ge}")

    # 3. Smart idempotency check — only block if VALID telecallers already have assignments
    already = _check_already_distributed(db, today_str, valid_emails=valid_emails)
    if already and not force:
        logger.info(f"[DIST] Already distributed for {today_str} to valid telecallers — skipping. Use force=True to override.")
        return {"message": "Already distributed for today", "status": "skipped"}
    elif already and force:
        logger.info(f"[DIST] force=True — clearing existing valid assignments and re-distributing")
        try:
            existing_res = db.table("calling_assignments") \
                .select("assignment_id") \
                .eq("assigned_date", today_str) \
                .eq("status", "Pending") \
                .execute()
            for row in (existing_res.data or []):
                db.table("calling_assignments").eq("assignment_id", row["assignment_id"]).delete().execute()
            logger.info(f"[DIST] Force-cleared {len(existing_res.data or [])} existing pending assignments")
        except Exception as fe:
            logger.error(f"[DIST] Force-clear failed: {fe}")

    emails = valid_emails  # Already fetched above

    # 3. Get distributors to call (top 150, ordered by priority_score descending)
    # NOTE: calling_assignments.customer_id stores distributor_id here due to schema reuse.
    # See: Switch Call Distribution to Distributors Table (implementation doc)
    customers_to_call = []
    try:
        dist_res = db.table("distributors") \
            .select("distributor_id, mantri_name, mantri_mobile, village, priority_score, priority_label") \
            .order("priority_score", desc=True) \
            .limit(150) \
            .execute()
        raw_distributors = dist_res.data or []
        
        # Map distributor fields to customer fields to avoid breaking downstream logic
        for d in raw_distributors:
            customers_to_call.append({
                "customer_id": d.get("distributor_id"),
                "name": d.get("mantri_name"),
                "mobile": d.get("mantri_mobile"),
                "village": d.get("village"),
                "priority_score": d.get("priority_score"),
                "priority_label": d.get("priority_label")
            })
            
        logger.info(f"[DIST] Fetched {len(customers_to_call)} distributors (top 150 by priority_score)")
    except Exception as e:
        logger.error(f"[DIST] ❌ Failed to fetch distributors: {e}", exc_info=True)
        # Raise a plain RuntimeError (not HTTPException) so this is safe to call
        # from both the scheduler background job AND HTTP endpoints.
        raise RuntimeError(f"Failed to fetch distributors: {e}") from e
        
    if customers_to_call:
        logger.info(f"[DIST] Sample distributor IDs: {[c['customer_id'] for c in customers_to_call[:5]]}")

    if not customers_to_call:
        logger.warning("[DIST] ❌ No distributors found to distribute.")
        return {"message": "No distributors to distribute", "status": "empty", "total_calls": 0}

    # 4. Load-aware distribution: fewer pending → more new calls
    pending_counts = _get_pending_counts(db, emails)
    sorted_emails = sorted(emails, key=lambda e: pending_counts.get(e, 0))
    logger.info(f"[DIST] Sorted telecallers by load (least busy first): {sorted_emails}")

    # 4b. Fetch historical affinity from call logs
    affinity_map = {}
    try:
        history_res = db.table("call_logs").select("customer_id, user_email").execute()
        for row in (history_res.data or []):
            affinity_map[row["customer_id"]] = row["user_email"]
        logger.info(f"[DIST] Loaded {len(affinity_map)} affinity entries from call_logs")
    except Exception as e:
        logger.warning(f"[DIST] Could not load affinity map (non-fatal): {e}")

    # 5. Skip distributors who already have a Pending assignment
    existing_pending = set()
    try:
        ep_res = db.table("calling_assignments") \
            .select("customer_id") \
            .eq("status", "Pending") \
            .in_("customer_id", [c["customer_id"] for c in customers_to_call]) \
            .execute()
        for r in (ep_res.data or []):
            existing_pending.add(r["customer_id"])
    except Exception as e:
        logger.warning(f"[DIST] Could not load existing pending assignments (non-fatal): {e}")

    # 6. Round-robin assignment
    assignments = []
    notifications_map = {}
    for i, cust in enumerate(customers_to_call):
        cust_id = cust["customer_id"]
        if cust_id in existing_pending:
            continue
            
        assigned_email = affinity_map.get(cust_id)
        if not assigned_email or assigned_email not in emails:
            assigned_email = sorted_emails[i % len(sorted_emails)]

        priority = cust.get("priority_label") or "Medium"
        reason = "Historical Affinity" if cust_id in affinity_map else "Auto-assigned"
        assignments.append({
            "user_email": assigned_email,
            "customer_id": cust_id,
            "entity_type": "distributor",
            "priority": priority,
            "reason": reason,
            "assigned_date": today_str,
            "status": "Pending",
            "notes": "",
        })
        notifications_map[assigned_email] = notifications_map.get(assigned_email, 0) + 1

    logger.info(f"[DIST] Built {len(assignments)} assignments. Distribution: {notifications_map}")

    # 6. Bulk insert assignments
    if assignments:
        batch_size = 50
        batches_inserted = 0
        for i in range(0, len(assignments), batch_size):
            batch = assignments[i:i + batch_size]
            try:
                db.table("calling_assignments").insert(batch).execute()
                batches_inserted += 1
                logger.info(f"[DIST] Inserted batch {batches_inserted} ({len(batch)} rows)")
            except Exception as be:
                logger.error(f"[DIST] ❌ Batch insert failed (batch {batches_inserted+1}): {be}", exc_info=True)
                raise RuntimeError(f"Batch insert failed: {be}") from be
        logger.info(f"[DIST] ✅ All {batches_inserted} batch(es) inserted successfully")

    # 7. Send notifications to telecallers
    notification_records = []
    for email, count in notifications_map.items():
        notification_records.append({
            "user_email": email,
            "title": "📞 New Calls Assigned",
            "message": f"You have {count} new calls assigned for today.",
            "notification_type": "info",
            "entity_type": "calling_list",
            "is_read": False,
        })
    if notification_records:
        try:
            db.table("notifications").insert(notification_records).execute()
            logger.info(f"[DIST] Sent {len(notification_records)} notifications")
        except Exception as ne:
            logger.warning(f"[DIST] Notification insert failed (non-fatal): {ne}")

    result = {
        "message": "Distribution successful",
        "status": "success",
        "total_calls": len(assignments),
        "telecaller_count": len(sorted_emails),
        "calls_per_person": math.ceil(len(assignments) / len(sorted_emails)) if sorted_emails else 0,
        "distribution": {email: count for email, count in notifications_map.items()},
    }
    logger.info(f"[DIST] ===== distribute_calls END: {result} =====")
    return result


# ─── Endpoints ────────────────────────────────────────────

@router.get("/debug-state")
def debug_state(db: SupabaseClient = Depends(get_db)):
    """
    Debug endpoint: returns current system state to diagnose distribution issues.
    Hit GET /api/automation/debug-state in browser to see full diagnostics.
    """
    import os
    today_str = get_today_ist()

    # 1. Scheduler env
    scheduler_enabled = os.environ.get("SCHEDULER_ENABLED", "").strip()

    # 2. Telecallers
    try:
        users_res = db.table("app_users").select("email, name, role").execute()
        all_users = users_res.data or []
        telecaller_roles = {"telecaller", "staff", "telecaller1", "telecaller2"}
        telecallers = [
            u for u in all_users
            if u.get("role", "").lower().replace(" ", "_") in telecaller_roles
               or "telecaller" in u.get("role", "").lower()
        ]
    except Exception as e:
        all_users = []
        telecallers = []
        logger.error(f"[DEBUG] app_users query failed: {e}")

    # 3. Customers count
    try:
        cust_res = db.table("distributors").select("distributor_id").limit(5).execute()
        cust_sample = [c["distributor_id"] for c in (cust_res.data or [])]
        cust_count_res = db.table("distributors").select("distributor_id").execute()
        cust_total = len(cust_count_res.data or [])
        
        scored_res = db.table("distributors").select("distributor_id").gte("priority_score", 0).limit(1).execute()
        has_scored = len(scored_res.data or []) > 0
    except Exception as e:
        cust_sample = []
        cust_total = -1
        has_scored = False
        logger.error(f"[DEBUG] distributors query failed: {e}")

    # 4. Assignments for today
    try:
        today_res = db.table("calling_assignments") \
            .select("assignment_id, user_email, status") \
            .eq("assigned_date", today_str) \
            .execute()
        today_assignments = today_res.data or []
    except Exception as e:
        today_assignments = []
        logger.error(f"[DEBUG] calling_assignments query failed: {e}")

    # 5. All-time assignment count
    try:
        all_assign_res = db.table("calling_assignments").select("assignment_id").execute()
        total_assignments = len(all_assign_res.data or [])
    except Exception as e:
        total_assignments = -1

    return {
        "debug": True,
        "today": today_str,
        "scheduler_enabled_env": scheduler_enabled,
        "scheduler_will_run": scheduler_enabled == "1",
        "all_app_users": [{"email": u["email"], "role": u["role"]} for u in all_users],
        "telecallers_found": [{"email": t["email"], "role": t["role"]} for t in telecallers],
        "telecaller_count": len(telecallers),
        "customers_total": cust_total,
        "customers_sample_ids": cust_sample,
        "has_scored_distributors": has_scored,
        "assignments_for_today": len(today_assignments),
        "already_distributed_today": len(today_assignments) > 0,
        "total_assignments_ever": total_assignments,
        "today_summary": {
            email: {"pending": sum(1 for a in today_assignments if a["user_email"] == email and a["status"] == "Pending"),
                    "called": sum(1 for a in today_assignments if a["user_email"] == email and a["status"] != "Pending")}
            for email in set(a["user_email"] for a in today_assignments)
        },
        "diagnosis": {
            "scheduler_issue": scheduler_enabled != "1",
            "no_telecallers": len(telecallers) == 0,
            "no_customers": cust_total == 0,
            "already_distributed": len(today_assignments) > 0,
        }
    }


import time
ROLE_CACHE_TTL = 60  # 1 minute, best-effort per-worker
_ROLE_CACHE = {}  # email -> (role, expires_at)

def get_user_role_cached(email: str, db: SupabaseClient) -> str:
    cached = _ROLE_CACHE.get(email)
    if cached and time.time() < cached[1]:
        return cached[0]
    
    role_res = db.table("app_users").select("role").eq("email", email).execute()
    role = role_res.data[0].get("role", "").lower() if role_res.data else ""
    _ROLE_CACHE[email] = (role, time.time() + ROLE_CACHE_TTL)
    return role



@router.get("/my-assignments", dependencies=[Depends(verify_permission("view_calling_list"))])
def get_my_assignments(
    status: Optional[str] = Query(None),
    from_date: Optional[str] = Query(None, description="Start date (YYYY-MM-DD)"),
    to_date: Optional[str] = Query(None, description="End date (YYYY-MM-DD)"),
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=1000),
    target_email: Optional[str] = Query(None, description="Admin only: view assignments for specific user"),
    user_email: str = Header(..., alias="x-user-email"),
    user_role: str = Header(None, alias="x-user-role"),
    db: SupabaseClient = Depends(get_db),
):
    """Fetch paginated assignments for the logged-in user or admin."""
    logger.info(f"[MY-ASSIGN] Request: user={user_email}, role={user_role}, target={target_email}, status={status}, page={page}, limit={limit}")
    try:
        offset = (page - 1) * limit
        # Fallback to header if cache/DB fails, but trust DB first
        role = get_user_role_cached(user_email, db) or (user_role or "").lower()

        # Determine filtering
        query = db.table("calling_assignments").select("*")
        count_query = db.table("calling_assignments").select("assignment_id", count="exact")

        if role == "admin":
            if target_email:
                query = query.eq("user_email", target_email)
                count_query = count_query.eq("user_email", target_email)
            else:
                query = query.eq("user_email", user_email)
                count_query = count_query.eq("user_email", user_email)
        else:
            query = query.eq("user_email", user_email)
            count_query = count_query.eq("user_email", user_email)
            
        # Telecaller Tab 0 specifically excludes Scheduled Callbacks (they go to Tab 2)
        if role == "telecaller" and status == "Pending":
            query = query.neq("reason", "Scheduled Callback")
            count_query = count_query.neq("reason", "Scheduled Callback")

        # Date range filter will be applied in Python after enrichment with call_logs
        # (last_call.called_at is the correct timestamp, not updated_at on calling_assignments)

        # Sorting
        if status:
            # Respect a user's custom drag-and-drop order first (sort_order, nulls last),
            # then fall back to newest-first by assignment_id.
            if status == "completed":
                query = query.neq("status", "Pending")
                count_query = count_query.neq("status", "Pending")
                query = query.order("assignment_id", desc=True)
                paginate_in_python = True
            else:
                query = query.eq("status", status)
                count_query = count_query.eq("status", status)
                query = query.order("sort_order", desc=False, nulls="nullslast").order("assignment_id", desc=True)
                paginate_in_python = False
        else:
            query = query.order("sort_order", desc=False, nulls="nullslast").order("assignment_id", desc=True)
            paginate_in_python = False

        if paginate_in_python:
            # Completed tab: fetch ALL matching rows, then sort newest-first by the last-call
            # time in Python (the call time lives in call_logs, not on the assignment row)
            # and paginate afterwards. This ensures page 1 always shows the most recent calls
            # instead of dropping them onto later pages by assignment_id order.
            full_res = query.execute_all()
            assignments = full_res.data or []
        else:
            query = query.limit(limit).offset(offset)
            res = query.execute()
            assignments = res.data or []
        logger.info(f"[MY-ASSIGN] Raw assignments fetched: {len(assignments)} rows")

        # Total count
        count_res = count_query.execute()
        total = count_res.count if hasattr(count_res, "count") and count_res.count is not None else len(count_res.data or [])
        logger.info(f"[MY-ASSIGN] Total count for pagination: {total}")

        # Enrich with details based on entity_type
        # We need to separate them by entity_type to fetch from correct tables
        # We collect all IDs and query both tables to be completely resilient against incorrect or missing entity_type
        all_ids = list(set([a["customer_id"] for a in assignments if a.get("customer_id")]))

        logger.info(f"[MY-ASSIGN] Enriching {len(all_ids)} customer/distributor IDs from both tables")
        
        customers_map = {}
        if all_ids:
            try:
                dist_res = db.table("distributors") \
                    .select("distributor_id, mantri_name, village, taluka, district, state, mantri_mobile, priority_score, priority_label") \
                    .in_("distributor_id", all_ids) \
                    .execute()
                for d in (dist_res.data or []):
                    customers_map[("distributor", d["distributor_id"])] = {
                        "name": d.get("mantri_name"),
                        "mobile": d.get("mantri_mobile"),
                        "village": d.get("village"),
                        "taluka": d.get("taluka"),
                        "district": d.get("district"),
                        "state": d.get("state") or "Gujarat",
                        "priority_score": d.get("priority_score"),
                        "priority_label": d.get("priority_label")
                    }
            except Exception as e:
                logger.error(f"[MY-ASSIGN] ❌ Distributor enrichment failed: {e}", exc_info=True)
                
            try:
                cust_res = db.table("customers") \
                    .select("customer_id, name, village, taluka, district, state, mobile, customer_code") \
                    .in_("customer_id", all_ids) \
                    .execute()
                for c in (cust_res.data or []):
                    customers_map[("customer", c["customer_id"])] = {
                        "name": c.get("name"),
                        "mobile": c.get("mobile"),
                        "village": c.get("village"),
                        "taluka": c.get("taluka"),
                        "district": c.get("district"),
                        "state": c.get("state") or "Gujarat",
                        "customer_code": c.get("customer_code"),
                        "priority_score": 0,
                        "priority_label": "None"
                    }
            except Exception as e:
                logger.error(f"[MY-ASSIGN] ❌ Customer enrichment failed: {e}", exc_info=True)

        # Fetch last call details
        last_calls_map = {}
        if all_ids:
            try:
                logs_res = db.table("call_logs") \
                    .select("customer_id, call_outcome, notes, called_at, user_email") \
                    .in_("customer_id", all_ids) \
                    .order("called_at", desc=True) \
                    .execute()
                for log in (logs_res.data or []):
                    # Map called_at to created_at for frontend compatibility
                    log["created_at"] = log.pop("called_at", None)
                    cid = log["customer_id"]
                    if cid not in last_calls_map:
                        last_calls_map[cid] = log
            except Exception as e:
                logger.error(f"[MY-ASSIGN] ❌ Last call log enrichment failed: {e}", exc_info=True)

        enhanced = []
        for a in assignments:
            cid = a.get("customer_id")
            etype = a.get("entity_type")
            
            c = customers_map.get((etype, cid)) if etype else None
            
            if not c:
                # Try both for legacy records or incorrect entity_type tags
                c = customers_map.get(("customer", cid)) or customers_map.get(("distributor", cid), {})
                
            last_call = last_calls_map.get(cid)
            enhanced.append({
                **a,
                "name": c.get("name") or "Unknown",
                "mobile": c.get("mobile", ""),
                "village": c.get("village", ""),
                "taluka": c.get("taluka", ""),
                "district": c.get("district", ""),
                "state": c.get("state") or "Gujarat",
                "customer_code": c.get("customer_code"),
                "priority_score": c.get("priority_score", 0),
                "priority_label": c.get("priority_label", "LOW"),
                "last_call": last_call,
            })

        # Completed tab: sort newest-first by the last-call time, then filter by date range, then paginate in Python.
        if paginate_in_python:
            enhanced.sort(key=lambda a: str((a.get("last_call") or {}).get("created_at") or a.get("assigned_date") or ""), reverse=True)

            # Apply date range filter on last_call.created_at (IST-aware)
            if from_date or to_date:
                tz = pytz.timezone("Asia/Kolkata")
                from_dt = None
                to_dt = None
                try:
                    if from_date:
                        from_dt = tz.localize(datetime.strptime(from_date, "%Y-%m-%d"))
                    if to_date:
                        to_dt_naive = datetime.strptime(to_date, "%Y-%m-%d").replace(hour=23, minute=59, second=59)
                        to_dt = tz.localize(to_dt_naive)
                except ValueError:
                    pass

                def _in_range(a):
                    raw = (a.get("last_call") or {}).get("created_at")
                    if not raw:
                        return False
                    try:
                        ts_raw = raw.replace("Z", "+00:00")
                        ts = datetime.fromisoformat(ts_raw)
                        # Convert to IST for comparison
                        ts_ist = ts.astimezone(tz)
                        if from_dt and ts_ist < from_dt:
                            return False
                        if to_dt and ts_ist > to_dt:
                            return False
                        return True
                    except Exception:
                        return False

                enhanced = [a for a in enhanced if _in_range(a)]
                total = len(enhanced)

            enhanced = enhanced[offset:offset + limit]

        # Summary counts
        all_query = db.table("calling_assignments").select("status")
        if role == "admin":
            if target_email:
                all_query = all_query.eq("user_email", target_email)
            else:
                all_query = all_query.eq("user_email", user_email)
        elif role == "sales_manager":
            all_query = all_query.eq("user_email", user_email).eq("entity_type", "distributor")
        else:
            all_query = all_query.eq("user_email", user_email).eq("entity_type", "customer")
            
        all_res = all_query.execute_all()
        all_assignments = all_res.data or []
        pending = sum(1 for x in all_assignments if x["status"] == "Pending")
        called = sum(1 for x in all_assignments if x["status"] != "Pending")
        logger.info(f"[MY-ASSIGN] Summary — total={len(all_assignments)}, pending={pending}, called={called}")

        return {
            "assignments": enhanced,
            "pagination": {
                "page": page,
                "limit": limit,
                "total": total,
                "total_pages": math.ceil(total / limit) if total > 0 else 1,
            },
            "summary": {
                "total": len(all_assignments),
                "pending": pending,
                "called": called,
            },
        }

    except Exception as e:
        logger.error(f"[MY-ASSIGN] ❌ Unhandled exception: {e}", exc_info=True)
        return {"assignments": [], "error": str(e), "pagination": {"page": 1, "limit": 20, "total": 0, "total_pages": 1}, "summary": {"total": 0, "pending": 0, "called": 0}}


@router.post("/reorder-assignments", dependencies=[Depends(verify_permission("view_calling_list"))])
def reorder_assignments(
    body: ReorderAssignmentsRequest,
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """Persist a user's custom drag-and-drop order for their calling list.

    The provided assignment_ids are stored top-to-bottom, each receiving an
    incrementing sort_order. /my-assignments orders by sort_order (nulls last)
    so reordered calls stay in place across page/tab navigation.
    """
    if not body.assignment_ids:
        raise HTTPException(status_code=400, detail="assignment_ids must not be empty")
    try:
        for idx, assignment_id in enumerate(body.assignment_ids):
            db.table("calling_assignments") \
                .eq("assignment_id", assignment_id) \
                .update({"sort_order": idx}) \
                .execute()
        logger.info(f"[REORDER] user={user_email} saved order for {len(body.assignment_ids)} assignments")
        return {"message": "Reorder saved", "status": "success", "count": len(body.assignment_ids)}
    except Exception as e:
        logger.error(f"[REORDER] ❌ Failed to save order: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Failed to save order: {e}")


@router.get("/my-callbacks", dependencies=[Depends(verify_permission("view_calling_list"))])
def get_my_callbacks(
    date: Optional[str] = Query(None),
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Get pending assignments flagged as 'Scheduled Callback' for the logged-in user.
    If 'date' is provided, returns callbacks scheduled for that specific date.
    Otherwise, returns all pending scheduled callbacks (today + upcoming).
    """
    try:
        if user_email:
            user_email = user_email.strip()
            try:
                from routers.notifications import check_and_notify_due_callbacks
                check_and_notify_due_callbacks(db, user_email)
            except Exception:
                pass
        if not user_email:
            raise HTTPException(status_code=401, detail="User email required")

        q = db.table("calling_assignments").select("*") \
            .eq("user_email", user_email) \
            .eq("status", "Pending") \
            .eq("reason", "Scheduled Callback")

        if date:
            # When a specific date is requested, only show callbacks scheduled that day.
            start_of_date = f"{date}T00:00:00"
            end_of_date = f"{date}T23:59:59"
            q = q.gte("assigned_date", start_of_date).lte("assigned_date", end_of_date)
        # Otherwise show ALL pending scheduled callbacks (today + upcoming) so a
        # just-scheduled follow-up is always visible.

        # Soonest follow-up first.
        q = q.order("assigned_date", desc=False)

        res = q.execute()
        assignments = res.data or []

        # We collect all IDs and query both tables to be completely resilient against incorrect or missing entity_type
        all_ids = list(set([a["customer_id"] for a in assignments if a.get("customer_id")]))

        customers_map = {}
        if all_ids:
            try:
                dist_res = db.table("distributors") \
                    .select("distributor_id, mantri_name, village, taluka, district, mantri_mobile, priority_score, priority_label") \
                    .in_("distributor_id", all_ids) \
                    .execute()
                for d in (dist_res.data or []):
                    customers_map[("distributor", d["distributor_id"])] = {
                        "name": d.get("mantri_name"),
                        "mobile": d.get("mantri_mobile"),
                        "village": d.get("village"),
                        "priority_score": d.get("priority_score"),
                        "priority_label": d.get("priority_label"),
                    }
            except Exception as e:
                logger.error(f"[MY-CALLBACKS] Distributor enrichment failed: {e}", exc_info=True)

            try:
                cust_res = db.table("customers") \
                    .select("customer_id, name, village, taluka, district, mobile, customer_code") \
                    .in_("customer_id", all_ids) \
                    .execute()
                for c in (cust_res.data or []):
                    customers_map[("customer", c["customer_id"])] = {
                        "name": c.get("name"),
                        "mobile": c.get("mobile"),
                        "village": c.get("village"),
                        "customer_code": c.get("customer_code"),
                        "priority_score": 0,
                        "priority_label": "None",
                    }
            except Exception as e:
                logger.error(f"[MY-CALLBACKS] Customer enrichment failed: {e}", exc_info=True)

        enhanced = []
        for a in assignments:
            cid = a.get("customer_id")
            etype = a.get("entity_type")
            
            c = customers_map.get((etype, cid)) if etype else None
            if not c:
                c = customers_map.get(("customer", cid)) or customers_map.get(("distributor", cid), {})
                
            enhanced.append({
                **a,
                "name": c.get("name", "Unknown"),
                "mobile": c.get("mobile", ""),
                "village": c.get("village", ""),
                "customer_code": c.get("customer_code"),
                "priority_score": c.get("priority_score", 0),
                "priority_label": c.get("priority_label", "LOW"),
            })

        return enhanced
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[MY-CALLBACKS] ❌ Exception: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/calling-summary", dependencies=[Depends(verify_permission("view_calling_list"))])
def get_calling_summary(
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    try:
        if user_email:
            try:
                from routers.notifications import check_and_notify_due_callbacks
                check_and_notify_due_callbacks(db, user_email.strip())
            except Exception:
                pass

        role = get_user_role_cached(user_email, db)
        
        # We use count="exact" with limit=1 to avoid fetching thousands of rows
        # and bypass the 1,000-row default limit, fixing the miscalculation bug.
        
        # Helper to build the base query
        def get_base_query():
            q = db.table("calling_assignments").select("*", count="exact").eq("user_email", user_email).limit(1)
            if role == "sales_manager":
                q = q.eq("entity_type", "distributor")
            return q
            
        # 1. Pending (To Call) count
        pending_q = get_base_query().eq("status", "Pending")
        if role == "telecaller":
            pending_q = pending_q.neq("reason", "Scheduled Callback")
        pending_res = pending_q.execute()
        pending = pending_res.count if pending_res.count is not None else 0
        
        # 2. Called (Completed) count
        called_q = get_base_query().neq("status", "Pending")
        called_res = called_q.execute()
        called = called_res.count if called_res.count is not None else 0

        summary = {
            "to_call": pending,
            "called": called,
        }
        
        if role == "telecaller":
            # 3. Callbacks count (Pending Scheduled Callbacks)
            cb_q = get_base_query().eq("status", "Pending").eq("reason", "Scheduled Callback")
            cb_res = cb_q.execute()
            callbacks = cb_res.count if cb_res.count is not None else 0
            
            # 4. Confirmation calls count
            conf_res = db.table("telecaller_orders").select("*", count="exact") \
                .eq("telecaller_email", user_email) \
                .eq("status", "unconfirmed") \
                .limit(1) \
                .execute()
                
            summary["callbacks"] = callbacks
            summary["confirmation_calls"] = conf_res.count if conf_res.count is not None else 0
            
        return summary
    except Exception as e:
        logger.error(f"[CALLING-SUMMARY] ❌ Exception: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))



# In-memory dictionary to store call timers without needing SQL migrations right away.
# Key: f"{user_email}_{assignment_id}", Value: start_time (datetime)
_CALL_TIMERS = {}

class StartCallTimerRequest(BaseModel):
    assignment_id: Optional[int] = None
    entity_id: Optional[int] = None
    entity_type: Optional[str] = None

@router.post("/start-call-timer")
def start_call_timer(
    body: StartCallTimerRequest,
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """Telecaller clicked Call, start the timer and record immutable CALL_START log."""
    try:
        now_utc = datetime.now(pytz.utc)

        # Store in memory for duration tracking
        if body.assignment_id is not None:
            _CALL_TIMERS[f"{user_email}_{body.assignment_id}"] = now_utc
            # Save call_started_at on the assignment (survives server restarts)
            try:
                db.table("calling_assignments") \
                    .eq("assignment_id", body.assignment_id) \
                    .eq("user_email", user_email) \
                    .update({"call_started_at": now_utc.isoformat()}).execute()
            except Exception:
                pass
        if body.entity_id is not None:
            _CALL_TIMERS[f"{user_email}_entity_{body.entity_id}"] = now_utc

        # Record immutable CALL_START event so earlier days' first-call clicks are never overwritten
        try:
            logger_service = get_activity_logger(db)
            logger_service.log_activity(
                user_email=user_email,
                action_type="CALL_START",
                action_description="Clicked Call button",
                entity_type=body.entity_type or ("assignment" if body.assignment_id is not None else "customer"),
                entity_id=body.entity_id if body.entity_id is not None else body.assignment_id,
            )
        except Exception as log_err:
            logger.warning(f"Failed to log CALL_START activity: {log_err}")

        return {"message": "Timer started"}
    except Exception as e:
        logger.error(f"Error starting call timer: {e}")
        raise HTTPException(status_code=500, detail="Failed to start call timer")


@router.post("/submit-call-overrun-reason")
def submit_call_overrun_reason(
    body: CallOverrunReasonRequest,
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """Record mandatory explanation when a telecaller call exceeds 15 minutes."""
    clean_reason = (body.reason or "").strip()
    if len(clean_reason) < 5:
        raise HTTPException(
            status_code=400,
            detail="Please provide a valid reason (at least 5 characters) explaining why the call exceeded 15 minutes.",
        )

    elapsed_mins = max(int(body.elapsed_minutes or 15), 15)
    norm_email = user_email.strip().lower()

    # Resolve customer/entity name if not supplied
    cust_label = (body.customer_name or "").strip() or "Unknown"
    if cust_label == "Unknown" and body.entity_id:
        try:
            if body.entity_type == "customer":
                r = db.table("customers").select("name").eq("customer_id", body.entity_id).execute()
                if r.data and r.data[0].get("name"):
                    cust_label = r.data[0]["name"]
            else:
                r = db.table("distributors").select("mantri_name").eq("distributor_id", body.entity_id).execute()
                if r.data and r.data[0].get("mantri_name"):
                    cust_label = r.data[0]["mantri_name"]
        except Exception:
            pass

    # 1. If call_logs row already inserted, append overrun reason to its notes
    if body.log_id:
        try:
            existing_log = (
                db.table("call_logs")
                .select("log_id, user_email, notes")
                .eq("log_id", body.log_id)
                .limit(1)
                .execute()
            )
            if existing_log.data:
                row = existing_log.data[0]
                if (row.get("user_email") or "").strip().lower() == norm_email:
                    tag = f"[Overrun Reason ({elapsed_mins}m): {clean_reason}]"
                    prev_notes = (row.get("notes") or "").strip()
                    if tag not in prev_notes:
                        updated_notes = f"{prev_notes} | {tag}" if prev_notes else tag
                        db.table("call_logs").eq("log_id", body.log_id).update({"notes": updated_notes}).execute()
        except Exception as log_upd_err:
            logger.warning(f"[OVERRUN] Failed to append overrun reason to call_log {body.log_id}: {log_upd_err}")

    # 2. Log permanent activity record
    try:
        logger_service = get_activity_logger(db)
        logger_service.log_activity(
            user_email=user_email,
            action_type="CALL_OVERRUN_REASON",
            action_description=f"Call took {elapsed_mins} mins (>15m limit) for {cust_label}. Reason: {clean_reason}",
            entity_type=body.entity_type or ("assignment" if body.assignment_id else "customer"),
            entity_id=body.entity_id if body.entity_id is not None else body.assignment_id,
            entity_name=cust_label,
        )
    except Exception as act_err:
        logger.warning(f"[OVERRUN] Activity log failed: {act_err}")

    # 3. Notify admins/developers
    try:
        caller_name = norm_email.split("@")[0]
        u_res = db.table("app_users").select("name").ilike("email", norm_email).execute()
        if u_res.data and u_res.data[0].get("name"):
            caller_name = u_res.data[0]["name"]

        from routers.notifications import create_notification_helper
        admins_res = db.table("app_users").select("email").in_("role", ["admin", "developer"]).execute()
        for admin in (admins_res.data or []):
            if (admin.get("email") or "").strip().lower() != norm_email:
                create_notification_helper(
                    db,
                    title=f"⏱️ Call Overrun ({elapsed_mins} mins)",
                    message=f"{caller_name} took {elapsed_mins} mins on call with {cust_label}. Reason: {clean_reason}",
                    notification_type="warning",
                    user_email=admin["email"],
                    entity_type="calling_assignment" if body.assignment_id else "customer",
                    entity_id=body.assignment_id or body.entity_id,
                    action_url="/reports",
                )
    except Exception as notif_err:
        logger.warning(f"[OVERRUN] Admin notification failed: {notif_err}")

    return {"message": "Overrun reason submitted", "elapsed_minutes": elapsed_mins}


@router.post("/log-adhoc-call")
def log_adhoc_call(
    body: AdhocCallRequest,
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Log a call outcome for any customer/distributor without needing a pre-existing assignment.
    - If a Pending assignment exists for this user+entity today → update it.
    - Otherwise → create a new assignment record with the final status.
    Also always writes to call_logs.
    """
    if body.call_outcome not in VALID_OUTCOMES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid outcome. Must be one of: {', '.join(VALID_OUTCOMES)}"
        )

    try:
        today_str = get_today_ist()
        status_map = {
            "connected": "Called",
            "not_reachable": "Not Reachable",
            "callback": "Called",
            "wrong_number": "Wrong Number",
            "take_order": "Called",
        }
        new_status = status_map.get(body.call_outcome, "Called")

        # Check for an existing Pending assignment for this user + entity today
        existing_res = db.table("calling_assignments") \
            .select("assignment_id") \
            .eq("user_email", user_email) \
            .eq("customer_id", body.entity_id) \
            .eq("assigned_date", today_str) \
            .eq("status", "Pending") \
            .execute()

        assignment_id = None
        if existing_res.data:
            # Update existing
            assignment_id = existing_res.data[0]["assignment_id"]
            upd = {"status": new_status, "notes": body.notes or ""}
            if body.callback_date:
                upd["callback_date"] = body.callback_date
            db.table("calling_assignments").eq("assignment_id", assignment_id).update(upd).execute()
        else:
            priority = "High" if body.entity_type == "distributor" else "Medium"

            # Create new called assignment
            new_row = {
                "user_email": user_email,
                "customer_id": body.entity_id,
                "entity_type": body.entity_type,
                "assigned_date": today_str,
                "status": new_status,
                "notes": body.notes or "",
                "priority": priority,
                "reason": "Adhoc Call",
            }
            if body.callback_date:
                new_row["callback_date"] = body.callback_date
            ins = db.table("calling_assignments").insert(new_row).execute()
            if ins.data:
                assignment_id = ins.data[0].get("assignment_id")

        # If follow-up callback requested on adhoc call, schedule future pending callback
        if body.callback_date:
            try:
                callback_time = body.callback_date[11:16] if len(body.callback_date) >= 16 else ""
                time_prefix = f"[Time: {callback_time}] " if callback_time else ""
                cb_row = {
                    "user_email": user_email,
                    "customer_id": body.entity_id,
                    "entity_type": body.entity_type,
                    "assigned_date": body.callback_date,
                    "status": "Pending",
                    "priority": priority if 'priority' in locals() else "Medium",
                    "reason": "Scheduled Callback",
                    "notes": f"{time_prefix}{body.notes or ''}".strip(),
                }
                cb_ins = db.table("calling_assignments").insert(cb_row).execute()
                new_aid = (cb_ins.data or [{}])[0].get("assignment_id")
                from routers.notifications import create_notification_helper, check_and_notify_due_callbacks
                create_notification_helper(
                    db,
                    title="📅 Callback Scheduled",
                    message=f"You scheduled a follow-up callback on {body.callback_date}.",
                    notification_type="info",
                    user_email=user_email,
                    entity_type="calling_assignment",
                    entity_id=new_aid,
                    action_url=f"/calling-list?tab=2&open={new_aid}" if new_aid else "/calling-list?tab=2",
                )
                check_and_notify_due_callbacks(db, user_email)
            except Exception as _cb_err:
                logger.warning(f"[ADHOC-CALL] Failed to schedule callback: {_cb_err}")

        # Always write a call_logs entry
        adhoc_time_taken = None
        raw_elapsed_seconds = None
        is_order_note_append = (body.notes or "").strip().endswith("[Order Placed]")
        entity_timer_key = f"{user_email}_entity_{body.entity_id}"
        if entity_timer_key in _CALL_TIMERS:
            start_dt = _CALL_TIMERS.pop(entity_timer_key)
            if not is_order_note_append:
                raw_elapsed_seconds = max(int((datetime.now(pytz.utc) - start_dt).total_seconds()), 0)
                adhoc_time_taken = min(raw_elapsed_seconds, 900)
        elif not is_order_note_append:
            # Serverless DB fallback: look up latest CALL_START in activity_logs for this user + entity
            try:
                cs_res = (
                    db.table("activity_logs")
                    .select("created_at")
                    .eq("user_email", user_email)
                    .eq("action_type", "CALL_START")
                    .eq("entity_id", body.entity_id)
                    .order("created_at", desc=True)
                    .limit(1)
                    .execute()
                )
                if cs_res.data and cs_res.data[0].get("created_at"):
                    raw_cs = str(cs_res.data[0]["created_at"]).replace("Z", "+00:00")
                    cs_dt = datetime.fromisoformat(raw_cs)
                    if cs_dt.tzinfo is None:
                        cs_dt = cs_dt.replace(tzinfo=pytz.utc)
                    elapsed = int((datetime.now(pytz.utc) - cs_dt).total_seconds())
                    if 0 <= elapsed <= 86400:
                        raw_elapsed_seconds = elapsed
                        adhoc_time_taken = min(elapsed, 900)
            except Exception as _cs_err:
                logger.warning(f"[ADHOC-CALL] CALL_START fallback lookup failed: {_cs_err}")

        log_row = {
            "assignment_id": assignment_id,
            "customer_id": body.entity_id,
            "user_email": user_email,
            "call_outcome": body.call_outcome,
            "notes": body.notes or "",
            "called_at": datetime.now(pytz.timezone("Asia/Kolkata")).isoformat(),
        }
        if adhoc_time_taken is not None:
            log_row["time_taken"] = adhoc_time_taken
        if body.call_outcome == "callback" and body.callback_date:
            log_row["callback_date"] = body.callback_date
        if body.survey_data:
            log_row["survey_data"] = body.survey_data

        inserted_log_id = None
        try:
            ins_log = db.table("call_logs").insert(log_row).execute()
            inserted_log_id = (ins_log.data or [{}])[0].get("log_id")
        except Exception as e:
            if "time_taken" in log_row:
                del log_row["time_taken"]
                ins_log = db.table("call_logs").insert(log_row).execute()
                inserted_log_id = (ins_log.data or [{}])[0].get("log_id")
            else:
                raise e

        # If survey_data provided and entity is customer, update cattle_profile
        if body.survey_data and body.entity_type == "customer":
            try:
                db.table("customers").eq("customer_id", body.entity_id).update({
                    "cattle_profile": body.survey_data
                }).execute()
            except Exception as e:
                logger.warning(f"Failed to update customer cattle_profile: {e}")

        # Log activity with resolved entity name
        try:
            logger_service = get_activity_logger(db)
            entity_name_str = "Unknown"
            etype = body.entity_type or ""
            eid = body.entity_id
            try:
                def _cust_name(i):
                    r = db.table("customers").select("name, village").eq("customer_id", i).execute()
                    if r.data:
                        nm = r.data[0].get("name") or ""
                        vl = r.data[0].get("village") or ""
                        return f"{nm} ({vl})" if vl else nm
                    return None

                def _dist_name(i):
                    r = db.table("distributors").select("mantri_name, village").eq("distributor_id", i).execute()
                    if r.data:
                        nm = r.data[0].get("mantri_name") or ""
                        vl = r.data[0].get("village") or ""
                        return f"{nm} ({vl})" if vl else nm
                    return None

                if etype == "customer":
                    found = _cust_name(eid) or _dist_name(eid)
                else:
                    found = _dist_name(eid) or _cust_name(eid)
                if found:
                    entity_name_str = found
            except Exception as _le:
                logger.warning(f"[ADHOC-CALL] Name lookup failed: {_le}")
            logger_service.log_activity(
                user_email=user_email,
                action_type="CALL",
                action_description=f"Logged call ({new_status}) for {entity_name_str}",
                entity_type=etype or "distributor",
                entity_id=eid,
                entity_name=entity_name_str,
            )
        except Exception as log_err:
            logger.warning(f"[ADHOC-CALL] Activity log failed (non-fatal): {log_err}")

        return {
            "message": f"Call logged: {new_status}",
            "status": new_status,
            "assignment_id": assignment_id,
            "call_log_id": inserted_log_id,
            "raw_elapsed_seconds": raw_elapsed_seconds,
            "exceeded_15_min": bool(raw_elapsed_seconds is not None and raw_elapsed_seconds > 900),
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error logging adhoc call: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/update-call-status")
def update_call_status(
    body: CallStatusUpdate,
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """Telecaller logs a call outcome + notes."""
    if body.call_outcome not in VALID_OUTCOMES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid outcome. Must be one of: {', '.join(VALID_OUTCOMES)}"
        )

    try:
        # 1. Verify assignment belongs to this user and is Pending
        res = db.table("calling_assignments") \
            .select("*") \
            .eq("assignment_id", body.assignment_id) \
            .eq("user_email", user_email) \
            .execute()

        if not res.data:
            raise HTTPException(status_code=404, detail="Assignment not found or not yours")

        assignment = res.data[0]

        # 2. Map outcome to status
        status_map = {
            "connected": "Called",
            "not_reachable": "Not Reachable",
            "callback": "Called",
            "wrong_number": "Wrong Number",
            "take_order": "Called",
        }
        new_status = status_map.get(body.call_outcome, "Called")

        # 3. Update assignment status + notes
        db.table("calling_assignments") \
            .eq("assignment_id", body.assignment_id) \
            .update({
                "status": new_status,
                "notes": body.notes or "",
            }).execute()

        # Calculate time_taken
        time_taken = None
        timer_key = f"{user_email}_{body.assignment_id}"
        
        # First check memory
        if timer_key in _CALL_TIMERS:
            start_dt = _CALL_TIMERS.pop(timer_key)
            time_taken = int((datetime.now(pytz.utc) - start_dt).total_seconds())
        # Fallback to DB
        elif assignment.get("call_started_at"):
            try:
                start_dt = datetime.fromisoformat(assignment["call_started_at"].replace("Z", "+00:00"))
                now_dt = datetime.now(pytz.utc)
                time_taken = int((now_dt - start_dt).total_seconds())
            except Exception as e:
                logger.warning(f"Failed to parse call_started_at: {e}")
        
        raw_elapsed_seconds = time_taken
        if time_taken is not None:
            time_taken = min(max(time_taken, 0), 900)

        # 4. Insert call log
        log_data = {
            "assignment_id": body.assignment_id,
            "user_email": user_email,
            "customer_id": assignment["customer_id"],
            "call_outcome": body.call_outcome,
            "notes": body.notes or "",
        }
        if body.survey_data:
            log_data["survey_data"] = body.survey_data

        # Try inserting with time_taken. If it fails due to missing column, we fallback to without it.
        # But we assume the DB migration was run.
        if time_taken is not None:
            log_data["time_taken"] = time_taken

        inserted_log_id = None
        try:
            ins_res = db.table("call_logs").insert(log_data).execute()
            inserted_log_id = (ins_res.data or [{}])[0].get("log_id")
        except Exception as e:
            # Fallback if time_taken column doesn't exist yet
            if "time_taken" in log_data:
                del log_data["time_taken"]
                log_data["notes"] = f"[Time Taken: {time_taken}s] " + log_data["notes"]
                ins_res = db.table("call_logs").insert(log_data).execute()
                inserted_log_id = (ins_res.data or [{}])[0].get("log_id")
            else:
                raise e

        # Update customer cattle_profile if survey_data is provided
        if body.survey_data and assignment.get("customer_id"):
            try:
                db.table("customers").eq("customer_id", assignment["customer_id"]).update({
                    "cattle_profile": body.survey_data
                }).execute()
            except Exception as e:
                logger.warning(f"Failed to update customer cattle_profile: {e}")

        # 5. If callback is selected with a date (from ANY outcome / response), schedule new assignment + send notifications
        if body.callback_date:
            # Check if a pending callback assignment already exists for this
            # customer + user + date to avoid creating duplicates
            existing_cb = db.table("calling_assignments") \
                .select("assignment_id") \
                .eq("user_email", user_email) \
                .eq("customer_id", assignment["customer_id"]) \
                .eq("assigned_date", body.callback_date) \
                .eq("status", "Pending") \
                .limit(1) \
                .execute()

            if existing_cb.data:
                # Reuse the existing pending assignment
                new_assignment_id = existing_cb.data[0]["assignment_id"]
                logger.info(f"[CALLBACK] Reusing existing pending assignment {new_assignment_id} for customer {assignment['customer_id']}")
            else:
                callback_time = body.callback_date[11:16] if len(body.callback_date) >= 16 else ""
                time_prefix = f"[Time: {callback_time}] " if callback_time else ""
                new_assign_res = db.table("calling_assignments").insert({
                    "user_email": user_email,  # Affinity: stay with same telecaller
                    "customer_id": assignment["customer_id"],
                    "priority": assignment.get("priority", "Medium"),
                    "reason": "Scheduled Callback",
                    "assigned_date": body.callback_date,
                    "status": "Pending",
                    "notes": f"{time_prefix}{body.notes or ''}".strip(),
                    "entity_type": assignment.get("entity_type", "distributor"),
                }).execute()
                new_assignment_id = (new_assign_res.data or [{}])[0].get("assignment_id")

            # Resolve the entity name for the notification message
            entity_name = "Unknown"
            entity_type = assignment.get("entity_type", "distributor")
            cid = assignment["customer_id"]
            try:
                if entity_type == "customer":
                    ent_res = db.table("customers").select("name").eq("customer_id", cid).execute()
                    entity_name = (ent_res.data or [{}])[0].get("name", "Unknown")
                else:
                    ent_res = db.table("distributors").select("mantri_name").eq("distributor_id", cid).execute()
                    entity_name = (ent_res.data or [{}])[0].get("mantri_name", "Unknown")
            except Exception:
                pass

            # Get caller's display name
            caller_name = user_email.split("@")[0]
            try:
                user_res = db.table("app_users").select("name").eq("email", user_email).execute()
                caller_name = (user_res.data or [{}])[0].get("name") or caller_name
            except Exception:
                pass

            action_url = f"/calling-list?open={new_assignment_id}" if new_assignment_id else "/calling-list"

            # ── Immediate notification: to the user who scheduled ──
            from routers.notifications import create_notification_helper
            create_notification_helper(
                db,
                title="📅 Callback Scheduled",
                message=f"You have scheduled a callback for {entity_name} on {body.callback_date}.",
                notification_type="info",
                user_email=user_email,
                entity_type="calling_assignment",
                entity_id=new_assignment_id,
                action_url=action_url,
            )

            # ── Immediate notification: to all admins/developers ──
            try:
                admins_res = db.table("app_users").select("email").in_("role", ["admin", "developer"]).execute()
                for admin in (admins_res.data or []):
                    if admin["email"] != user_email:
                        create_notification_helper(
                            db,
                            title="📅 Callback Scheduled by Agent",
                            message=f"{caller_name} has scheduled a callback for {entity_name} on {body.callback_date}.",
                            notification_type="info",
                            user_email=admin["email"],
                            entity_type="calling_assignment",
                            entity_id=new_assignment_id,
                            action_url="/call-distribution",
                        )
            except Exception as notif_err:
                logger.warning(f"[CALLBACK] Admin notification failed: {notif_err}")

            # If scheduled for today or overdue, trigger due notifications immediately
            try:
                from routers.notifications import check_and_notify_due_callbacks
                check_and_notify_due_callbacks(db, user_email)
            except Exception as _cb_err:
                logger.warning(f"[CALLBACK] check_and_notify_due_callbacks failed: {_cb_err}")

        # 5b. Score adjustments based on call outcome
        # NOTE: customer_id here actually stores distributor_id (schema reuse).
        # All score adjustments must target the `distributors` table.
        distributor_id = assignment["customer_id"]
        try:
            if body.call_outcome == "connected" and body.notes and "order" in (body.notes or "").lower():
                # Connected + order mentioned → decrease score by 15 (min 0)
                dist_res = db.table("distributors").select("priority_score").eq("distributor_id", distributor_id).execute()
                if dist_res.data:
                    current_score = dist_res.data[0].get("priority_score", 0) or 0
                    new_score = max(0, current_score - 15)
                    from scoring_engine import priority_label as calc_label
                    db.table("distributors").eq("distributor_id", distributor_id).update({
                        "priority_score": new_score,
                        "priority_label": calc_label(new_score),
                    }).execute()
                    logger.info(f"[SCORE] distributor {distributor_id}: connected+order → score {current_score} → {new_score}")

            elif body.call_outcome == "not_reachable":
                # Not reachable → decrease score by 3 (min 0)
                dist_res = db.table("distributors").select("priority_score").eq("distributor_id", distributor_id).execute()
                if dist_res.data:
                    current_score = dist_res.data[0].get("priority_score", 0) or 0
                    new_score = max(0, current_score - 3)
                    from scoring_engine import priority_label as calc_label
                    update_data = {
                        "priority_score": new_score,
                        "priority_label": calc_label(new_score),
                    }
                    # Check if 3+ not_reachable this week → force LOW
                    from datetime import timedelta
                    week_ago = (date.today() - timedelta(days=7)).isoformat()
                    nr_res = db.table("call_logs") \
                        .select("log_id") \
                        .eq("customer_id", distributor_id) \
                        .eq("call_outcome", "not_reachable") \
                        .gte("created_at", week_ago) \
                        .execute()
                    nr_count = len(nr_res.data or [])
                    if nr_count >= 3:
                        update_data["priority_label"] = "LOW"
                        logger.info(f"[SCORE] distributor {distributor_id} has {nr_count} not_reachable this week → forced LOW")

                    db.table("distributors").eq("distributor_id", distributor_id).update(update_data).execute()
                    logger.info(f"[SCORE] distributor {distributor_id}: not_reachable → score {current_score} → {new_score}")

            elif body.call_outcome == "callback":
                # Callback → freeze score so nightly scoring job skips this distributor
                db.table("distributors").eq("distributor_id", distributor_id).update({
                    "score_frozen": True,
                }).execute()
                logger.info(f"[SCORE] distributor {distributor_id}: callback → score_frozen=True")

            # 'connected' without order → no score change (intentional)

        except Exception as e:
            logger.error(f"Score adjustment failed for distributor {distributor_id}: {e}")

        # 6. Log the activity for the floating toast
        try:
            logger_service = get_activity_logger(db)
            customer_name_str = "Unknown"
            entity_type_for_log = assignment.get("entity_type") or ""
            entity_id = assignment["customer_id"]

            def _try_customer(eid):
                """Lookup name from customers table."""
                r = db.table("customers").select("name, village").eq("customer_id", eid).execute()
                if r.data:
                    nm = r.data[0].get("name") or ""
                    vl = r.data[0].get("village") or ""
                    return f"{nm} ({vl})" if vl else nm
                return None

            def _try_distributor(eid):
                """Lookup name from distributors table."""
                r = db.table("distributors").select("mantri_name, village").eq("distributor_id", eid).execute()
                if r.data:
                    nm = r.data[0].get("mantri_name") or ""
                    vl = r.data[0].get("village") or ""
                    return f"{nm} ({vl})" if vl else nm
                return None

            try:
                if entity_type_for_log == "customer":
                    # Explicitly customer — look in customers table first
                    found = _try_customer(entity_id)
                    if not found:
                        found = _try_distributor(entity_id)  # safety fallback
                    if found:
                        customer_name_str = found
                        entity_type_for_log = "customer"
                elif entity_type_for_log == "distributor":
                    # Explicitly distributor — look in distributors table first
                    found = _try_distributor(entity_id)
                    if not found:
                        found = _try_customer(entity_id)  # safety fallback
                    if found:
                        customer_name_str = found
                        entity_type_for_log = "distributor"
                else:
                    # entity_type is NULL / missing (legacy records)
                    # Use user's role as hint: telecallers call customers, sales_managers call distributors
                    caller_role = get_user_role_cached(user_email, db) or ""
                    if caller_role in ("telecaller", "staff", "telecaller1", "telecaller2"):
                        found = _try_customer(entity_id) or _try_distributor(entity_id)
                        entity_type_for_log = "customer"
                    else:
                        found = _try_distributor(entity_id) or _try_customer(entity_id)
                        entity_type_for_log = "distributor"
                    if found:
                        customer_name_str = found
            except Exception as lookup_err:
                logger.warning(f"[ACTIVITY] Entity name lookup failed: {lookup_err}")

            logger_service.log_activity(
                user_email=user_email,
                action_type="CALL",
                action_description=f"Logged call ({new_status}) for {customer_name_str}",
                entity_type=entity_type_for_log or "distributor",
                entity_id=entity_id,
                entity_name=customer_name_str,
            )
        except Exception as e:
            logger.error(f"Failed to log activity: {e}")

        return {
            "message": "Call status updated",
            "status": new_status,
            "call_log_id": inserted_log_id,
            "raw_elapsed_seconds": raw_elapsed_seconds,
            "exceeded_15_min": bool(raw_elapsed_seconds is not None and raw_elapsed_seconds > 900),
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error updating call status: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to update call status: {e}")


@router.get("/telecallers")
def get_telecallers(
    db: SupabaseClient = Depends(get_db),
):
    """List all active telecaller users."""
    try:
        telecallers = _get_telecaller_emails(db)
        sales_managers = _get_present_sales_managers(db)
        
        combined = []
        seen = set()
        for u in telecallers + sales_managers:
            if u["email"] not in seen:
                combined.append(u)
                seen.add(u["email"])
                
        return {"telecallers": combined}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/admin/telecaller-profile")
def get_telecaller_profile(
    email: str = Query(..., description="Telecaller email"),
    db: SupabaseClient = Depends(get_db),
):
    """Admin: get all-time stats for a specific telecaller including their converted sales and telecaller orders."""
    try:
        email = email.strip()
        # 1. All-time call assignments for this telecaller (paginated to avoid 1000 cap)
        all_assignments_res = db.table("calling_assignments") \
            .select("assignment_id, customer_id, status, assigned_date, entity_type") \
            .eq("user_email", email) \
            .execute_all()
        all_assignments = all_assignments_res.data or []

        total_assigned = len(all_assignments)
        pending_count = sum(1 for a in all_assignments if a.get("status") == "Pending")
        total_called = total_assigned - pending_count

        # All entity IDs ever assigned to this telecaller
        assigned_entity_ids = set(a["customer_id"] for a in all_assignments if a.get("customer_id"))

        # 2. Fetch telecaller orders submitted by this user
        try:
            to_res = db.table("telecaller_orders").select("*").eq("telecaller_email", email).execute_all()
            all_tc_orders = to_res.data or []
        except Exception as te:
            logger.warning(f"Failed to fetch telecaller_orders: {te}")
            all_tc_orders = []

        order_sale_ids = set(o["sale_id"] for o in all_tc_orders if o.get("sale_id"))

        # 3. Find all sales made for assigned entity IDs or linked to this telecaller's orders
        sales_res = db.table("sales") \
            .select("sale_id, customer_id, distributor_id, sale_date, total_amount, invoice_no, buyer_type") \
            .order("sale_date", desc=True) \
            .execute_all()
        all_sales = sales_res.data or []

        sales_by_id = {}
        for s in all_sales:
            sid = s.get("sale_id")
            if not sid:
                continue
            if (sid in order_sale_ids) or (s.get("customer_id") in assigned_entity_ids) or (s.get("distributor_id") in assigned_entity_ids):
                sales_by_id[sid] = s

        converted_mantris = []
        seen_sale_ids = set()

        # Process approved orders from telecaller_orders
        import json
        for o in all_tc_orders:
            if o.get("status") == "approved":
                sid = o.get("sale_id")
                sale = sales_by_id.get(sid) if sid else None

                amt = 0
                if sale and sale.get("total_amount") is not None:
                    amt = float(sale["total_amount"] or 0)
                else:
                    try:
                        prods = json.loads(o.get("products_json") or "[]")
                        amt = sum(float(p.get("amount") or 0) for p in prods)
                    except Exception:
                        amt = 0

                inv = sale.get("invoice_no") if sale else None
                dt = (sale.get("sale_date") if sale else None) or (o.get("created_at")[:10] if o.get("created_at") else None)

                converted_mantris.append({
                    "sale_id": sid or f"order_{o.get('order_id')}",
                    "order_id": o.get("order_id"),
                    "invoice_no": inv,
                    "sale_date": dt,
                    "total_amount": amt,
                    "distributor_id": o.get("customer_id"),
                    "mantri_name": o.get("customer_name") or "Unknown",
                    "village": o.get("customer_village") or "",
                    "taluka": "",
                    "district": "",
                    "mantri_mobile": o.get("customer_mobile") or "",
                    "status": "approved"
                })
                if sid:
                    seen_sale_ids.add(sid)

        # Remaining sales for assigned entities not already included
        unseen_sales = [s for sid, s in sales_by_id.items() if sid not in seen_sale_ids]
        if unseen_sales:
            dist_lookup_ids = list(set(s["distributor_id"] for s in unseen_sales if s.get("distributor_id")))
            cust_lookup_ids = list(set(s["customer_id"] for s in unseen_sales if s.get("customer_id")))
            entities_map = {}

            chunk_size = 100
            if dist_lookup_ids:
                for i in range(0, len(dist_lookup_ids), chunk_size):
                    chunk = dist_lookup_ids[i:i+chunk_size]
                    d_res = db.table("distributors") \
                        .select("distributor_id, mantri_name, village, taluka, district, mantri_mobile") \
                        .in_("distributor_id", chunk) \
                        .execute()
                    for d in (d_res.data or []):
                        entities_map[("distributor", d["distributor_id"])] = d

            if cust_lookup_ids:
                for i in range(0, len(cust_lookup_ids), chunk_size):
                    chunk = cust_lookup_ids[i:i+chunk_size]
                    c_res = db.table("customers") \
                        .select("customer_id, name, village, taluka, district, mobile") \
                        .in_("customer_id", chunk) \
                        .execute()
                    for c in (c_res.data or []):
                        entities_map[("customer", c["customer_id"])] = c

            for s in unseen_sales:
                e_info = {}
                e_id = None
                if s.get("distributor_id"):
                    e_id = s["distributor_id"]
                    e_info = entities_map.get(("distributor", e_id), {})
                elif s.get("customer_id"):
                    e_id = s["customer_id"]
                    e_info = entities_map.get(("customer", e_id), {})

                converted_mantris.append({
                    "sale_id": s.get("sale_id"),
                    "invoice_no": s.get("invoice_no"),
                    "sale_date": s.get("sale_date"),
                    "total_amount": float(s.get("total_amount") or 0),
                    "distributor_id": e_id,
                    "mantri_name": e_info.get("mantri_name") or e_info.get("name") or "Unknown",
                    "village": e_info.get("village") or "",
                    "taluka": e_info.get("taluka") or "",
                    "district": e_info.get("district") or "",
                    "mantri_mobile": e_info.get("mantri_mobile") or e_info.get("mobile") or "",
                    "status": "approved"
                })

        # Sort converted rows newest first
        converted_mantris.sort(key=lambda x: str(x.get("sale_date") or ""), reverse=True)

        total_conversions = len(converted_mantris)
        total_revenue = sum(m.get("total_amount", 0) or 0 for m in converted_mantris)
        conversion_rate = round((total_conversions / total_called * 100) if total_called > 0 else 0, 1)
        completion_rate = round((total_called / total_assigned * 100) if total_assigned > 0 else 0, 1)

        # Call durations
        call_durations = []
        log_data = []
        try:
            logs_res = db.table("call_logs") \
                .select("log_id, customer_id, time_taken, notes") \
                .eq("user_email", email) \
                .order("log_id", desc=True) \
                .limit(50) \
                .execute()
            log_data = logs_res.data or []
        except Exception:
            try:
                logs_res = db.table("call_logs") \
                    .select("log_id, customer_id, notes") \
                    .eq("user_email", email) \
                    .order("log_id", desc=True) \
                    .limit(50) \
                    .execute()
                log_data = logs_res.data or []
            except Exception as inner_e:
                logger.warning(f"Fallback call_logs fetch failed: {inner_e}")

        if log_data:
            log_entity_ids = list(set(log["customer_id"] for log in log_data if log.get("customer_id")))
            name_map = {}
            if log_entity_ids:
                for i in range(0, len(log_entity_ids), 50):
                    dchunk = log_entity_ids[i:i+50]
                    dist_res = db.table("distributors") \
                        .select("distributor_id, mantri_name") \
                        .in_("distributor_id", dchunk) \
                        .execute()
                    for d in (dist_res.data or []):
                        name_map[d["distributor_id"]] = d.get("mantri_name", "Unknown")

                    cust_res = db.table("customers") \
                        .select("customer_id, name") \
                        .in_("customer_id", dchunk) \
                        .execute()
                    for c in (cust_res.data or []):
                        name_map[c["customer_id"]] = c.get("name", "Unknown")

            import re
            for log in log_data:
                tt = log.get("time_taken")
                if tt is None and log.get("notes"):
                    match = re.search(r"\[Time Taken: (\d+)s\]", log.get("notes", ""))
                    if match:
                        tt = int(match.group(1))
                if tt is not None:
                    tt = min(max(int(round(float(tt))), 0), 900)

                ent_name = name_map.get(log.get("customer_id"), "Unknown")
                call_durations.append({
                    "name": ent_name,
                    "time_taken": tt,
                })

        return {
            "email": email,
            "name": email.split("@")[0],
            "stats": {
                "total_assigned": total_assigned,
                "total_called": total_called,
                "pending": pending_count,
                "completion_rate": completion_rate,
                "total_conversions": total_conversions,
                "total_revenue": total_revenue,
                "conversion_rate": conversion_rate,
            },
            "converted_mantris": converted_mantris,
            "call_durations": call_durations,
        }

    except Exception as e:
        logger.error(f"Error fetching telecaller profile: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/admin/assignments")
def get_admin_assignments(
    target_date: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=500),
    db: SupabaseClient = Depends(get_db),
):
    """Admin: view all assignments for a date, grouped summary."""
    try:
        d = target_date or get_today_ist()
        offset = (page - 1) * limit

        res = db.table("calling_assignments") \
            .select("*") \
            .eq("assigned_date", d) \
            .order("assignment_id") \
            .limit(limit) \
            .offset(offset) \
            .execute()

        assignments = res.data or []

        # Enrich details based on entity_type (distributor vs customer)
        dist_ids = [a["customer_id"] for a in assignments if a.get("entity_type") == "distributor" and a.get("customer_id")]
        cust_ids = [a["customer_id"] for a in assignments if a.get("entity_type") == "customer" and a.get("customer_id")]
        
        # Fallback: if entity_type is missing, guess based on whether we can find it in distributors first?
        # Actually, let's just add any missing entity_type to both sets to be safe
        missing_type_ids = [a["customer_id"] for a in assignments if not a.get("entity_type") and a.get("customer_id")]
        dist_ids.extend(missing_type_ids)
        cust_ids.extend(missing_type_ids)

        dist_ids = list(set(dist_ids))
        cust_ids = list(set(cust_ids))

        distributors_map = {}
        if dist_ids:
            for i in range(0, len(dist_ids), 100):
                chunk = dist_ids[i:i+100]
                dist_res = db.table("distributors").select("distributor_id, mantri_name, mantri_mobile, village").in_("distributor_id", chunk).execute()
                for dist_row in (dist_res.data or []):
                    distributors_map[dist_row["distributor_id"]] = dist_row

        customers_map = {}
        if cust_ids:
            for i in range(0, len(cust_ids), 100):
                chunk = cust_ids[i:i+100]
                cust_res = db.table("customers").select("customer_id, name, mobile, village").in_("customer_id", chunk).execute()
                for cust_row in (cust_res.data or []):
                    customers_map[cust_row["customer_id"]] = cust_row

        enhanced = []
        for a in assignments:
            e_type = a.get("entity_type")
            cid = a.get("customer_id")
            
            # If explicit customer or it wasn't found in distributors
            if e_type == "customer" or (e_type != "distributor" and cid in customers_map and cid not in distributors_map):
                info = customers_map.get(cid, {})
                enhanced.append({
                    **a,
                    "name": info.get("name") or "Unknown",
                    "mobile": info.get("mobile") or "",
                    "village": info.get("village") or "",
                })
            else:
                # Default to distributor
                info = distributors_map.get(cid, {})
                enhanced.append({
                    **a,
                    "name": info.get("mantri_name") or "Unknown",
                    "mobile": info.get("mantri_mobile") or "",
                    "village": info.get("village") or "",
                })

        # Count total for date
        count_res = db.table("calling_assignments") \
            .select("assignment_id", count="exact") \
            .eq("assigned_date", d) \
            .execute()
        total = count_res.count if hasattr(count_res, "count") and count_res.count is not None else len(count_res.data or [])

        # Fetch user info
        users_res = db.table("app_users").select("email, name, role").execute()
        users_map = {u["email"]: u for u in (users_res.data or [])}

        # Per-telecaller summary — must match what each user sees in their
        # Calling List.  The Calling List endpoint (/my-assignments) counts
        # ALL assignments (no date filter), filtered by entity_type based on
        # the user's role.  We replicate that logic here so the admin
        # dashboard numbers are identical.
        #
        # Step 1: get the set of emails to show in the summary.
        # Include all active telecallers/sales_managers, anyone with assignments today, 
        # and anyone with leftover pending assignments.
        today_emails = set()
        
        # 1. Add all active telecallers and sales managers
        for email, u_info in users_map.items():
            r = u_info.get("role", "").lower().replace(" ", "_")
            if r in ("sales_manager", "telecaller", "staff", "telecaller1", "telecaller2") or "telecaller" in r:
                today_emails.add(email)

        # 2. Add anyone with assignments today (in case role changed but data exists)
        te_offset = 0
        while True:
            te_res = db.table("calling_assignments") \
                .select("user_email") \
                .eq("assigned_date", d) \
                .range(te_offset, te_offset + 999) \
                .execute()
            if not te_res.data:
                break
            for r in te_res.data:
                if r.get("user_email"):
                    today_emails.add(r["user_email"])
            if len(te_res.data) < 1000:
                break
            te_offset += 1000
            
        # 3. Add anyone with pending assignments from previous days
        pe_offset = 0
        while True:
            pe_res = db.table("calling_assignments") \
                .select("user_email") \
                .eq("status", "Pending") \
                .range(pe_offset, pe_offset + 999) \
                .execute()
            if not pe_res.data:
                break
            for r in pe_res.data:
                if r.get("user_email"):
                    today_emails.add(r["user_email"])
            if len(pe_res.data) < 1000:
                break
            pe_offset += 1000

        # Step 2: for each email that has assignments today, fetch ALL their
        #         assignments (across all dates) — same as the calling list.
        telecaller_summary = {}
        all_pending_cust_ids = set()
        all_pending_dist_ids = set()
        user_pending_ids = {}

        for email in today_emails:
            u_info = users_map.get(email, {})
            u_role = u_info.get("role", "unknown").lower()

            # Build query matching the calling list summary logic
            q = db.table("calling_assignments").select("status, customer_id")
            q = q.eq("user_email", email)

            # Filter by entity_type based on role (mirrors /my-assignments)
            if u_role == "sales_manager":
                q = q.eq("entity_type", "distributor")
            elif u_role not in ("admin", "developer"):
                q = q.eq("entity_type", "customer")

            q_res = q.execute_all()
            rows = q_res.data or []

            total = len(rows)
            pending_rows = [x for x in rows if x["status"] == "Pending"]
            pending = len(pending_rows)
            called = total - pending

            telecaller_summary[email] = {
                "total": total,
                "pending": pending,
                "called": called,
                "conversions": 0,
                "name": u_info.get("name", email.split("@")[0]),
                "role": u_info.get("role", "unknown"),
                "villages": [], # Will populate below
            }
            
            # Collect pending IDs for village lookup
            user_pending_ids[email] = []
            for r in pending_rows:
                cid = r.get("customer_id")
                if not cid: continue
                # Determine entity type for this row
                e_type = "distributor" if u_role == "sales_manager" else "customer"
                user_pending_ids[email].append((e_type, cid))
                if e_type == "distributor":
                    all_pending_dist_ids.add(cid)
                else:
                    all_pending_cust_ids.add(cid)

        # Batch fetch villages
        village_map = {}
        
        if all_pending_dist_ids:
            dist_ids_list = list(all_pending_dist_ids)
            for i in range(0, len(dist_ids_list), 100):
                chunk = dist_ids_list[i:i+100]
                res = db.table("distributors").select("distributor_id, village").in_("distributor_id", chunk).execute()
                for d in (res.data or []):
                    village_map[("distributor", d["distributor_id"])] = d.get("village") or "Unknown"
                    
        if all_pending_cust_ids:
            cust_ids_list = list(all_pending_cust_ids)
            for i in range(0, len(cust_ids_list), 100):
                chunk = cust_ids_list[i:i+100]
                res = db.table("customers").select("customer_id, village").in_("customer_id", chunk).execute()
                for c in (res.data or []):
                    village_map[("customer", c["customer_id"])] = c.get("village") or "Unknown"

        # Populate villages breakdown in summary
        for email, pending_items in user_pending_ids.items():
            v_counts = {}
            for e_type, cid in pending_items:
                v = village_map.get((e_type, cid), "Unknown")
                # Normalize blank/null villages
                if not v or not str(v).strip():
                    v = "Unknown"
                v_counts[v] = v_counts.get(v, 0) + 1
            
            # Convert to list of dicts and sort by count descending
            v_list = [{"name": k, "count": v} for k, v in v_counts.items()]
            v_list.sort(key=lambda x: x["count"], reverse=True)
            telecaller_summary[email]["villages"] = v_list

        # Conversions: count sales created today for distributors assigned to each telecaller
        try:
            # 1. Get ALL sales for today (avoid not_.is_ which may fail in some supabase-py versions)
            sales_res = db.table("sales") \
                .select("sale_id, distributor_id, sale_date, buyer_type") \
                .eq("sale_date", d) \
                .execute()
            
            all_today_sales = sales_res.data or []
            logger.info(f"[CONVERSIONS] All sales for {d}: {len(all_today_sales)} total")
            
            # Filter to only distributor/mantri sales (distributor_id is not None/null)
            today_sale_dist_ids = set()
            for s in all_today_sales:
                dist_id = s.get("distributor_id")
                if dist_id is not None and dist_id != 0:
                    today_sale_dist_ids.add(dist_id)
                    logger.info(f"[CONVERSIONS] Sale {s.get('sale_id')}: distributor_id={dist_id}, buyer_type={s.get('buyer_type')}")

            logger.info(f"[CONVERSIONS] Distributor sales today: {len(today_sale_dist_ids)}, IDs: {today_sale_dist_ids}")

            if today_sale_dist_ids:
                # 2. Get all assignments for today to map telecaller → distributor_ids
                assign_res = db.table("calling_assignments") \
                    .select("user_email, customer_id") \
                    .eq("assigned_date", d) \
                    .execute_all()

                # Build telecaller → set of their assigned distributor IDs
                telecaller_dists: dict = {}
                for a in (assign_res.data or []):
                    em = a.get("user_email")
                    cid = a.get("customer_id")
                    if em and cid:
                        telecaller_dists.setdefault(em, set()).add(cid)

                logger.info(f"[CONVERSIONS] Telecaller assignments: { {k: list(v)[:5] for k, v in telecaller_dists.items()} }")

                # 3. Count how many of each telecaller's assigned distributors have sales today
                for em, dist_ids in telecaller_dists.items():
                    conversions = len(today_sale_dist_ids & dist_ids)
                    if em in telecaller_summary and conversions > 0:
                        telecaller_summary[em]["conversions"] = conversions
                        logger.info(f"[CONVERSIONS] {em}: {conversions} conversions (matched: {today_sale_dist_ids & dist_ids})")
            else:
                logger.info(f"[CONVERSIONS] No distributor sales found for {d}")

        except Exception as ce:
            logger.warning(f"Failed to fetch conversions for telecaller summary: {ce}", exc_info=True)

        return {
            "assignments": enhanced,
            "telecaller_summary": telecaller_summary,
            "pagination": {
                "page": page,
                "limit": limit,
                "total": total,
                "total_pages": math.ceil(total / limit) if total > 0 else 1,
            },
            "date": d,
            "already_distributed": total > 0,
        }

    except Exception as e:
        logger.error(f"Error getting admin assignments: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/admin/export-assignments-excel")
def export_admin_assignments_excel(
    target_date: Optional[str] = Query(None),
    db: SupabaseClient = Depends(get_db),
):
    """Admin: Export all assignments for a date to Excel."""
    try:
        import pandas as pd
        import io
        from fastapi.responses import StreamingResponse

        d = target_date or get_today_ist()

        res = db.table("calling_assignments") \
            .select("*") \
            .eq("assigned_date", d) \
            .order("assignment_id") \
            .execute_all()

        assignments = res.data or []

        dist_ids = list(set([a["customer_id"] for a in assignments if a.get("entity_type") != "customer" and a.get("customer_id")]))
        cust_ids = list(set([a["customer_id"] for a in assignments if a.get("entity_type") != "distributor" and a.get("customer_id")]))

        distributors_map = {}
        if dist_ids:
            dist_res = db.table("distributors").select("distributor_id, mantri_name, mantri_mobile, village, taluka, district").in_("distributor_id", dist_ids).execute()
            for dist_row in (dist_res.data or []):
                distributors_map[dist_row["distributor_id"]] = dist_row

        customers_map = {}
        if cust_ids:
            cust_res = db.table("customers").select("customer_id, name, mobile, village, taluka, district").in_("customer_id", cust_ids).execute()
            for cust_row in (cust_res.data or []):
                customers_map[cust_row["customer_id"]] = cust_row

        export_data = []
        for a in assignments:
            e_type = a.get("entity_type")
            cid = a.get("customer_id")
            
            if e_type == "customer" or (e_type != "distributor" and cid in customers_map and cid not in distributors_map):
                info = customers_map.get(cid, {})
                name = info.get("name") or "Unknown"
                mobile = info.get("mobile") or ""
                village = info.get("village") or ""
                taluka = info.get("taluka") or ""
                district = info.get("district") or ""
            else:
                info = distributors_map.get(cid, {})
                name = info.get("mantri_name") or "Unknown"
                mobile = info.get("mantri_mobile") or ""
                village = info.get("village") or ""
                taluka = info.get("taluka") or ""
                district = info.get("district") or ""
                
            export_data.append({
                "Assignment ID": a.get("assignment_id"),
                "User Email": a.get("user_email"),
                "Entity Type": a.get("entity_type", "distributor").capitalize(),
                "Customer Name": name,
                "Mobile": mobile,
                "Village": village,
                "Taluka": taluka,
                "District": district,
                "Status": a.get("status"),
                "Priority": a.get("priority"),
                "Reason": a.get("reason"),
                "Assigned Date": a.get("assigned_date"),
                "Notes": a.get("notes"),
            })

        df = pd.DataFrame(export_data)
        excel_buffer = io.BytesIO()
        
        with pd.ExcelWriter(excel_buffer, engine='openpyxl') as writer:
            df.to_excel(writer, index=False, sheet_name='Assignments')
        
        excel_buffer.seek(0)
        
        filename = f"assignments_{d}.xlsx"
        return StreamingResponse(
            excel_buffer,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={filename}"}
        )

    except Exception as e:
        logger.error(f"Error exporting admin assignments: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/admin/distribute-mantris")
def admin_distribute(
    force: bool = Query(False, description="Set true to re-distribute even if already done today"),
    admin_email: str = Header(None, alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """Admin: Trigger idempotent, load-aware call distribution. Use ?force=true to override idempotency."""
    try:
        result = distribute_calls(db, admin_email or "admin", force=force)
        return result
    except HTTPException:
        raise
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Distribution failed: {e}")

class CheckVillageStatusPayload(BaseModel):
    state: Optional[str] = ""
    district: Optional[str] = ""
    taluka: Optional[str] = ""
    village: Optional[str] = ""

@router.post("/admin/check-village-status")
def check_village_status(
    payload: CheckVillageStatusPayload,
    user_role: str = Header(None, alias="x-user-role"),
    db: SupabaseClient = Depends(get_db),
):
    """Admin/Sales Manager: Check whether a village has existing assignments and get breakdown."""
    role = (user_role or "").lower()
    if role not in ["admin", "sales_manager"]:
        raise HTTPException(status_code=403, detail="Only Admins or Sales Managers can check assignment status")

    try:
        query = db.table("customers").select("customer_id")
        if payload.state and payload.state.strip():
            query = query.ilike("state", payload.state.strip())
        if payload.district and payload.district.strip():
            query = query.ilike("district", payload.district.strip())
        if payload.taluka and payload.taluka.strip():
            query = query.ilike("taluka", payload.taluka.strip())
        if payload.village and payload.village.strip():
            query = query.ilike("village", payload.village.strip())

        cust_res = query.limit(1000).execute()
        cust_ids = [c["customer_id"] for c in (cust_res.data or [])]

        if not cust_ids:
            return {
                "total_contacts": 0,
                "is_assigned": False,
                "pending_count": 0,
                "called_count": 0,
                "assigned_telecallers": [],
                "assigned_emails": [],
            }

        assignments = []
        for i in range(0, len(cust_ids), 100):
            chunk = cust_ids[i:i+100]
            res = db.table("calling_assignments") \
                .select("customer_id, user_email, status") \
                .eq("entity_type", "customer") \
                .in_("customer_id", chunk) \
                .execute()
            if res.data:
                assignments.extend(res.data)

        if not assignments:
            return {
                "total_contacts": len(cust_ids),
                "is_assigned": False,
                "pending_count": 0,
                "called_count": 0,
                "assigned_telecallers": [],
                "assigned_emails": [],
            }

        pending_cust_ids = set()
        called_cust_ids = set()
        telecaller_emails = set()

        for a in assignments:
            cid = a.get("customer_id")
            st = a.get("status")
            email = a.get("user_email")
            if email:
                telecaller_emails.add(email)
            if st == "Pending":
                pending_cust_ids.add(cid)
            else:
                called_cust_ids.add(cid)

        # Map emails to names
        user_names = []
        if telecaller_emails:
            users_res = db.table("app_users").select("email, name").in_("email", list(telecaller_emails)).execute()
            user_names = [u.get("name") or u["email"].split("@")[0] for u in (users_res.data or [])]
            if not user_names:
                user_names = [e.split("@")[0] for e in telecaller_emails]

        return {
            "total_contacts": len(cust_ids),
            "is_assigned": len(assignments) > 0,
            "pending_count": len(pending_cust_ids),
            "called_count": len(called_cust_ids),
            "assigned_telecallers": user_names,
            "assigned_emails": list(telecaller_emails),
        }
    except Exception as e:
        logger.error(f"[CHECK-VILLAGE-STATUS] Error: {e}", exc_info=True)
        return {
            "total_contacts": 0,
            "is_assigned": False,
            "pending_count": 0,
            "called_count": 0,
            "assigned_telecallers": [],
            "assigned_emails": [],
        }

class SabhsadDistributePayload(BaseModel):
    telecaller_emails: list[str]
    state: str
    district: str
    taluka: str
    village: str
    reassign_existing: bool = False

@router.post("/admin/distribute-sabhsads")
def distribute_sabhsads(
    payload: SabhsadDistributePayload,
    user_role: str = Header(None, alias="x-user-role"),
    db: SupabaseClient = Depends(get_db),
):
    """Admin/Sales Manager: Distribute Sabhsads from a specific village to selected telecallers."""
    role = (user_role or "").lower()
    if role not in ["admin", "sales_manager"]:
        raise HTTPException(status_code=403, detail="Only Admins or Sales Managers can distribute Sabhsads")

    if not payload.telecaller_emails:
        raise HTTPException(status_code=400, detail="Must provide at least one telecaller email")

    try:
        # Fetch unassigned customers in this location (paginated)
        all_cust_ids = []
        batch = 1000
        offset = 0
        while True:
            query = db.table("customers").select("customer_id")
            if payload.state and payload.state.strip():
                query = query.ilike("state", payload.state.strip())
            if payload.district and payload.district.strip():
                query = query.ilike("district", payload.district.strip())
            if payload.taluka and payload.taluka.strip():
                query = query.ilike("taluka", payload.taluka.strip())
            if payload.village and payload.village.strip():
                query = query.ilike("village", payload.village.strip())
            query = query.range(offset, offset + batch - 1)
            cust_res = query.execute()
            if not cust_res.data:
                break
            all_cust_ids.extend([c["customer_id"] for c in cust_res.data])
            if len(cust_res.data) < batch:
                break
            offset += batch

        if not all_cust_ids:
            return {"message": "No sabhsads found in this location", "assigned": 0}

        if payload.reassign_existing:
            # Reassign ALL contacts in this village, including previously called ones
            # Delete any existing 'Pending' assignments for these customers to avoid duplicate pending calls
            for i in range(0, len(all_cust_ids), 100):
                chunk = all_cust_ids[i:i+100]
                db.table("calling_assignments") \
                    .eq("status", "Pending") \
                    .in_("customer_id", chunk) \
                    .delete() \
                    .execute()
            ids_to_assign = all_cust_ids
        else:
            # Only fresh (remained calling / uncalled) calls!
            # Find which of these contacts have ALREADY BEEN CALLED (status != 'Pending')
            already_called_ids = set()
            for i in range(0, len(all_cust_ids), 100):
                chunk = all_cust_ids[i:i+100]
                called_res = db.table("calling_assignments") \
                    .select("customer_id") \
                    .eq("entity_type", "customer") \
                    .neq("status", "Pending") \
                    .in_("customer_id", chunk) \
                    .execute()
                for a in (called_res.data or []):
                    already_called_ids.add(a["customer_id"])

            fresh_ids = [cid for cid in all_cust_ids if cid not in already_called_ids]

            if not fresh_ids:
                return {
                    "message": f"All {len(all_cust_ids)} sabhsads in this location have already been called. Choose 'All Calls (Including Called)' to re-assign them.",
                    "assigned": 0
                }

            # Delete any existing 'Pending' assignments for these fresh customers
            # so they get reassigned from their old telecaller to the new telecaller(s)
            for i in range(0, len(fresh_ids), 100):
                chunk = fresh_ids[i:i+100]
                db.table("calling_assignments") \
                    .eq("status", "Pending") \
                    .in_("customer_id", chunk) \
                    .delete() \
                    .execute()

            ids_to_assign = fresh_ids
        
        today_str = get_today_ist()
        assignments = []
        
        telecaller_count = len(payload.telecaller_emails)
        for i, cust_id in enumerate(ids_to_assign):
            assigned_email = payload.telecaller_emails[i % telecaller_count]
            assignments.append({
                "user_email": assigned_email,
                "customer_id": cust_id,
                "entity_type": "customer",
                "priority": "Medium",
                "reason": "Location Assignment",
                "assigned_date": today_str,
                "status": "Pending",
                "notes": "",
            })

        # Bulk insert in batches of 50
        if assignments:
            for i in range(0, len(assignments), 50):
                batch_chunk = assignments[i:i+50]
                db.table("calling_assignments").insert(batch_chunk).execute()


        # Notify telecallers
        notifications_map = {}
        for a in assignments:
            email = a["user_email"]
            notifications_map[email] = notifications_map.get(email, 0) + 1
            
        notification_records = []
        for email, count in notifications_map.items():
            notification_records.append({
                "user_email": email,
                "title": "📞 New Sabhsads Assigned",
                "message": f"You have {count} new Sabhsads assigned to you from {payload.village}.",
                "notification_type": "info",
                "entity_type": "calling_list",
                "is_read": False,
            })
        if notification_records:
            db.table("notifications").insert(notification_records).execute()

        return {
            "message": "Distribution successful",
            "assigned": len(assignments),
            "unassigned_remaining": max(0, len(ids_to_assign) - len(assignments)),
            "distribution": notifications_map
        }
    except Exception as e:
        logger.error(f"[DIST-SABHSADS] Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

class UndoVillagePayload(BaseModel):
    telecaller_email: str
    village: str

@router.post("/admin/undo-village-assignment")
def undo_village_assignment(
    payload: UndoVillagePayload,
    user_role: str = Header(None, alias="x-user-role"),
    db: SupabaseClient = Depends(get_db),
):
    """Admin/Sales Manager: Undo an assignment for a specific village for a specific telecaller."""
    role = (user_role or "").lower()
    if role not in ["admin", "sales_manager"]:
        raise HTTPException(status_code=403, detail="Only Admins or Sales Managers can undo assignments")

    try:
        # First, find all customers in this village
        cust_res = db.table("customers").select("customer_id").ilike("village", payload.village.strip()).execute()
        if not cust_res.data:
            return {"message": f"No customers found in village {payload.village}", "deleted": 0}
            
        cust_ids = [c["customer_id"] for c in cust_res.data]
        
        # Now, delete all Pending assignments for these customers assigned to this telecaller
        deleted_count = 0
        for i in range(0, len(cust_ids), 100):
            chunk = cust_ids[i:i+100]
            delete_res = db.table("calling_assignments") \
                .eq("user_email", payload.telecaller_email) \
                .eq("status", "Pending") \
                .in_("customer_id", chunk) \
                .delete() \
                .execute()
                
            if delete_res.data:
                deleted_count += len(delete_res.data)
                
        return {"message": "Undo successful", "deleted": deleted_count}
    except Exception as e:
        logger.error(f"[UNDO-VILLAGE] Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/locations")
def get_locations(db: SupabaseClient = Depends(get_db)):
    """Fetch distinct states, districts, talukas, and villages from customers table."""
    try:
        # Paginate to bypass Supabase's 1000-row server cap
        all_rows = []
        batch = 1000
        offset = 0
        while True:
            res = db.table("customers") \
                .select("state, district, taluka, village") \
                .range(offset, offset + batch - 1) \
                .execute()
            if not res.data:
                break
            all_rows.extend(res.data)
            if len(res.data) < batch:
                break
            offset += batch

        logger.info(f"[LOCATIONS] Fetched {len(all_rows)} customer rows for location hierarchy")

        # Group to build a hierarchical map
        hierarchy = {}
        
        for r in all_rows:
            s = (r.get("state") or "Unknown").strip().upper()
            d = (r.get("district") or "Unknown").strip().upper()
            t = (r.get("taluka") or "Unknown").strip().upper()
            v = (r.get("village") or "Unknown").strip().upper()
            
            if s not in hierarchy:
                hierarchy[s] = {}
            if d not in hierarchy[s]:
                hierarchy[s][d] = {}
            if t not in hierarchy[s][d]:
                hierarchy[s][d][t] = set()
            hierarchy[s][d][t].add(v)
            
        # Convert sets to lists
        for s in hierarchy:
            for d in hierarchy[s]:
                for t in hierarchy[s][d]:
                    hierarchy[s][d][t] = sorted(hierarchy[s][d][t])

        return hierarchy
    except Exception as e:
        logger.error(f"[LOCATIONS] Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to fetch locations")



@router.post("/admin/reassign")
def admin_reassign(
    body: ReassignRequest,
    db: SupabaseClient = Depends(get_db),
):
    """Admin: Reassign a call to a different telecaller. Only if status is Pending."""
    try:
        # 1. Verify assignment exists and is Pending
        res = db.table("calling_assignments") \
            .select("*") \
            .eq("assignment_id", body.assignment_id) \
            .execute()

        if not res.data:
            raise HTTPException(status_code=404, detail="Assignment not found")

        assignment = res.data[0]
        if assignment["status"] != "Pending":
            raise HTTPException(
                status_code=400,
                detail=f"Cannot reassign: call status is '{assignment['status']}', must be 'Pending'"
            )

        old_email = assignment["user_email"]

        # 2. Update assignment
        db.table("calling_assignments") \
            .eq("assignment_id", body.assignment_id) \
            .update({"user_email": body.new_user_email}).execute()

        # 3. Notify new telecaller
        db.table("notifications").insert({
            "user_email": body.new_user_email,
            "title": "📞 Call Reassigned to You",
            "message": f"A call has been reassigned to you (was: {old_email}).",
            "notification_type": "info",
            "entity_type": "calling_list",
            "is_read": False,
        }).execute()

        return {"message": "Reassigned successfully", "old_user": old_email, "new_user": body.new_user_email}

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Reassign failed: {e}")


@router.get("/distribution-status")
def get_distribution_status(
    db: SupabaseClient = Depends(get_db),
):
    """Check if today's distribution has happened and return timer info."""
    today_str = get_today_ist()
    distributed = _check_already_distributed(db, today_str)

    # Calculate time until 10 AM IST
    import pytz
    ist = pytz.timezone("Asia/Kolkata")
    now_ist = datetime.now(ist)
    target = now_ist.replace(hour=10, minute=0, second=0, microsecond=0)

    if now_ist >= target:
        minutes_remaining = 0
        past_deadline = True
    else:
        diff = target - now_ist
        minutes_remaining = int(diff.total_seconds() / 60)
        past_deadline = False

    return {
        "distributed": distributed,
        "date": today_str,
        "past_deadline": past_deadline,
        "minutes_until_deadline": minutes_remaining,
    }


@router.post("/admin/refresh-distribution")
def admin_refresh_distribution(
    admin_email: str = Header(None, alias="x-user-email"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Admin: Refresh distribution — re-distribute all uncalled (Pending) assignments
    from today using the same load-aware logic. Effectively a manual midnight reset.
    """
    try:
        today_str = get_today_ist()

        # 1. Get all pending assignments for today
        pending_res = db.table("calling_assignments") \
            .select("assignment_id") \
            .eq("assigned_date", today_str) \
            .eq("status", "Pending") \
            .execute()
        pending = pending_res.data or []

        if not pending:
            return {"message": "No pending assignments to refresh", "status": "empty", "refreshed": 0}

        # 2. Delete all pending assignments (keep completed ones)
        for p in pending:
            db.table("calling_assignments") \
                .eq("assignment_id", p["assignment_id"]) \
                .delete() \
                .execute()

        # 3. Re-run distribution with force=True since we already cleared
        result = distribute_calls(db, admin_email or "admin", force=True)

        return {
            "message": f"Refreshed: removed {len(pending)} pending, re-distributed",
            "status": "success",
            "removed": len(pending),
            "distribution": result,
        }

    except HTTPException:
        raise
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Refresh failed: {e}")


@router.get("/admin/available-counts")
def get_available_counts(
    target_email: str = Query(..., description="Target telecaller email (excluded from counts)"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Admin: Get the number of available (pending) calls per priority level and total.
    Excludes calls already assigned to the target email.
    Filters by entity_type: 'distributor' for sales_manager, 'customer' for telecaller.
    Returns: { "High": N, "Medium": N, "Low": N, "Any": N }
    """
    try:
        # Determine target user's role to filter the correct entity_type
        user_res = db.table("app_users").select("role").eq("email", target_email).execute()
        role = user_res.data[0]["role"] if user_res.data else "telecaller"
        target_entity = "distributor" if role == "sales_manager" else "customer"

        # Get emails of all users with the same role
        role_res = db.table("app_users").select("email").eq("role", role).execute()
        same_role_emails = [r["email"] for r in role_res.data] if role_res.data else []

        if not same_role_emails:
            return {"High": 0, "Medium": 0, "Low": 0, "Any": 0}

        res = db.table("calling_assignments") \
            .select("priority") \
            .eq("status", "Pending") \
            .eq("entity_type", target_entity) \
            .in_("user_email", same_role_emails) \
            .neq("user_email", target_email) \
            .execute()

        rows = res.data or []
        counts = {"High": 0, "Medium": 0, "Low": 0, "Any": len(rows)}
        for r in rows:
            p = r.get("priority")
            if p:
                p_cap = p.capitalize()
                if p_cap == "Urgent":
                    p_cap = "High"
                if p_cap in counts:
                    counts[p_cap] += 1

        return counts

    except Exception as e:
        logger.error(f"Error getting available counts: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/admin/bulk-reassign")
def admin_bulk_reassign(
    body: BulkReassignRequest,
    db: SupabaseClient = Depends(get_db),
):
    """
    Admin: Reassign N pending calls of a given priority to a specific telecaller.
    Picks from other telecallers' pending assignments.
    """
    if body.count < 1:
        raise HTTPException(status_code=400, detail="Count must be at least 1")

    try:
        # Determine target user's role to filter the correct entity_type
        user_res = db.table("app_users").select("role").eq("email", body.target_email).execute()
        role = user_res.data[0]["role"] if user_res.data else "telecaller"
        target_entity = "distributor" if role == "sales_manager" else "customer"

        # Get emails of all users with the same role
        role_res = db.table("app_users").select("email").eq("role", role).execute()
        same_role_emails = [r["email"] for r in role_res.data] if role_res.data else []

        if not same_role_emails:
            raise HTTPException(status_code=404, detail="No users found with the same role.")

        # Server-side validation: check how many are actually available
        avail_query = db.table("calling_assignments") \
            .select("assignment_id") \
            .eq("status", "Pending") \
            .eq("entity_type", target_entity) \
            .in_("user_email", same_role_emails) \
            .neq("user_email", body.target_email)

        if body.priority != "Any":
            p_cap = body.priority.capitalize()
            if p_cap == "High":
                avail_query = avail_query.in_("priority", ["High", "HIGH", "Urgent", "URGENT"])
            elif p_cap == "Medium":
                avail_query = avail_query.in_("priority", ["Medium", "MEDIUM"])
            elif p_cap == "Low":
                avail_query = avail_query.in_("priority", ["Low", "LOW"])
            else:
                avail_query = avail_query.ilike("priority", body.priority)

        avail_res = avail_query.execute()
        available = len(avail_res.data or [])

        if body.count > available:
            raise HTTPException(
                status_code=400,
                detail=f"Requested {body.count} but only {available} {body.priority} priority calls are available"
            )

        # Get pending assignments of this priority NOT already assigned to target
        res_query = db.table("calling_assignments") \
            .select("assignment_id, user_email") \
            .eq("status", "Pending") \
            .eq("entity_type", target_entity) \
            .in_("user_email", same_role_emails) \
            .neq("user_email", body.target_email)

        if body.priority != "Any":
            res_query = res_query.eq("priority", body.priority)

        res = res_query.limit(body.count).execute()

        candidates = res.data or []
        if not candidates:
            raise HTTPException(
                status_code=404,
                detail=f"No pending {body.priority} calls available to reassign"
            )

        reassigned = 0
        for a in candidates:
            db.table("calling_assignments") \
                .eq("assignment_id", a["assignment_id"]) \
                .update({"user_email": body.target_email}) \
                .execute()
            reassigned += 1

        # Notify the telecaller
        db.table("notifications").insert({
            "user_email": body.target_email,
            "title": "📞 Bulk Calls Assigned",
            "message": f"{reassigned} {body.priority} priority calls have been assigned to you by admin.",
            "notification_type": "info",
            "entity_type": "calling_list",
            "is_read": False,
        }).execute()

        return {
            "message": f"Reassigned {reassigned} {body.priority} calls to {body.target_email}",
            "reassigned": reassigned,
            "requested": body.count,
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Bulk reassign failed: {e}")


@router.post("/admin/transfer-pending")
def admin_transfer_pending(
    body: TransferPendingRequest,
    db: SupabaseClient = Depends(get_db),
):
    """
    Admin: Transfer all pending calls from one telecaller (e.g. half-day duty)
    to another telecaller.
    """
    if body.from_user_email == body.to_user_email:
        raise HTTPException(status_code=400, detail="Cannot transfer to the same user")

    try:
        # Get all pending calls for the from_user
        res = db.table("calling_assignments") \
            .select("assignment_id") \
            .eq("status", "Pending") \
            .eq("user_email", body.from_user_email) \
            .execute()

        candidates = res.data or []
        if not candidates:
            return {"message": "No pending calls to transfer", "transferred": 0}

        reassigned = 0
        for a in candidates:
            db.table("calling_assignments") \
                .eq("assignment_id", a["assignment_id"]) \
                .update({"user_email": body.to_user_email}) \
                .execute()
            reassigned += 1

        # Notify the new telecaller
        db.table("notifications").insert({
            "user_email": body.to_user_email,
            "title": "📞 Calls Transferred to You",
            "message": f"{reassigned} pending calls have been transferred to you from {body.from_user_email.split('@')[0]}.",
            "notification_type": "info",
            "entity_type": "calling_list",
            "is_read": False,
        }).execute()

        return {
            "message": f"Transferred {reassigned} calls from {body.from_user_email} to {body.to_user_email}",
            "transferred": reassigned,
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Transfer pending failed: {e}")


# ─── External Cron Trigger ────────────────────────────────
# Hit this endpoint from cron-job.org (or any external scheduler) at 10:00 AM IST
# to guarantee daily assignment even if the backend process restarts.
#
# Setup:
#   1. Add CRON_SECRET=<some-long-random-string> to backend/.env
#   2. On cron-job.org, create a job:
#        URL:    POST https://<your-backend>/api/automation/trigger-daily
#        Header: x-cron-secret: <same-secret>
#        Time:   04:30 UTC (= 10:00 AM IST)

@router.post("/trigger-daily")
def trigger_daily_cron(
    x_cron_secret: str = Header(None, alias="x-cron-secret"),
    db: SupabaseClient = Depends(get_db),
):
    """
    External-cron entry point for daily call distribution.
    Protected by CRON_SECRET env var — requests without the correct secret are
    rejected with 401. Safe to expose publicly because without the secret the
    endpoint is a no-op.
    """
    expected_secret = os.environ.get("CRON_SECRET", "").strip()
    if not expected_secret:
        # CRON_SECRET not configured — refuse all external calls to prevent
        # accidental open access.
        logger.error("[CRON] /trigger-daily called but CRON_SECRET env var is not set — rejecting.")
        raise HTTPException(
            status_code=503,
            detail="CRON_SECRET is not configured on this server. Set it in .env and restart."
        )

    if x_cron_secret != expected_secret:
        logger.warning(f"[CRON] /trigger-daily rejected — bad secret (received: {repr(x_cron_secret)})")
        raise HTTPException(status_code=401, detail="Invalid cron secret.")

    logger.info("[CRON] ✅ /trigger-daily authenticated — starting distribution...")
    try:
        result = distribute_calls(db, admin_email="external_cron")
        logger.info(f"[CRON] distribute_calls result: {result}")
        return {"triggered_by": "external_cron", **result}
    except RuntimeError as e:
        logger.error(f"[CRON] distribute_calls raised RuntimeError: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
    except Exception as e:
        logger.error(f"[CRON] Unexpected error in trigger_daily_cron: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Cron trigger failed: {e}")


@router.post("/trigger-midnight")
def trigger_midnight_cron(
    x_cron_secret: str = Header(None, alias="x-cron-secret"),
    db: SupabaseClient = Depends(get_db),
):
    """
    External-cron entry point for the Midnight Refresh job.
    Clears old pending assignments. Protected by CRON_SECRET.
    """
    expected_secret = os.environ.get("CRON_SECRET", "").strip()
    if not expected_secret:
        raise HTTPException(status_code=503, detail="CRON_SECRET is not configured.")

    if x_cron_secret != expected_secret:
        raise HTTPException(status_code=401, detail="Invalid cron secret.")

    logger.info("[CRON] 🌙 /trigger-midnight authenticated — clearing old pending assignments...")
    try:
        today = get_today_ist()
        res = db.table("calling_assignments") \
            .lt("assigned_date", today) \
            .eq("status", "Pending") \
            .delete() \
            .execute()
        deleted = len(res.data or [])
        logger.info(f"[CRON] Cleared {deleted} old pending assignments.")
        return {"triggered_by": "external_cron", "message": "Midnight refresh successful", "deleted_count": deleted}
    except Exception as e:
        logger.error(f"[CRON] Unexpected error in trigger_midnight_cron: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Midnight cron trigger failed: {e}")


@router.post("/trigger-scoring")
def trigger_scoring_cron(
    x_cron_secret: str = Header(None, alias="x-cron-secret"),
    db: SupabaseClient = Depends(get_db),
):
    """
    External-cron entry point for the Nightly Priority Scoring job.
    Protected by CRON_SECRET.
    """
    expected_secret = os.environ.get("CRON_SECRET", "").strip()
    if not expected_secret:
        raise HTTPException(status_code=503, detail="CRON_SECRET is not configured.")

    if x_cron_secret != expected_secret:
        raise HTTPException(status_code=401, detail="Invalid cron secret.")

    logger.info("[CRON] 🔄 /trigger-scoring authenticated — starting nightly scoring...")
    try:
        # Ensure we can import run_nightly_scoring
        from scheduler import run_nightly_scoring
        
        # The internal run_nightly_scoring doesn't return anything or take db, 
        # it just uses the global db. We just call it.
        run_nightly_scoring()
        
        return {"triggered_by": "external_cron", "message": "Nightly scoring completed successfully"}
    except Exception as e:
        logger.error(f"[CRON] Unexpected error in trigger_scoring_cron: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Scoring cron trigger failed: {e}")

@router.get("/my-performance")
def get_my_performance(
    x_user_email: Optional[str] = Header(None, alias="x-user-email"),
    email: Optional[str] = Query(None, description="Optional target email (admin/manager can view others)"),
    start_date: Optional[str] = Query(None, description="Start date YYYY-MM-DD"),
    end_date: Optional[str] = Query(None, description="End date YYYY-MM-DD"),
    db: SupabaseClient = Depends(get_db),
):
    """
    Returns user performance metrics for the logged-in user (or target user for admin):
    1. Working hours with dates (daily breakdown + total)
    2. Calls Attempted vs Target Given (assigned, attempted, pending, completion %)
    3. Leads Converted (orders created/approved, conversion rate %)
    """
    target_email = (email or x_user_email or "").strip().lower()
    if not target_email:
        raise HTTPException(status_code=401, detail="Not authenticated")

    today_ist = get_today_ist()

    def _fmt_seconds(sec: int) -> str:
        if not sec:
            return "0s"
        h = sec // 3600
        m = (sec % 3600) // 60
        s = sec % 60
        if h > 0:
            return f"{h}h {m}m"
        elif m > 0:
            return f"{m}m {s}s"
        return f"{s}s"

    # 1. Collective Call Duration (strictly Total Working Hours)
    total_call_seconds = 0
    today_call_seconds = 0
    daily_call_seconds = defaultdict(int)
    try:
        call_q = db.table("call_logs").select("called_at,time_taken").ilike("user_email", target_email)
        if start_date:
            call_q = call_q.gte("called_at", f"{start_date}T00:00:00+05:30")
        if end_date:
            try:
                from services.telecaller_reports import get_next_day_str
                next_day = get_next_day_str(end_date)
            except Exception:
                next_day = end_date
            call_q = call_q.lt("called_at", f"{next_day}T00:00:00+05:30")
        call_res = call_q.limit(10000).execute()
        for c in (call_res.data or []):
            sec = min(max(int(round(c.get("time_taken") or 0)), 0), 900)
            if sec > 0:
                total_call_seconds += sec
                called_at = c.get("called_at")
                if called_at:
                    d_str = str(called_at)[:10]
                    daily_call_seconds[d_str] += sec
                    if d_str == today_ist:
                        today_call_seconds += sec
    except Exception as ce:
        logger.warning(f"Error fetching call logs for {target_email}: {ce}")

    # 2. Screen Time (strictly active user sessions only)
    try:
        sess_q = db.table("user_sessions").select("session_date,total_seconds").ilike("user_email", target_email)
        if start_date:
            sess_q = sess_q.gte("session_date", start_date)
        if end_date:
            sess_q = sess_q.lte("session_date", end_date)
        sess_res = sess_q.order("session_date", desc=True).limit(365).execute()
        sessions = sess_res.data or []
    except Exception as se:
        logger.warning(f"Error fetching user sessions for {target_email}: {se}")
        sessions = []

    total_screen_seconds = sum(s.get("total_seconds", 0) or 0 for s in sessions)
    today_screen_seconds = next((s.get("total_seconds", 0) for s in sessions if s.get("session_date") == today_ist), 0)

    # Combine dates for daily breakdown
    all_dates = sorted(set(list(daily_call_seconds.keys()) + [s.get("session_date") for s in sessions if s.get("session_date")]), reverse=True)
    daily_working_hours = []
    for d in all_dates:
        c_sec = daily_call_seconds.get(d, 0)
        s_sec = next((s.get("total_seconds", 0) for s in sessions if s.get("session_date") == d), 0)
        daily_working_hours.append({
            "date": d,
            "seconds": c_sec,
            "hours": round(c_sec / 3600, 2),
            "formatted": _fmt_seconds(c_sec),
            "screen_seconds": s_sec,
            "screen_formatted": _fmt_seconds(s_sec)
        })

    # 2. Calling assignments: Target Given vs Calls Attempted
    try:
        assign_q = db.table("calling_assignments").select("status,assigned_date").eq("user_email", target_email)
        if start_date:
            assign_q = assign_q.gte("assigned_date", start_date)
        if end_date:
            assign_q = assign_q.lte("assigned_date", end_date)
        assign_res = assign_q.limit(5000).execute()
        assignments = assign_res.data or []
    except Exception as ae:
        logger.warning(f"Error fetching calling assignments for {target_email}: {ae}")
        assignments = []

    target_calls = len(assignments)
    pending_calls = sum(1 for a in assignments if a.get("status") == "Pending")
    calls_attempted = target_calls - pending_calls
    completion_rate = round((calls_attempted / target_calls * 100) if target_calls > 0 else 0, 1)

    # 3. Conversions & Orders
    leads_converted = 0
    recent_conversions = []
    try:
        orders_q = db.table("telecaller_orders").select("order_id,customer_name,status,created_at,products_json").eq("telecaller_email", target_email)
        if start_date:
            orders_q = orders_q.gte("created_at", f"{start_date}T00:00:00")
        if end_date:
            orders_q = orders_q.lte("created_at", f"{end_date}T23:59:59")
        orders_res = orders_q.order("created_at", desc=True).limit(500).execute()
        orders = orders_res.data or []
        approved_orders = [o for o in orders if (o.get("status") or "").lower() == "approved"]
        leads_converted = len(approved_orders) if approved_orders else len(orders)
        recent_conversions = [
            {
                "order_id": o.get("order_id"),
                "customer_name": o.get("customer_name") or "Unknown",
                "status": o.get("status") or "pending",
                "created_at": (o.get("created_at") or "")[:10]
            }
            for o in orders[:5]
        ]
    except Exception as oe:
        logger.warning(f"Error fetching orders for {target_email}: {oe}")

    conversion_rate = round((leads_converted / calls_attempted * 100) if calls_attempted > 0 else 0, 1)

    return {
        "user_email": target_email,
        # Total working hours = collective call duration only
        "total_working_seconds": total_call_seconds,
        "total_working_formatted": _fmt_seconds(total_call_seconds),
        "today_working_seconds": today_call_seconds,
        "today_working_formatted": _fmt_seconds(today_call_seconds),
        # Screen time = screen time only
        "total_screen_seconds": total_screen_seconds,
        "total_screen_formatted": _fmt_seconds(total_screen_seconds),
        "today_screen_seconds": today_screen_seconds,
        "today_screen_formatted": _fmt_seconds(today_screen_seconds),
        "target_calls": target_calls,
        "calls_attempted": calls_attempted,
        "pending_calls": pending_calls,
        "completion_rate": completion_rate,
        "leads_converted": leads_converted,
        "conversion_rate": conversion_rate,
        "daily_working_hours": daily_working_hours,
        "recent_conversions": recent_conversions,
    }
