import time
from datetime import datetime, timezone, timedelta
from typing import List, Dict, Any, Optional, Set
from collections import defaultdict
import logging
from supabase_db import SupabaseClient

logger = logging.getLogger(__name__)

VALID_ROLES = {"all", "telecaller", "sales_manager"}
IST = timezone(timedelta(hours=5, minutes=30))
MAX_CALL_DURATION_SECONDS = 900  # 15 minutes max per single call


def cap_call_duration(seconds: Any) -> int:
    """Clamp a single call duration to [0, 900] seconds (15 minutes max)."""
    if seconds is None:
        return 0
    try:
        val = int(round(float(seconds)))
    except Exception:
        return 0
    return min(max(val, 0), MAX_CALL_DURATION_SECONDS)

def format_duration_str(seconds: Optional[float]) -> str:
    if not seconds or seconds <= 0:
        return "0s"
    sec = int(round(seconds))
    if sec < 60:
        return f"{sec}s"
    m = sec // 60
    s = sec % 60
    return f"{m}m {s}s" if s > 0 else f"{m}m"

def format_call_duration_hms(seconds: Optional[float]) -> str:
    if not seconds or seconds <= 0:
        return "0s"
    sec = int(round(seconds))
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    if h > 0:
        return f"{h}h {m}m {s}s" if s > 0 else (f"{h}h {m}m" if m > 0 else f"{h}h")
    elif m > 0:
        return f"{m}m {s}s" if s > 0 else f"{m}m"
    else:
        return f"{s}s"

def normalize_email(email: Optional[str]) -> str:
    if not email:
        return ""
    return str(email).strip().lower()

def get_next_day_str(date_str: str) -> str:
    try:
        from datetime import datetime, timedelta
        dt = datetime.strptime(date_str.strip(), "%Y-%m-%d")
        return (dt + timedelta(days=1)).strftime("%Y-%m-%d")
    except Exception:
        return f"{date_str}T23:59:59"

def extract_name_from_email(email: str) -> str:
    if not email:
        return ""
    name_part = str(email).split("@")[0]
    return name_part.replace(".", " ").replace("_", " ").title()

def parse_to_ist_date(dt_val: Any) -> str:
    """Parse a date/timestamp to IST YYYY-MM-DD string."""
    if not dt_val:
        return ""
    if isinstance(dt_val, str):
        dt_str = dt_val.strip()
        if len(dt_str) == 10 and dt_str[4] == '-' and dt_str[7] == '-':
            return dt_str
        try:
            clean_str = dt_str.replace("Z", "+00:00")
            dt = datetime.fromisoformat(clean_str)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(IST).strftime("%Y-%m-%d")
        except Exception:
            return dt_str.split("T")[0].split(" ")[0]
    elif isinstance(dt_val, datetime):
        if dt_val.tzinfo is None:
            dt_val = dt_val.replace(tzinfo=timezone.utc)
        return dt_val.astimezone(IST).strftime("%Y-%m-%d")
    return str(dt_val)

def fetch_all_paginated(query: Any, batch_size: int = 1000) -> List[Dict[str, Any]]:
    """
    Fetches all matching records in batches of `batch_size` (<= 1000)
    to overcome Supabase / PostgREST default 1,000-row limit.
    Preserves all query filters, selects, and conditions.
    """
    records = []
    offset = 0
    while True:
        res = query.range(offset, offset + batch_size - 1).execute()
        data = res.data or []
        if not data:
            break
        records.extend(data)
        if len(data) < batch_size:
            break
        offset += batch_size
    return records

def calculate_attendance_metrics(
    attendance_records: List[Dict[str, Any]],
    duty_dates: Set[str],
    user_emails: Set[str],
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Pure calculation helper for attendance metrics (no DB operations performed inside).
    Encapsulates all user attendance, total working days, zero-attendance user counts, and overall team attendance %.
    """
    att_dates = {a["attendance_date"] for a in attendance_records if a.get("attendance_date")}
    
    missing_in_duty = att_dates - duty_dates
    missing_in_attendance = duty_dates - att_dates
    
    if missing_in_duty:
        logger.warning(
            f"[ATTENDANCE] Attendance exists without duty sheet for dates: {sorted(missing_in_duty)}"
        )
    if missing_in_attendance:
        logger.warning(
            f"[ATTENDANCE] Duty sheet exists without attendance for dates: {sorted(missing_in_attendance)}"
        )

    effective_duty_dates = duty_dates | att_dates
    total_duty_days = len(effective_duty_dates)
    
    present_dates = defaultdict(set)
    for att in attendance_records:
        email = normalize_email(att.get("user_email"))
        date = att.get("attendance_date")
        if (
            email
            and date
            and att.get("is_present")
            and date in effective_duty_dates
        ):
            present_dates[email].add(date)

    user_attendance = {}
    present_users_count = 0
    total_present_days_sum = 0

    normalized_user_emails = {normalize_email(e) for e in user_emails if e}

    for email in normalized_user_emails:
        pres = len(present_dates[email])
        total_present_days_sum += pres
        if pres > 0:
            present_users_count += 1
            
        if pres > total_duty_days:
            logger.warning(
                "[ATTENDANCE ANOMALY] User=%s Present=%d Duty=%d Range=%s->%s",
                email,
                pres,
                total_duty_days,
                start_date or "N/A",
                end_date or "N/A",
            )

        absent = max(total_duty_days - pres, 0) if total_duty_days > 0 else 0
        att_pct = round((pres / total_duty_days * 100), 1) if total_duty_days > 0 else 0.0
        
        # Status Tiers
        if att_pct >= 95.0:
            status = "Excellent"
        elif att_pct >= 85.0:
            status = "Good"
        elif att_pct >= 70.0:
            status = "Average"
        else:
            status = "Needs Improvement"

        user_attendance[email] = {
            "present_days": pres,
            "absent_days": absent,
            "total_duty_days": total_duty_days,
            "attendance_pct": att_pct,
            "status": status,
        }

    total_users_count = len(normalized_user_emails)
    zero_attendance_users_count = total_users_count - present_users_count
    total_potential = total_duty_days * total_users_count
    overall_attendance_pct = round((total_present_days_sum / total_potential * 100), 1) if total_potential > 0 else 0.0

    return {
        "total_duty_days": total_duty_days,
        "total_users_count": total_users_count,
        "present_users_count": present_users_count,
        "zero_attendance_users_count": zero_attendance_users_count,
        "total_present_days_sum": total_present_days_sum,
        "overall_attendance_pct": overall_attendance_pct,
        "user_attendance": user_attendance,
    }

def get_role_emails(db: SupabaseClient, role: Optional[str]) -> Optional[Set[str]]:
    """
    Validates role parameter and queries app_users table ONCE per request to return a set of emails
    matching the role. Returns None if role is 'all', invalid, or unprovided (no filtering).
    """
    if not role or not isinstance(role, str):
        return None
        
    role_clean = role.strip().lower().replace(" ", "_")
    if role_clean not in VALID_ROLES or role_clean == "all":
        return None

    try:
        res = db.table("app_users").select("email, role").execute()
        users = res.data or []
        allowed_emails = set()
        for u in users:
            raw_email = u.get("email")
            if not raw_email:
                continue
            email = normalize_email(raw_email)
            u_role = (u.get("role") or "").strip().lower().replace(" ", "_")
            if role_clean == "telecaller":
                if u_role == "telecaller" or "telecaller" in u_role or u_role in ["staff", "telecaller1", "telecaller2"]:
                    allowed_emails.add(email)
            elif role_clean == "sales_manager":
                if u_role in ["sales_manager", "salesmanager"] or "sales_manager" in u_role or "sales manager" in (u.get("role") or "").strip().lower():
                    allowed_emails.add(email)
        return allowed_emails
    except Exception as e:
        print(f"Error resolving role emails from app_users: {e}")
        return None

def filter_by_allowed_emails(records: List[Dict[str, Any]], email_key: str, allowed_emails: Optional[Set[str]]) -> List[Dict[str, Any]]:
    """
    Utility helper to filter a list of dictionary records by allowed_emails.
    If allowed_emails is None, returns the original records list (no filtering).
    """
    if allowed_emails is None:
        return records
    normalized_allowed = {normalize_email(e) for e in allowed_emails if e}
    return [r for r in records if normalize_email(r.get(email_key)) in normalized_allowed]

def resolve_reporting_user_emails(
    db: SupabaseClient,
    allowed_emails: Optional[Set[str]],
    selected_email: Optional[str] = None,
    extra_emails: Optional[Set[str]] = None
) -> Set[str]:
    """
    Resolves the set of emails considered active reporting users.
    If allowed_emails is provided, normalizes and returns it.
    If selected_email is provided, returns that single email.
    Otherwise, queries app_users for active reporting roles and unions with extra_emails (e.g. from call logs).
    """
    if selected_email:
        norm_selected = normalize_email(selected_email)
        if allowed_emails is not None:
            norm_allowed = {normalize_email(e) for e in allowed_emails if e}
            return {norm_selected} if norm_selected in norm_allowed else set()
        return {norm_selected}
    if allowed_emails is not None:
        return {normalize_email(e) for e in allowed_emails if e}
        
    reporting_roles = {"telecaller", "staff", "telecaller1", "telecaller2", "sales_manager", "salesmanager"}
    active_emails = set()
    try:
        users_res = db.table("app_users").select("email, role, is_active").execute()
        for u in (users_res.data or []):
            if u.get("is_active", True) is False:
                continue
            r = (u.get("role") or "").strip().lower().replace(" ", "_")
            if r in reporting_roles or "telecaller" in r or "sales" in r:
                if u.get("email"):
                    active_emails.add(normalize_email(u["email"]))
    except Exception as e:
        logger.warning(f"Error fetching active reporting users from app_users: {e}")
        
    if extra_emails:
        active_emails.update({normalize_email(e) for e in extra_emails if e})
    return active_emails

def get_telecaller_dashboard(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    telecaller_email: Optional[str] = None,
    order_status: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    
    t_start = time.perf_counter()
    q_counts = {"call_logs": 0, "telecaller_orders": 0, "telecaller_attendance": 0, "customers": 0, "app_users": 0, "duty_sheet_log": 0, "calling_assignments": 0}

    next_day = get_next_day_str(end_date)
    start_bound = f"{start_date}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"
    selected_email = normalize_email(telecaller_email) if telecaller_email else None

    # 1. Fetch Call Logs (Paginated, IST timezone bounds)
    call_logs_query = db.table("call_logs").select("user_email, call_outcome, time_taken, customer_id").gte("called_at", start_bound).lt("called_at", end_bound)
    if telecaller_email:
        call_logs_query = call_logs_query.ilike("user_email", telecaller_email)
    q_counts["call_logs"] += 1
    call_logs = fetch_all_paginated(call_logs_query)

    # 2. Fetch Attendance (Paginated)
    attendance_query = db.table("telecaller_attendance").select("user_email, attendance_date, is_present").gte("attendance_date", start_date).lte("attendance_date", end_date)
    if telecaller_email:
        attendance_query = attendance_query.ilike("user_email", telecaller_email)
    q_counts["telecaller_attendance"] += 1
    attendance = fetch_all_paginated(attendance_query)

    # 3. Fetch Orders (Paginated, IST timezone bounds)
    orders_query = db.table("telecaller_orders").select("telecaller_email, status, customer_id, customer_village").gte("created_at", start_bound).lt("created_at", end_bound)
    if telecaller_email:
        orders_query = orders_query.ilike("telecaller_email", telecaller_email)
    if order_status:
        orders_query = orders_query.eq("status", order_status)
    q_counts["telecaller_orders"] += 1
    orders = fetch_all_paginated(orders_query)

    # Apply role filter using centralized helper
    call_logs = filter_by_allowed_emails(call_logs, "user_email", allowed_emails)
    attendance = filter_by_allowed_emails(attendance, "user_email", allowed_emails)
    orders = filter_by_allowed_emails(orders, "telecaller_email", allowed_emails)

    # 4. Fetch Assignments (Paginated)
    assignments_query = db.table("calling_assignments").select("user_email, status, reason").gte("assigned_date", start_date).lte("assigned_date", end_date)
    if telecaller_email:
        assignments_query = assignments_query.ilike("user_email", telecaller_email)
    q_counts["calling_assignments"] += 1
    assignments = fetch_all_paginated(assignments_query)
    assignments = filter_by_allowed_emails(assignments, "user_email", allowed_emails)

    # 4. Fetch Duty Days (Paginated)
    q_counts["duty_sheet_log"] += 1
    duty_days_query = db.table("duty_sheet_log").select("duty_date").gte("duty_date", start_date).lte("duty_date", end_date)
    duty_days_data = fetch_all_paginated(duty_days_query)
    duty_dates = {d["duty_date"] for d in duty_days_data if d.get("duty_date")}

    # 5. Fetch User Sessions (Screen Time, Paginated)
    q_counts["user_sessions"] = 0
    sessions_data = []
    try:
        sessions_query = db.table("user_sessions").select("user_email, total_seconds, session_date").gte("session_date", start_date).lt("session_date", next_day)
        if telecaller_email:
            sessions_query = sessions_query.ilike("user_email", telecaller_email)
        q_counts["user_sessions"] += 1
        sessions_data = fetch_all_paginated(sessions_query)
        sessions_data = filter_by_allowed_emails(sessions_data, "user_email", allowed_emails)
    except Exception as e:
        logger.warning(f"Error fetching user_sessions for dashboard: {e}")

    tc_screen_time = defaultdict(int)
    for s_row in sessions_data:
        email = normalize_email(s_row.get("user_email") or s_row.get("email"))
        if not email:
            continue
        sec = s_row.get("total_seconds") or 0
        if sec > 0:
            tc_screen_time[email] += int(round(sec))

    # Initialize aggregations
    all_telecallers = set()
    
    # Call stats per telecaller
    tc_calls = defaultdict(int)
    tc_connected = defaultdict(int)
    tc_callback = defaultdict(int)
    tc_not_reachable = defaultdict(int)
    tc_wrong_number = defaultdict(int)
    tc_time = defaultdict(int)
    tc_time_count = defaultdict(int)
    outcome_counts = defaultdict(int)
    total_calls = len(call_logs)

    for log in call_logs:
        email = normalize_email(log.get("user_email"))
        if not email:
            continue
        all_telecallers.add(email)
        tc_calls[email] += 1
        
        outcome = log.get("call_outcome") or "Unknown"
        outcome_counts[outcome] += 1
        
        outcome_lower = outcome.lower()
        if "connect" in outcome_lower:
            tc_connected[email] += 1
        elif "callback" in outcome_lower:
            tc_callback[email] += 1
        elif "reach" in outcome_lower:
            tc_not_reachable[email] += 1
        elif "wrong" in outcome_lower:
            tc_wrong_number[email] += 1
            
        time_taken = log.get("time_taken")
        if time_taken is not None:
            tc_time[email] += cap_call_duration(time_taken)
            tc_time_count[email] += 1

    # Add emails from attendance & orders to all_telecallers
    for att in attendance:
        email = normalize_email(att.get("user_email"))
        if email:
            all_telecallers.add(email)

    # Order stats per telecaller
    tc_orders = defaultdict(int)
    tc_orders_approved = defaultdict(int)
    tc_orders_pending = defaultdict(int)
    tc_orders_rejected = defaultdict(int)
    for ord in orders:
        email = normalize_email(ord.get("telecaller_email"))
        if not email:
            continue
        all_telecallers.add(email)
        tc_orders[email] += 1
        status = (ord.get("status") or "").lower()
        if status == "approved":
            tc_orders_approved[email] += 1
        elif status == "rejected":
            tc_orders_rejected[email] += 1
        else:
            tc_orders_pending[email] += 1

    # Resolve target user_emails set for attendance calculation
    q_counts["app_users"] += 1
    user_emails = resolve_reporting_user_emails(db, allowed_emails, selected_email, extra_emails=all_telecallers)

    # Only add screen time users into all_telecallers if they match user_emails / allowed_emails
    for email in tc_screen_time.keys():
        if email in user_emails:
            all_telecallers.add(email)

    # 5. Calculate Attendance Metrics using pure helper
    att_results = calculate_attendance_metrics(
        attendance_records=attendance,
        duty_dates=duty_dates,
        user_emails=user_emails,
        start_date=start_date,
        end_date=end_date,
    )
    user_attendance = att_results["user_attendance"]

    # -------------------------------------------------------------
    # GEOGRAPHICAL ANALYSIS
    # -------------------------------------------------------------
    customer_ids = {log.get("customer_id") for log in call_logs if log.get("customer_id")}
    customer_ids.update({ord.get("customer_id") for ord in orders if ord.get("customer_id")})
    
    customers_dict = {}
    if customer_ids:
        try:
            q_counts["customers"] += 1
            c_ids_list = [cid for cid in customer_ids if cid]
            for i in range(0, len(c_ids_list), 100):
                chunk = c_ids_list[i : i + 100]
                resp = db.table("customers").select("customer_id, district, village").in_("customer_id", chunk).execute()
                for c in (resp.data or []):
                    if c.get("customer_id"):
                        customers_dict[c["customer_id"]] = c
        except Exception as e:
            logger.warning(f"Error fetching customer details for geo analysis: {e}")

    dist_stats = defaultdict(lambda: {"calls": 0, "connected": 0, "orders": 0})
    vill_stats = defaultdict(lambda: {"calls": 0, "connected": 0, "orders": 0, "district": ""})

    for log in call_logs:
        cid = log.get("customer_id")
        cust = customers_dict.get(cid, {}) if cid else {}
        dist = cust.get("district") or "Not Available"
        vill = cust.get("village") or "Not Available"
        
        dist_stats[dist]["calls"] += 1
        vill_stats[vill]["calls"] += 1
        if not vill_stats[vill]["district"] or vill_stats[vill]["district"] == "Not Available":
            vill_stats[vill]["district"] = dist
            
        outcome_lower = (log.get("call_outcome") or "").lower()
        if "connect" in outcome_lower:
            dist_stats[dist]["connected"] += 1
            vill_stats[vill]["connected"] += 1

    for ord in orders:
        cid = ord.get("customer_id")
        cust = customers_dict.get(cid, {}) if cid else {}
        
        if not cid and ord.get("customer_village"):
            vill = ord.get("customer_village")
            dist = "Not Available"
        else:
            dist = cust.get("district") or "Not Available"
            vill = cust.get("village") or "Not Available"
            
        dist_stats[dist]["orders"] += 1
        vill_stats[vill]["orders"] += 1
        if not vill_stats[vill]["district"] or vill_stats[vill]["district"] == "Not Available":
            vill_stats[vill]["district"] = dist

    district_breakdown = []
    for rank, (dist, stats) in enumerate(sorted(dist_stats.items(), key=lambda x: x[1]["calls"], reverse=True), 1):
        calls = stats["calls"]
        conn = stats["connected"]
        ords = stats["orders"]
        conv = (ords / conn * 100) if conn else 0
        district_breakdown.append({
            "rank": rank,
            "label": dist,
            "orders": calls,
            "revenue": conn,
            "liters": ords,
            "pct": round(conv, 1)
        })

    village_breakdown = []
    for rank, (vill, stats) in enumerate(sorted(vill_stats.items(), key=lambda x: x[1]["calls"], reverse=True), 1):
        calls = stats["calls"]
        conn = stats["connected"]
        ords = stats["orders"]
        conv = (ords / conn * 100) if conn else 0
        village_breakdown.append({
            "rank": rank,
            "label": vill,
            "secondary_label": stats["district"],
            "orders": calls,
            "revenue": conn,
            "liters": ords,
            "pct": round(conv, 1)
        })

    # Build KPI Summary
    total_connected = sum(tc_connected.values())
    total_orders = len(orders)
    approved_orders = sum(1 for order in orders if (order.get("status") or "").strip().lower() in ("approved", "accepted"))
    rejected_orders = sum(1 for order in orders if (order.get("status") or "").strip().lower() == "rejected")
    unconfirmed_orders = sum(1 for order in orders if (order.get("status") or "").strip().lower() in ("unconfirmed", "pending"))
    
    total_call_seconds = sum(cap_call_duration(log.get("time_taken")) for log in call_logs)
    total_time_count = sum(tc_time_count.values())
    avg_duration_seconds = round((total_call_seconds / total_time_count) if total_time_count else 0, 1)

    # Display users in performance table (single user if selected_email, else union of active user_emails and all_telecallers)
    display_users = {selected_email} if selected_email else user_emails.union(all_telecallers)

    total_screen_seconds = sum(tc_screen_time[email] for email in display_users)
    # Total Working Hours is strictly the collective call duration only
    total_working_seconds = total_call_seconds

    summary = {
        "total_calls": total_calls,
        "connected_calls": total_connected,
        "connected_pct": round((total_connected / total_calls * 100) if total_calls else 0, 1),
        "present_telecallers": att_results["present_users_count"],
        "total_telecallers": att_results["total_users_count"],
        "total_orders": total_orders,
        "approved_orders": approved_orders,
        "rejected_orders": rejected_orders,
        "unconfirmed_orders": unconfirmed_orders,
        "conversion_rate": round((total_orders / total_calls * 100) if total_calls else 0, 1),
        "total_call_seconds": total_call_seconds,
        "total_call_duration": format_call_duration_hms(total_call_seconds),
        "total_talk_time": format_call_duration_hms(total_call_seconds),
        "avg_duration_seconds": avg_duration_seconds,
        "avg_duration": format_call_duration_hms(avg_duration_seconds),
        "total_screen_seconds": total_screen_seconds,
        "total_screen_duration": format_call_duration_hms(total_screen_seconds),
        "total_working_seconds": total_working_seconds,
        "total_working_duration": format_call_duration_hms(total_working_seconds),
    }

    # Build Call Outcomes
    call_outcomes_list = []
    for outcome, count in sorted(outcome_counts.items(), key=lambda x: x[1], reverse=True):
        call_outcomes_list.append({
            "outcome": outcome,
            "count": count,
            "percentage": round((count / total_calls * 100) if total_calls else 0, 1)
        })

    # Build Tables
    performance_list = []
    attendance_list = []
    orders_list = []

    for email in display_users:
        calls = tc_calls[email]
        connected = tc_connected[email]
        ords = tc_orders[email]
        time_sum = tc_time[email]
        time_cnt = tc_time_count[email]
        screen_time_sec = tc_screen_time[email]
        # Total working time is strictly call duration only
        total_time_sec = time_sum
        
        att_info = user_attendance.get(email, {
            "present_days": 0,
            "absent_days": att_results["total_duty_days"],
            "total_duty_days": att_results["total_duty_days"],
            "attendance_pct": 0.0
        })
        
        performance_list.append({
            "email": email,
            "calls": calls,
            "connected_calls": connected,
            "connected_pct": round((connected / calls * 100) if calls else 0, 1),
            "callback": tc_callback[email],
            "not_reachable": tc_not_reachable[email],
            "wrong_number": tc_wrong_number[email],
            "orders": ords,
            "conversion_pct": round((ords / connected * 100) if connected > 0 else 0, 1),
            "attendance_pct": att_info["attendance_pct"],
            "avg_duration": round((time_sum / time_cnt) if time_cnt else 0, 1),
            "total_talk_time_seconds": time_sum,
            "total_talk_time": format_call_duration_hms(time_sum),
            "screen_time_seconds": screen_time_sec,
            "screen_time": format_call_duration_hms(screen_time_sec),
            "total_time_seconds": total_time_sec,
            "total_time": format_call_duration_hms(total_time_sec),
        })
        
        attendance_list.append({
            "email": email,
            "present_days": att_info["present_days"],
            "absent_days": att_info["absent_days"],
            "total_duty_days": att_info["total_duty_days"],
            "attendance_pct": att_info["attendance_pct"],
            "total_working_time": format_call_duration_hms(total_time_sec),
            "total_working_seconds": total_time_sec,
            "status": att_info.get("status", "Needs Improvement")
        })
        
        appr = tc_orders_approved[email]
        pend = tc_orders_pending[email]
        rej = tc_orders_rejected[email]
        orders_list.append({
            "email": email,
            "total_orders": ords,
            "approved": appr,
            "pending": pend,
            "rejected": rej,
            "approval_rate": round((appr / ords * 100) if ords else 0, 1)
        })

    # Calculate Assignment Analytics
    assigned_status_counts = {"completed": 0, "pending": 0, "skipped": 0, "unknown": 0}
    assigned_mode_counts = {"auto": 0, "historical_affinity": 0, "location": 0, "manual": 0, "other": 0}
    total_assigned = len(assignments)

    for assign in assignments:
        status = (assign.get("status") or "").strip().lower()
        if status == "called":
            assigned_status_counts["completed"] += 1
        elif status == "pending":
            assigned_status_counts["pending"] += 1
        elif status == "skipped":
            assigned_status_counts["skipped"] += 1
        else:
            assigned_status_counts["unknown"] += 1

        reason = (assign.get("reason") or "").strip().lower()
        if reason == "auto-assigned":
            assigned_mode_counts["auto"] += 1
        elif reason == "historical affinity":
            assigned_mode_counts["historical_affinity"] += 1
        elif reason == "location assignment":
            assigned_mode_counts["location"] += 1
        elif reason == "adhoc call":
            assigned_mode_counts["manual"] += 1
        else:
            assigned_mode_counts["other"] += 1

    assignment_analytics = {
        "total_assigned": total_assigned,
        "completed": assigned_status_counts["completed"],
        "completed_pct": round((assigned_status_counts["completed"] / total_assigned * 100) if total_assigned else 0, 1),
        "pending": assigned_status_counts["pending"],
        "pending_pct": round((assigned_status_counts["pending"] / total_assigned * 100) if total_assigned else 0, 1),
        "skipped": assigned_status_counts["skipped"],
        "skipped_pct": round((assigned_status_counts["skipped"] / total_assigned * 100) if total_assigned else 0, 1),
        "unknown": assigned_status_counts["unknown"],
        "unknown_pct": round((assigned_status_counts["unknown"] / total_assigned * 100) if total_assigned else 0, 1),
        "assignment_modes": {
            mode: {
                "count": count,
                "pct": round((count / total_assigned * 100) if total_assigned else 0, 1)
            } for mode, count in assigned_mode_counts.items()
        }
    }

    t_end = time.perf_counter()
    logger.info(f"[PERF] Total dashboard ....... {t_end - t_start:.2f}s")
    logger.info("[PERF] Database Queries (Dashboard):\n" + "\n".join([f"{k:.<22} {v}" for k, v in q_counts.items()]))

    performance_list.sort(key=lambda x: x["calls"], reverse=True)
    
    response_data = {
        "summary": summary,
        "call_outcomes": call_outcomes_list,
        "performance": performance_list,
        "attendance": sorted(attendance_list, key=lambda x: x["present_days"], reverse=True),
        "attendance_summary_metrics": att_results,
        "orders": sorted(orders_list, key=lambda x: x["total_orders"], reverse=True),
        "district_breakdown": district_breakdown,
        "village_breakdown": village_breakdown,
        "assignment_analytics": assignment_analytics
    }
    return response_data

def prepare_performance_export(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    telecaller_email: Optional[str] = None,
    order_status: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None,
    role: Optional[str] = None,
    include_screen_time: bool = True,
):
    dashboard_data = get_telecaller_dashboard(db, start_date, end_date, telecaller_email, order_status, allowed_emails=allowed_emails)
    performance = dashboard_data.get("performance", [])
    summary = dashboard_data.get("summary", {})

    role_clean = (role or "").strip().lower().replace(" ", "_")
    is_sales_manager = role_clean == "sales_manager"

    summary_cards = [
        {"label": "Total Calls", "value": str(summary.get("total_calls", 0))},
        {"label": "Connected Calls", "value": str(summary.get("connected_calls", 0)), "subLabel": f"{summary.get('connected_pct', 0)}%"},
        {"label": "Total Talk Time", "value": summary.get("total_call_duration", "0s")},
    ]
    if include_screen_time:
        summary_cards.append({"label": "Total Screen Time", "value": summary.get("total_screen_duration", "0s")})
    summary_cards.extend([
        {"label": "Total Working Time", "value": summary.get("total_working_duration", "0s")},
        {"label": "Average Call Duration", "value": summary.get("avg_duration", "0s")},
        {"label": "Sales Managers Present" if is_sales_manager else "Present Users", "value": str(summary.get("present_telecallers", 0)), "subLabel": f"Out of {summary.get('total_telecallers', 0)} total"},
        {"label": "Orders Generated", "value": str(summary.get("total_orders", 0)), "subLabel": f"{summary.get('conversion_rate', 0)}% Conv."},
        {"label": "Approved Orders", "value": str(summary.get("approved_orders", 0))},
        {"label": "Rejected Orders", "value": str(summary.get("rejected_orders", 0))},
    ])

    if is_sales_manager:
        headers = ["Rank", "Name", "Calls", "Attendance %"]
    else:
        headers = ["Rank", "Name", "Calls", "Connected %", "Orders", "Attendance %"]
    if include_screen_time:
        headers.append("Screen Time")
    headers.extend(["Total Talk Time", "Total Working Time"])

    rows = []
    for i, row in enumerate(performance):
        if is_sales_manager:
            entry = [
                i + 1,
                extract_name_from_email(row.get("email", "")),
                row.get("calls", 0),
                f"{row.get('attendance_pct', 0)}%",
            ]
        else:
            entry = [
                i + 1,
                extract_name_from_email(row.get("email", "")),
                row.get("calls", 0),
                f"{row.get('connected_pct', 0)}%",
                row.get("orders", 0),
                f"{row.get('attendance_pct', 0)}%",
            ]
        if include_screen_time:
            entry.append(row.get("screen_time", "0s"))
        entry.extend([
            row.get("total_talk_time", "0s"),
            row.get("total_time", "0s"),
        ])
        rows.append(entry)

    return headers, rows, summary_cards

def _parse_dt_to_ist(dt_val: Any) -> Optional[datetime]:
    """Parse an ISO timestamp string or datetime into an IST-aware datetime."""
    if not dt_val:
        return None
    if isinstance(dt_val, datetime):
        dt = dt_val
    else:
        dt_str = str(dt_val).strip()
        if not dt_str:
            return None
        clean_str = dt_str.replace("Z", "+00:00")
        try:
            dt = datetime.fromisoformat(clean_str)
        except ValueError:
            import re
            clean_str = re.sub(r"\.(\d+)", lambda m: "." + m.group(1).ljust(6, "0")[:6], clean_str)
            try:
                dt = datetime.fromisoformat(clean_str)
            except Exception:
                return None
        except Exception:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST)


def _build_date_range(start_date: str, end_date: str) -> List[str]:
    """Generate inclusive chronological list of YYYY-MM-DD dates from start_date to end_date."""
    try:
        s_dt = datetime.strptime(start_date.strip(), "%Y-%m-%d").date()
        e_dt = datetime.strptime(end_date.strip(), "%Y-%m-%d").date()
        if s_dt > e_dt:
            s_dt, e_dt = e_dt, s_dt
        num_days = (e_dt - s_dt).days + 1
        return [(s_dt + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(num_days)]
    except Exception:
        return []


def build_daily_attendance_data(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    telecaller_email: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None,
    role: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Build day-by-day attendance records for every calendar day from start_date to end_date.
    Includes Working Hours (call_logs duration), First Login Time, Last Logout Time,
    and full-row 'Absent' state when a user has 0 min working time and no login/session for the day.
    """
    all_dates = _build_date_range(start_date, end_date)
    if not all_dates:
        return {
            "rows": [],
            "total_days": 0,
            "total_users": 0,
            "present_entries": 0,
            "absent_entries": 0,
            "overall_attendance_pct": 0.0,
            "total_working_seconds": 0,
            "total_working_duration": "0s",
        }

    eff_start = all_dates[0]
    eff_end = all_dates[-1]
    next_day = get_next_day_str(eff_end)
    start_bound = f"{eff_start}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"

    selected_email = (
        normalize_email(telecaller_email)
        if telecaller_email and telecaller_email.lower() != "all"
        else None
    )

    # 1. Fetch call logs (working hours = collective call duration + form submit timestamps)
    cl_query = (
        db.table("call_logs")
        .select("user_email, called_at, time_taken")
        .gte("called_at", start_bound)
        .lt("called_at", end_bound)
    )
    if selected_email:
        cl_query = cl_query.ilike("user_email", selected_email)
    call_logs = filter_by_allowed_emails(fetch_all_paginated(cl_query), "user_email", allowed_emails)

    # 2. Fetch calling_assignments.call_started_at in IST window (Call button click timestamps)
    ca_query = (
        db.table("calling_assignments")
        .select("user_email, call_started_at")
        .gte("call_started_at", start_bound)
        .lt("call_started_at", end_bound)
    )
    if selected_email:
        ca_query = ca_query.ilike("user_email", selected_email)
    assignment_starts: List[Dict[str, Any]] = []
    try:
        assignment_starts = filter_by_allowed_emails(fetch_all_paginated(ca_query), "user_email", allowed_emails)
    except Exception as e:
        logger.warning(f"Error fetching calling_assignments.call_started_at for attendance: {e}")

    # 3. Fetch CALL_START & website activity logs (LOGIN, LOGOUT, CREATE, UPDATE, DELETE, etc.) in UTC equivalent of IST window
    start_ist_dt = datetime.strptime(eff_start, "%Y-%m-%d").replace(tzinfo=IST)
    end_ist_dt = datetime.strptime(next_day, "%Y-%m-%d").replace(tzinfo=IST)
    utc_start = start_ist_dt.astimezone(timezone.utc).replace(tzinfo=None).isoformat()
    utc_end = end_ist_dt.astimezone(timezone.utc).replace(tzinfo=None).isoformat()

    act_query = (
        db.table("activity_logs")
        .select("user_email, action_type, created_at")
        .neq("action_type", "CALL")
        .gte("created_at", utc_start)
        .lt("created_at", utc_end)
    )
    if selected_email:
        act_query = act_query.ilike("user_email", selected_email)
    activity_logs: List[Dict[str, Any]] = []
    try:
        activity_logs = filter_by_allowed_emails(fetch_all_paginated(act_query), "user_email", allowed_emails)
    except Exception as e:
        logger.warning(f"Error fetching activity_logs for attendance: {e}")

    # 3b. Fetch user_sessions so opening the website (even with 0 calls) counts as Present
    sess_query = (
        db.table("user_sessions")
        .select("user_email, session_date, total_seconds, last_heartbeat")
        .gte("session_date", eff_start)
        .lt("session_date", next_day)
    )
    if selected_email:
        sess_query = sess_query.ilike("user_email", selected_email)
    sessions_data: List[Dict[str, Any]] = []
    try:
        sessions_data = filter_by_allowed_emails(fetch_all_paginated(sess_query), "user_email", allowed_emails)
    except Exception as e:
        logger.warning(f"Error fetching user_sessions for attendance: {e}")

    # 4. Resolve reporting user set & human display names from app_users
    users_name_map: Dict[str, str] = {}
    try:
        users_res = db.table("app_users").select("email, name").execute()
        for u in (users_res.data or []):
            em = normalize_email(u.get("email"))
            if em:
                users_name_map[em] = (u.get("name") or "").strip()
    except Exception as e:
        logger.warning(f"Failed to fetch app_users names for attendance: {e}")

    extra_emails = (
        {normalize_email(c.get("user_email")) for c in call_logs if c.get("user_email")}
        | {normalize_email(ca.get("user_email")) for ca in assignment_starts if ca.get("user_email")}
        | {normalize_email(a.get("user_email")) for a in activity_logs if a.get("user_email")}
        | {normalize_email(s.get("user_email")) for s in sessions_data if s.get("user_email")}
    )
    target_emails = resolve_reporting_user_emails(
        db, allowed_emails, selected_email=selected_email, extra_emails=extra_emails
    )

    display_names: Dict[str, str] = {}
    for email in target_emails:
        raw_name = users_name_map.get(email, "")
        display_names[email] = raw_name if (raw_name and "@" not in raw_name) else extract_name_from_email(email)

    sorted_emails = sorted(target_emails, key=lambda e: (display_names[e].lower(), e))
    date_set = set(all_dates)

    # 5. Bucket working hours, call-button clicks (start), form-submit timestamps (logout), and website presence
    working_sec_map: Dict[tuple, int] = defaultdict(int)
    call_start_times_map: Dict[tuple, List[datetime]] = defaultdict(list)
    submit_times_map: Dict[tuple, List[datetime]] = defaultdict(list)
    site_open_keys: Set[tuple] = set()
    session_sec_map: Dict[tuple, int] = defaultdict(int)

    for log in call_logs:
        email = normalize_email(log.get("user_email"))
        sub_ist = _parse_dt_to_ist(log.get("called_at"))
        if not email or not sub_ist:
            continue
        d_str = sub_ist.strftime("%Y-%m-%d")
        if d_str not in date_set:
            continue
        site_open_keys.add((email, d_str))
        dur = cap_call_duration(log.get("time_taken"))
        working_sec_map[(email, d_str)] += dur
        submit_times_map[(email, d_str)].append(sub_ist)

        # Reconstruct call button click timestamp from capped duration (<= 15m)
        if dur > 0:
            reconstructed_start = sub_ist - timedelta(seconds=dur)
            if reconstructed_start.strftime("%Y-%m-%d") == d_str:
                call_start_times_map[(email, d_str)].append(reconstructed_start)

    for ca in assignment_starts:
        email = normalize_email(ca.get("user_email"))
        st_ist = _parse_dt_to_ist(ca.get("call_started_at"))
        if not email or not st_ist:
            continue
        d_str = st_ist.strftime("%Y-%m-%d")
        if d_str in date_set:
            site_open_keys.add((email, d_str))
            call_start_times_map[(email, d_str)].append(st_ist)

    for act in activity_logs:
        email = normalize_email(act.get("user_email"))
        st_ist = _parse_dt_to_ist(act.get("created_at"))
        if not email or not st_ist:
            continue
        d_str = st_ist.strftime("%Y-%m-%d")
        if d_str not in date_set:
            continue
        site_open_keys.add((email, d_str))
        action = (act.get("action_type") or "").strip().upper()
        if action == "CALL_START":
            call_start_times_map[(email, d_str)].append(st_ist)

    for s_row in sessions_data:
        email = normalize_email(s_row.get("user_email"))
        d_str = parse_to_ist_date(s_row.get("session_date"))
        if not email or d_str not in date_set:
            continue
        site_open_keys.add((email, d_str))
        try:
            session_sec_map[(email, d_str)] += max(int(round(float(s_row.get("total_seconds") or 0))), 0)
        except Exception:
            pass

    # 6. Build row for every calendar day (start_date -> end_date) and user
    daily_rows: List[Dict[str, Any]] = []
    present_entries = 0
    absent_entries = 0
    total_working_seconds = 0

    for d_str in all_dates:
        for email in sorted_emails:
            key = (email, d_str)
            work_sec = working_sec_map.get(key, 0)
            starts = list(call_start_times_map.get(key, []))
            submits = submit_times_map.get(key, [])
            if submits:
                # Never let a later call's start override an earlier un-timed call submit
                starts.append(min(submits))

            first_call_dt = min(starts) if starts else None
            last_submit_dt = max(submits) if submits else None

            opened_website = key in site_open_keys
            has_calls = (work_sec > 0 or first_call_dt is not None or last_submit_dt is not None)

            # Absent only when they neither opened the website nor made/started any call
            is_absent = (not opened_website and not has_calls)

            if is_absent:
                absent_entries += 1
                daily_rows.append({
                    "date": d_str,
                    "email": email,
                    "name": display_names[email],
                    "first_login": "Absent",
                    "last_logout": "Absent",
                    "working_hours": "Absent",
                    "working_seconds": 0,
                    "screen_seconds": 0,
                    "status": "Absent",
                    "is_absent": True,
                })
            else:
                present_entries += 1
                total_working_seconds += work_sec
                if has_calls:
                    first_str = first_call_dt.strftime("%I:%M:%S %p") if first_call_dt else "No Call"
                    last_str = last_submit_dt.strftime("%I:%M:%S %p") if last_submit_dt else "Pending Submit"
                else:
                    first_str = "No Call"
                    last_str = "No Call"
                daily_rows.append({
                    "date": d_str,
                    "email": email,
                    "name": display_names[email],
                    "first_login": first_str,
                    "last_logout": last_str,
                    "working_hours": format_call_duration_hms(work_sec),
                    "working_seconds": work_sec,
                    "screen_seconds": session_sec_map.get(key, 0),
                    "status": "Present",
                    "is_absent": False,
                })

    total_records = len(daily_rows)
    overall_att_pct = round((present_entries / total_records) * 100, 1) if total_records > 0 else 0.0

    return {
        "rows": daily_rows,
        "total_days": len(all_dates),
        "total_users": len(sorted_emails),
        "present_entries": present_entries,
        "absent_entries": absent_entries,
        "overall_attendance_pct": overall_att_pct,
        "total_working_seconds": total_working_seconds,
        "total_working_duration": format_call_duration_hms(total_working_seconds),
    }


def prepare_attendance_export(db: SupabaseClient, start_date: str, end_date: str, telecaller_email: Optional[str] = None, order_status: Optional[str] = None, allowed_emails: Optional[Set[str]] = None, role: Optional[str] = None):
    daily_data = build_daily_attendance_data(
        db,
        start_date,
        end_date,
        telecaller_email=telecaller_email,
        allowed_emails=allowed_emails,
        role=role,
    )
    daily_rows = daily_data["rows"]
    total_days = daily_data["total_days"]
    total_users = daily_data["total_users"]
    present_entries = daily_data["present_entries"]
    absent_entries = daily_data["absent_entries"]
    overall_att_pct = daily_data["overall_attendance_pct"]
    total_working_duration = daily_data["total_working_duration"]

    is_single_user = total_users == 1
    summary_cards = [
        {"label": "Total Users" if not is_single_user else "User", "value": daily_rows[0]["name"] if is_single_user and daily_rows else str(total_users)},
        {"label": "Total Days", "value": str(total_days)},
        {"label": "Present Days" if is_single_user else "Present Entries", "value": str(present_entries)},
        {"label": "Absent Days" if is_single_user else "Absent Entries", "value": str(absent_entries)},
        {"label": "Attendance %", "value": f"{overall_att_pct}%"},
        {"label": "Total Working Hours", "value": total_working_duration},
    ]

    if is_single_user and daily_rows:
        summary_paragraph = (
            f"Day-by-day working attendance report (first call click to last form submit) for {daily_rows[0]['name']} from {start_date} to {end_date} ({total_days} days). "
            f"Recorded {present_entries} Present day(s) and {absent_entries} Absent day(s) ({overall_att_pct}% attendance), "
            f"with {total_working_duration} total working call hours."
        )
    else:
        summary_paragraph = (
            f"Day-by-day working attendance report (first call click to last form submit) from {start_date} to {end_date} ({total_days} calendar days) across {total_users} monitored users "
            f"({len(daily_rows)} total records). Recorded {present_entries} Present and {absent_entries} Absent entries "
            f"({overall_att_pct}% overall attendance), with {total_working_duration} total working call hours."
        )

    headers = ["Date", "Name", "First Call Login Time", "Last Submit Logout Time", "Working Hours", "Status"]
    rows = []
    for r in daily_rows:
        rows.append([
            r["date"],
            r["name"],
            r["first_login"],
            r["last_logout"],
            r["working_hours"],
            r["status"],
        ])

    return headers, rows, summary_cards, summary_paragraph

def prepare_call_logs_export(db: SupabaseClient, start_date: str, end_date: str, telecaller_email: Optional[str] = None, order_status: Optional[str] = None, allowed_emails: Optional[Set[str]] = None, role: Optional[str] = None):
    next_day = get_next_day_str(end_date)
    start_bound = f"{start_date}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"
    query = db.table("call_logs").select("called_at, user_email, customer_id, call_outcome, time_taken, notes").gte("called_at", start_bound).lt("called_at", end_bound)
    if telecaller_email and telecaller_email.lower() != "all":
        query = query.ilike("user_email", telecaller_email.strip())
    
    call_logs = fetch_all_paginated(query)
    call_logs = filter_by_allowed_emails(call_logs, "user_email", allowed_emails)
    
    # Fetch customers separately to prevent PostgREST relationship errors
    customer_ids = list({log.get("customer_id") for log in call_logs if log.get("customer_id")})
    customers_map = {}
    if customer_ids:
        try:
            cust_res = db.table("customers").select("customer_id, name").in_("customer_id", customer_ids).execute()
            customers_map = {c["customer_id"]: c.get("name") for c in (cust_res.data or []) if c.get("customer_id")}
        except Exception as e:
            logger.warning(f"Failed to fetch customer names for call logs export: {e}")

    headers = ["Date", "Time", "Name", "Customer", "Outcome", "Duration", "Notes"]
    rows = []
    for log in call_logs:
        called_at = log.get("called_at", "")
        ist_date = parse_to_ist_date(called_at)
        time_part = ""
        if called_at:
            try:
                clean_str = str(called_at).strip().replace("Z", "+00:00")
                dt = datetime.fromisoformat(clean_str)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                time_part = dt.astimezone(IST).strftime("%H:%M:%S")
            except Exception:
                dt_parts = str(called_at).split("T")
                time_part = dt_parts[1][:8] if len(dt_parts) > 1 else ""
        
        cid = log.get("customer_id")
        customer_name = customers_map.get(cid) or cid or "N/A"
        
        rows.append([
            ist_date,
            time_part,
            extract_name_from_email(log.get("user_email", "")),
            customer_name,
            log.get("call_outcome", "") or "",
            format_duration_str(cap_call_duration(log.get("time_taken"))),
            log.get("notes", "") or ""
        ])
    return headers, rows, None


def prepare_work_hour_export(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    telecaller_email: Optional[str] = None,
    order_status: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None,
    role: Optional[str] = None,
):
    """
    Build per-call Work Hour Report between start_date and end_date (IST).
    Each call log row includes Number, Date, (Name if multi-user), Call In (start),
    Call Out (form submit end), Total Time of that call, and running Cumulative Total Time.
    KPI card reports Total Working Time across all calls in the filtered period.
    """
    next_day = get_next_day_str(end_date)
    start_bound = f"{start_date}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"

    selected_email = (
        normalize_email(telecaller_email)
        if telecaller_email and telecaller_email.lower() != "all"
        else None
    )

    query = (
        db.table("call_logs")
        .select("log_id, assignment_id, user_email, customer_id, called_at, time_taken")
        .gte("called_at", start_bound)
        .lt("called_at", end_bound)
    )
    if selected_email:
        query = query.ilike("user_email", selected_email)

    call_logs = filter_by_allowed_emails(fetch_all_paginated(query), "user_email", allowed_emails)

    # Resolve user display names from app_users
    users_name_map: Dict[str, str] = {}
    try:
        users_res = db.table("app_users").select("email, name").execute()
        for u in (users_res.data or []):
            em = normalize_email(u.get("email"))
            if em:
                users_name_map[em] = (u.get("name") or "").strip()
    except Exception as e:
        logger.warning(f"Failed to fetch app_users names for work hour export: {e}")

    # Optional fallback lookup of CALL_START events for logs where time_taken is null
    null_dur_logs = [l for l in call_logs if l.get("time_taken") is None]
    call_starts_by_user: Dict[str, List[tuple]] = defaultdict(list)
    if null_dur_logs:
        try:
            s_ist = datetime.strptime(start_date.strip(), "%Y-%m-%d").replace(tzinfo=IST)
            e_ist = datetime.strptime(next_day.strip(), "%Y-%m-%d").replace(tzinfo=IST)
            utc_start = s_ist.astimezone(timezone.utc).replace(tzinfo=None).isoformat()
            utc_end = e_ist.astimezone(timezone.utc).replace(tzinfo=None).isoformat()
            cs_query = (
                db.table("activity_logs")
                .select("user_email, entity_id, created_at")
                .eq("action_type", "CALL_START")
                .gte("created_at", utc_start)
                .lt("created_at", utc_end)
            )
            if selected_email:
                cs_query = cs_query.ilike("user_email", selected_email)
            for act in filter_by_allowed_emails(fetch_all_paginated(cs_query), "user_email", allowed_emails):
                em = normalize_email(act.get("user_email"))
                dt_ist = _parse_dt_to_ist(act.get("created_at"))
                if em and dt_ist:
                    call_starts_by_user[em].append((dt_ist, act.get("entity_id")))
        except Exception as e:
            logger.warning(f"Failed to fetch CALL_START fallback for work hour export: {e}")

    # Sort calls chronologically by form submit time (called_at)
    parsed_calls = []
    for log in call_logs:
        call_out_ist = _parse_dt_to_ist(log.get("called_at"))
        if not call_out_ist:
            continue
        parsed_calls.append((call_out_ist, log))
    parsed_calls.sort(key=lambda item: (item[0], item[1].get("log_id") or 0))

    include_name_col = selected_email is None
    if include_name_col:
        headers = ["Number", "Date", "Name", "Call In", "Call Out", "Total Time", "Cumulative Total Time"]
    else:
        headers = ["Number", "Date", "Call In", "Call Out", "Total Time", "Cumulative Total Time"]

    rows: List[List[Any]] = []
    cumulative_seconds = 0
    active_users: Set[str] = set()

    for idx, (call_out_ist, log) in enumerate(parsed_calls, start=1):
        email = normalize_email(log.get("user_email"))
        if email:
            active_users.add(email)
        raw_name = users_name_map.get(email, "")
        user_display = raw_name if (raw_name and "@" not in raw_name) else extract_name_from_email(email)

        raw_dur = log.get("time_taken")
        if raw_dur is not None:
            dur_sec = cap_call_duration(raw_dur)
        else:
            dur_sec = 0
            # Try recovering from matching CALL_START within the same day (<= 12h, capped at 15m)
            cands = [
                st for st, eid in call_starts_by_user.get(email, [])
                if st <= call_out_ist
                and st.date() == call_out_ist.date()
                and (call_out_ist - st).total_seconds() <= 43200
                and (eid is None or eid in (log.get("assignment_id"), log.get("customer_id")))
            ]
            if cands:
                dur_sec = cap_call_duration((call_out_ist - max(cands)).total_seconds())

        call_in_ist = call_out_ist - timedelta(seconds=dur_sec)
        date_str = call_out_ist.strftime("%Y-%m-%d")
        if call_in_ist.date() == call_out_ist.date():
            call_in_str = call_in_ist.strftime("%I:%M:%S %p")
        else:
            call_in_str = call_in_ist.strftime("%Y-%m-%d %I:%M:%S %p")
        call_out_str = call_out_ist.strftime("%I:%M:%S %p")

        cumulative_seconds += dur_sec
        total_time_str = format_call_duration_hms(dur_sec)
        cumulative_str = format_call_duration_hms(cumulative_seconds)

        if include_name_col:
            rows.append([idx, date_str, user_display, call_in_str, call_out_str, total_time_str, cumulative_str])
        else:
            rows.append([idx, date_str, call_in_str, call_out_str, total_time_str, cumulative_str])

    total_working_str = format_call_duration_hms(cumulative_seconds)
    single_user_display = ""
    if selected_email:
        raw_sel = users_name_map.get(selected_email, "")
        single_user_display = raw_sel if (raw_sel and "@" not in raw_sel) else extract_name_from_email(selected_email)

    summary_cards = [
        {"label": "Total Working Time", "value": total_working_str},
        {"label": "Total Calls", "value": str(len(rows))},
        {
            "label": "User" if selected_email else "Active Users",
            "value": single_user_display if selected_email else str(len(active_users)),
        },
        {"label": "Period", "value": f"{start_date} to {end_date}"},
    ]

    summary_paragraph = (
        f"Detailed per-call Work Hour Report from {start_date} to {end_date}"
        + (f" for {single_user_display}" if selected_email else f" across {len(active_users)} active users")
        + f". Recorded {len(rows)} logged call(s) with a cumulative Total Working Time of {total_working_str}."
    )

    return headers, rows, summary_cards, summary_paragraph

def prepare_notes_export(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    telecaller_email: Optional[str] = None,
    order_status: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None,
    role: Optional[str] = None,
    district: Optional[str] = None,
    village: Optional[str] = None,
):
    next_day = get_next_day_str(end_date)
    start_bound = f"{start_date}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"
    query = db.table("call_logs").select("called_at, user_email, customer_id, call_outcome, notes").gte("called_at", start_bound).lt("called_at", end_bound)
    if telecaller_email and telecaller_email.lower() != "all":
        query = query.ilike("user_email", telecaller_email.strip())
    
    call_logs = fetch_all_paginated(query)
    
    # 1. Apply role filtering
    call_logs = filter_by_allowed_emails(call_logs, "user_email", allowed_emails)
    
    # 2. Filter empty and whitespace-only notes
    non_empty_logs = []
    for log in call_logs:
        notes = log.get("notes")
        if (notes or "").strip():
            non_empty_logs.append(log)
            
    call_logs = non_empty_logs
    
    # 3. Batch resolve customers
    customer_ids = list({log.get("customer_id") for log in call_logs if log.get("customer_id")})
    customers_map = {}
    if customer_ids:
        try:
            for i in range(0, len(customer_ids), 100):
                chunk = customer_ids[i : i + 100]
                cust_res = db.table("customers").select("customer_id, name, district, village").in_("customer_id", chunk).execute()
                for c in (cust_res.data or []):
                    if c.get("customer_id"):
                        customers_map[c["customer_id"]] = c
        except Exception as e:
            logger.warning(f"Failed to fetch customer names for notes export: {e}")
            
    # 4. & 5. Apply district and village filters and build rows
    headers = ["Date", "Customer", "District", "Village", "User", "Call Outcome", "Notes"]
    rows = []
    
    district_filter = district.strip().lower() if district and district.lower() != "all" else None
    village_filter = village.strip().lower() if village and village.lower() != "all" else None
    
    for log in call_logs:
        cid = log.get("customer_id")
        cust = customers_map.get(cid) or {}
        
        c_dist = cust.get("district") or ""
        c_vill = cust.get("village") or ""
        
        if district_filter and c_dist.strip().lower() != district_filter:
            continue
        if village_filter and c_vill.strip().lower() != village_filter:
            continue
            
        called_at = log.get("called_at", "")
        date_part = parse_to_ist_date(called_at) if called_at else ""
        
        customer_name = cust.get("name") or cid or "N/A"
        
        rows.append([
            date_part,
            customer_name,
            c_dist,
            c_vill,
            extract_name_from_email(log.get("user_email", "")),
            (log.get("call_outcome", "") or "").title().replace("_", " "),
            log.get("notes", "").strip()
        ])
        
    summary_cards = [
        {"label": "Total Notes", "value": str(len(rows))},
        {"label": "District(s)", "value": district if district and district.lower() != "all" else "All"},
        {"label": "Village(s)", "value": village if village and village.lower() != "all" else "All"},
        {"label": "Reporting Period", "value": f"{start_date} to {end_date}"}
    ]
        
    return headers, rows, summary_cards, None

def prepare_orders_export(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    telecaller_email: Optional[str] = None,
    order_status: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None,
    role: Optional[str] = None,
    single_user: bool = False,
):
    next_day = get_next_day_str(end_date)
    start_bound = f"{start_date}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"
    query = db.table("telecaller_orders").select("*").gte("created_at", start_bound).lt("created_at", end_bound)
    if telecaller_email and telecaller_email.lower() != "all":
        query = query.ilike("telecaller_email", telecaller_email.strip())
    if order_status and order_status.lower() != "all":
        query = query.eq("status", order_status)
    
    orders = fetch_all_paginated(query)
    orders = filter_by_allowed_emails(orders, "telecaller_email", allowed_emails)
    
    # Batch resolve customer details
    customer_ids = list({ord.get("customer_id") for ord in orders if ord.get("customer_id")})
    customers_map = {}
    if customer_ids:
        try:
            for i in range(0, len(customer_ids), 100):
                chunk = customer_ids[i : i + 100]
                cust_res = db.table("customers").select("customer_id, name, village").in_("customer_id", chunk).execute()
                for c in (cust_res.data or []):
                    if c.get("customer_id"):
                        customers_map[c["customer_id"]] = c
        except Exception as e:
            logger.warning(f"Failed to fetch customer details for orders export: {e}")

    # Batch resolve user display names once
    users_map = {}
    try:
        users_res = db.table("app_users").select("email, name").execute()
        users_map = {normalize_email(u["email"]): u.get("name") for u in (users_res.data or []) if u.get("email")}
    except Exception as e:
        logger.warning(f"Failed to fetch app_users for orders export: {e}")

    # Batch resolve product names once as fallback when an item omits product_name
    products_map = {}
    try:
        prod_res = db.table("products").select("product_id, product_name").execute()
        products_map = {
            str(p["product_id"]): p.get("product_name")
            for p in (prod_res.data or [])
            if p.get("product_id") is not None and p.get("product_name")
        }
    except Exception as e:
        logger.warning(f"Failed to fetch products for orders export: {e}")

    approved_cnt = sum(1 for o in orders if (o.get("status") or "").strip().lower() in ("approved", "accepted"))
    rejected_cnt = sum(1 for o in orders if (o.get("status") or "").strip().lower() == "rejected")
    unconfirmed_cnt = len(orders) - (approved_cnt + rejected_cnt)

    summary_cards = [
        {"label": "Total Orders", "value": str(len(orders))},
        {"label": "Approved Orders", "value": str(approved_cnt)},
        {"label": "Rejected Orders", "value": str(rejected_cnt)},
        {"label": "Unconfirmed Orders", "value": str(unconfirmed_cnt)},
    ]

    if single_user:
        headers = ["Date", "Customer", "Village", "Status", "Total Items", "Products", "Notes"]
    else:
        headers = ["Date", "Name", "Customer", "Village", "Status", "Total Items", "Products", "Notes"]

    rows = []
    import json
    for order in orders:
        created_at = order.get("created_at", "")
        created_date = parse_to_ist_date(created_at) if created_at else ""
        
        email = normalize_email(order.get("telecaller_email", ""))
        user_name = users_map.get(email) or extract_name_from_email(email) or email
        
        cid = order.get("customer_id")
        cust_info = customers_map.get(cid, {}) if cid else {}
        customer_name = order.get("customer_name") or cust_info.get("name") or cid or "N/A"
        customer_village = order.get("customer_village") or cust_info.get("village") or "N/A"
        
        products_raw = order.get("products_json") or "[]"
        total_items = 0
        try:
            products_list = json.loads(products_raw) if isinstance(products_raw, str) else products_raw
            formatted_prods = []
            if isinstance(products_list, list):
                for p in products_list:
                    if isinstance(p, dict):
                        qty_raw = p.get("quantity", 1)
                        try:
                            qty_num = float(qty_raw)
                            qty = int(qty_num) if qty_num.is_integer() else qty_num
                        except (TypeError, ValueError):
                            qty = 1
                        total_items += qty
                        pid = p.get("product_id")
                        prod_name = (
                            p.get("product_name")
                            or p.get("name")
                            or (products_map.get(str(pid)) if pid is not None else None)
                            or "Item"
                        )
                        prod_name = str(prod_name).strip() or "Item"
                        formatted_prods.append(f"{prod_name} (x{qty})")
                    else:
                        formatted_prods.append(str(p))
                products_str = ", ".join(formatted_prods)
            else:
                products_str = str(products_raw)
        except Exception:
            products_str = str(products_raw)

        if single_user:
            rows.append([
                created_date,
                customer_name,
                customer_village,
                (order.get("status") or "").upper(),
                total_items,
                products_str,
                order.get("notes", "") or ""
            ])
        else:
            rows.append([
                created_date,
                user_name,
                customer_name,
                customer_village,
                (order.get("status") or "").upper(),
                total_items,
                products_str,
                order.get("notes", "") or ""
            ])

    return headers, rows, summary_cards
    
def prepare_selected_user_orders_export(db: SupabaseClient, start_date: str, end_date: str, telecaller_email: Optional[str] = None, order_status: Optional[str] = None, allowed_emails: Optional[Set[str]] = None, role: Optional[str] = None):
    return prepare_orders_export(db, start_date, end_date, telecaller_email, order_status, allowed_emails=allowed_emails, role=role, single_user=True)


def build_python_telecaller_charts(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    view_by: str = 'daily',
    telecaller_email: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None
) -> Dict[str, Any]:
    """Fallback and role-filtered calculation for telecaller charts."""
    t_start = time.perf_counter()
    q_counts = {"call_logs": 0, "telecaller_orders": 0, "customers": 0, "app_users": 0}

    next_day = get_next_day_str(end_date)
    start_bound = f"{start_date}T00:00:00+05:30"
    end_bound = f"{next_day}T00:00:00+05:30"
    selected_email = normalize_email(telecaller_email) if telecaller_email and telecaller_email.lower() != "all" else None

    cl_query = db.table("call_logs").select("log_id, user_email, customer_id, call_outcome, time_taken, called_at").gte("called_at", start_bound).lt("called_at", end_bound)
    if selected_email:
        cl_query = cl_query.ilike("user_email", selected_email)
    q_counts["call_logs"] += 1
    call_logs = fetch_all_paginated(cl_query)
    call_logs = filter_by_allowed_emails(call_logs, "user_email", allowed_emails)

    ord_query = db.table("telecaller_orders").select("telecaller_email, created_at").gte("created_at", start_bound).lt("created_at", end_bound)
    if selected_email:
        ord_query = ord_query.ilike("telecaller_email", selected_email)
    q_counts["telecaller_orders"] += 1
    orders = fetch_all_paginated(ord_query)
    orders = filter_by_allowed_emails(orders, "telecaller_email", allowed_emails)

    s_query = db.table("user_sessions").select("user_email, session_date, total_seconds").gte("session_date", start_date).lt("session_date", next_day)
    if selected_email:
        s_query = s_query.ilike("user_email", selected_email)
    q_counts["user_sessions"] = 1
    sessions_data = []
    try:
        sessions_data = fetch_all_paginated(s_query)
        sessions_data = filter_by_allowed_emails(sessions_data, "user_email", allowed_emails)
    except Exception as e:
        logger.warning(f"Error fetching user_sessions for charts: {e}")

    # Determine reporting user emails to ensure user_sessions inclusion matches dashboard summary
    call_log_emails = {normalize_email(log.get("user_email")) for log in call_logs if log.get("user_email")}
    reporting_user_emails = resolve_reporting_user_emails(db, allowed_emails, selected_email, extra_emails=call_log_emails)
    
    # Filter sessions to only reporting users (excludes admin sessions when role="all")
    sessions_data = [s for s in sessions_data if normalize_email(s.get("user_email")) in reporting_user_emails]

    def get_period_key(dt_val: Any) -> str:
        if not dt_val:
            return ""
        date_part = parse_to_ist_date(dt_val)
        if not date_part:
            return ""
        try:
            from datetime import datetime
            dt = datetime.strptime(date_part, "%Y-%m-%d")
            if view_by == "weekly":
                return f"{dt.strftime('%Y')}-W{dt.strftime('%W')}"
            elif view_by == "monthly":
                return dt.strftime("%Y-%m")
            return date_part
        except Exception:
            return date_part

    calls_by_period = defaultdict(int)
    outcomes_by_period = defaultdict(lambda: {"connected": 0, "callback": 0, "not_reachable": 0, "wrong_number": 0})
    call_time_by_period = defaultdict(int)
    for log in call_logs:
        period = get_period_key(log.get("called_at", ""))
        if not period:
            continue
        calls_by_period[period] += 1
        call_time_by_period[period] += cap_call_duration(log.get("time_taken"))
        
        outcome = (log.get("call_outcome") or "").lower()
        if "connect" in outcome:
            outcomes_by_period[period]["connected"] += 1
        elif "callback" in outcome:
            outcomes_by_period[period]["callback"] += 1
        elif "reach" in outcome:
            outcomes_by_period[period]["not_reachable"] += 1
        elif "wrong" in outcome:
            outcomes_by_period[period]["wrong_number"] += 1

    screen_time_by_period = defaultdict(int)
    for s_row in sessions_data:
        raw_date = s_row.get("session_date") or s_row.get("created_at") or s_row.get("date")
        period = get_period_key(raw_date)
        if not period:
            continue
        screen_time_by_period[period] += (s_row.get("total_seconds") or 0)

    orders_by_period = defaultdict(int)
    orders_by_tc = defaultdict(int)
    for ord_row in orders:
        period = get_period_key(ord_row.get("created_at", ""))
        if period:
            orders_by_period[period] += 1
        tc = normalize_email(ord_row.get("telecaller_email"))
        if tc:
            orders_by_tc[tc] += 1

    all_periods = sorted(set(calls_by_period.keys()).union(orders_by_period.keys()).union(outcomes_by_period.keys()).union(screen_time_by_period.keys()).union(call_time_by_period.keys()))

    calls_trend = [{"period": p, "calls": calls_by_period[p]} for p in all_periods]
    orders_trend = [{"period": p, "orders": orders_by_period[p]} for p in all_periods]
    outcomes_trend = [
        {
            "period": p,
            "connected": outcomes_by_period[p]["connected"],
            "callback": outcomes_by_period[p]["callback"],
            "not_reachable": outcomes_by_period[p]["not_reachable"],
            "wrong_number": outcomes_by_period[p]["wrong_number"],
        }
        for p in all_periods
    ]

    timing_trend = []
    for p in all_periods:
        st_sec = screen_time_by_period[p]
        ct_sec = call_time_by_period[p]
        tt_sec = st_sec + ct_sec
        timing_trend.append({
            "period": p,
            "screen_time_seconds": st_sec,
            "screen_time_minutes": round(st_sec / 60.0, 1),
            "screen_time_hours": round(st_sec / 3600.0, 2),
            "screen_time_formatted": format_call_duration_hms(st_sec),
            "call_time_seconds": ct_sec,
            "call_time_minutes": round(ct_sec / 60.0, 1),
            "call_time_hours": round(ct_sec / 3600.0, 2),
            "call_time_formatted": format_call_duration_hms(ct_sec),
            "total_time_seconds": tt_sec,
            "total_time_minutes": round(tt_sec / 60.0, 1),
            "total_time_hours": round(tt_sec / 3600.0, 2),
            "total_time_formatted": format_call_duration_hms(tt_sec),
        })

    top_telecallers = [
        {"telecaller_email": tc, "orders_generated": cnt}
        for tc, cnt in sorted(orders_by_tc.items(), key=lambda x: x[1], reverse=True)[:10]
    ]

    valid_logs = [log for log in call_logs if log.get("time_taken") is not None]
    top_5_raw = sorted(valid_logs, key=lambda x: cap_call_duration(x.get("time_taken")), reverse=True)[:5]

    cust_ids = list({log.get("customer_id") for log in top_5_raw if log.get("customer_id")})
    cust_map = {}
    if cust_ids:
        try:
            q_counts["customers"] += 1
            cust_res = db.table("customers").select("customer_id, name").in_("customer_id", cust_ids).execute()
            cust_map = {c["customer_id"]: c.get("name") for c in (cust_res.data or []) if c.get("customer_id")}
        except Exception as e:
            logger.warning(f"Error fetching customer names for longest calls chart: {e}")

    user_emails_set = list({normalize_email(log.get("user_email")) for log in top_5_raw if log.get("user_email")})
    users_map = {}
    if user_emails_set:
        try:
            q_counts["app_users"] += 1
            users_res = db.table("app_users").select("email, name").in_("email", user_emails_set).execute()
            users_map = {normalize_email(u["email"]): u.get("name") for u in (users_res.data or []) if u.get("email")}
        except Exception as e:
            logger.warning(f"Error fetching user names for longest calls chart: {e}")

    longest_calls = []
    for rank, log in enumerate(top_5_raw, 1):
        email = normalize_email(log.get("user_email", ""))
        dur = cap_call_duration(log.get("time_taken"))
        cid = log.get("customer_id")
        
        display_name = users_map.get(email) or extract_name_from_email(email) or email
        customer_name = cust_map.get(cid) or cid or "N/A"
        
        longest_calls.append({
            "rank": rank,
            "log_id": log.get("log_id"),
            "customer_id": cid,
            "user_email": email,
            "user_name": display_name,
            "customer_name": customer_name,
            "call_outcome": (log.get("call_outcome") or "Unknown").title().replace("_", " "),
            "duration_seconds": dur,
            "duration": format_call_duration_hms(dur),
            "called_at": log.get("called_at")
        })

    t_end = time.perf_counter()
    logger.info(f"[PERF] Total charts ....... {t_end - t_start:.2f}s")
    logger.info("[PERF] Database Queries (Charts):\n" + "\n".join([f"{k:.<22} {v}" for k, v in q_counts.items()]))

    return {
        "calls_trend": calls_trend,
        "orders_trend": orders_trend,
        "outcomes_trend": outcomes_trend,
        "top_telecallers": top_telecallers,
        "longest_calls": longest_calls,
        "timing_trend": timing_trend,
    }

def get_telecaller_charts(
    db: SupabaseClient,
    start_date: str,
    end_date: str,
    view_by: str = 'daily',
    telecaller_email: Optional[str] = None,
    allowed_emails: Optional[Set[str]] = None
) -> Dict[str, Any]:
    """
    Fetch aggregated charts data using python aggregation to guarantee consistent email normalization,
    date boundary handling, and timing trend calculations across all roles.
    """
    return build_python_telecaller_charts(db, start_date, end_date, view_by, telecaller_email, allowed_emails)
