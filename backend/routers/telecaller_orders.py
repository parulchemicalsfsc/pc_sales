"""
Telecaller Orders Router
Handles pending orders from telecallers that require sales manager approval.
"""

import json
import logging
from datetime import datetime, timedelta
from typing import Optional, List

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import StreamingResponse
import pytz

from models import TelecallerOrderCreate, TelecallerOrderApprove, TelecallerOrderReject
from pydantic import BaseModel
from supabase_db import SupabaseClient, get_supabase
from rbac_utils import verify_permission
from activity_logger import ActivityLogger

from routers.notifications import create_notification_helper

router = APIRouter()
logger = logging.getLogger("telecaller_orders")


def _fetch_all(db, table, select="*", order_col=None, order_desc=False):
    all_rows = []
    batch = 1000
    offset = 0
    while True:
        q = db.table(table).select(select).range(offset, offset + batch - 1)
        if order_col:
            q = q.order(order_col, desc=order_desc)
        resp = q.execute()
        if not resp.data:
            break
        all_rows.extend(resp.data)
        if len(resp.data) < batch:
            break
        offset += batch
    return all_rows


@router.post("/", dependencies=[Depends(verify_permission("view_calling_list"))])
def create_telecaller_order(
    order: TelecallerOrderCreate,
    db: SupabaseClient = Depends(get_supabase),
    user_email: Optional[str] = Header(None, alias="x-user-email"),
):
    """Telecaller submits a pending order for manager approval."""
    try:
        if user_email:
            user_email = user_email.strip()
        if not user_email:
            raise HTTPException(status_code=401, detail="User email required")

        products_json = json.dumps([p.dict() for p in order.products])

        if order.confirmation_date:
            try:
                datetime.fromisoformat(order.confirmation_date)
            except ValueError:
                raise HTTPException(status_code=400, detail="Invalid confirmation_date format")

        data = {
            "telecaller_email": user_email,
            "customer_type": order.customer_type,
            "customer_id": order.customer_id,
            "customer_name": order.customer_name,
            "customer_mobile": order.customer_mobile,
            "customer_village": order.customer_village,
            "products_json": products_json,
            "confirmation_date": order.confirmation_date,
            "status": "unconfirmed",
            "notes": order.notes,
        }

        result = db.table("telecaller_orders").insert(data).execute()
        if not result.data:
            raise HTTPException(status_code=400, detail="Failed to create telecaller order")

        created = result.data[0]

        created = result.data[0]

        return {"message": "Order submitted for confirmation", "order": created}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error creating telecaller order: {e}")
        raise HTTPException(status_code=500, detail=f"Error creating telecaller order: {str(e)}")


@router.get("/", dependencies=[Depends(verify_permission("view_sales"))])
def get_telecaller_orders(
    status: Optional[str] = None,
    db: SupabaseClient = Depends(get_supabase),
):
    """Get all telecaller orders, optionally filtered by status."""
    try:
        q = db.table("telecaller_orders").select("*").order("created_at", desc=True)
        if status:
            q = q.eq("status", status)
        resp = q.execute()

        orders = resp.data or []

        telecaller_emails = list(set(o.get("telecaller_email", "") for o in orders if o.get("telecaller_email")))

        name_map = {}
        if telecaller_emails:
            try:
                users = _fetch_all(db, "app_users", "email, name")
                name_map = {u["email"]: u.get("name", u["email"]) for u in users if u.get("email")}
            except Exception:
                pass

        ids_by_type = {
            "Sabhasad": set(),
            "Mantri": set(),
            "Doctor": set(),
            "Shopkeeper": set(),
            "Field Officer": set(),
        }
        for o in orders:
            ctype = o.get("customer_type")
            cid = o.get("customer_id")
            if ctype in ids_by_type and cid:
                ids_by_type[ctype].add(cid)
                
        locations_map = {}
        try:
            if ids_by_type["Sabhasad"]:
                res = db.table("customers").select("customer_id, state, district, taluka, village").in_("customer_id", list(ids_by_type["Sabhasad"])).execute()
                for r in (res.data or []):
                    locations_map[("Sabhasad", r["customer_id"])] = r
            if ids_by_type["Mantri"]:
                res = db.table("distributors").select("distributor_id, state, district, taluka, village").in_("distributor_id", list(ids_by_type["Mantri"])).execute()
                for r in (res.data or []):
                    locations_map[("Mantri", r["distributor_id"])] = r
            if ids_by_type["Doctor"]:
                res = db.table("doctors").select("doctor_id, state, district, taluka, village").in_("doctor_id", list(ids_by_type["Doctor"])).execute()
                for r in (res.data or []):
                    locations_map[("Doctor", r["doctor_id"])] = r
            if ids_by_type["Shopkeeper"]:
                res = db.table("shopkeepers").select("shopkeeper_id, state, district, taluka, village").in_("shopkeeper_id", list(ids_by_type["Shopkeeper"])).execute()
                for r in (res.data or []):
                    locations_map[("Shopkeeper", r["shopkeeper_id"])] = r
            if ids_by_type["Field Officer"]:
                res = db.table("field_officers").select("field_officer_id, state, district, taluka, village").in_("field_officer_id", list(ids_by_type["Field Officer"])).execute()
                for r in (res.data or []):
                    locations_map[("Field Officer", r["field_officer_id"])] = r
        except Exception as e:
            logger.error(f"Error fetching locations for orders: {e}")

        for o in orders:
            o["telecaller_name"] = name_map.get(o.get("telecaller_email", ""), o.get("telecaller_email", "Unknown"))
            loc = locations_map.get((o.get("customer_type"), o.get("customer_id")), {})
            o["customer_state"] = loc.get("state")
            o["customer_district"] = loc.get("district")
            o["customer_taluka"] = loc.get("taluka")
            if not o.get("customer_village"):
                o["customer_village"] = loc.get("village")

        return orders
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching telecaller orders: {e}")
        raise HTTPException(status_code=500, detail=f"Error fetching telecaller orders: {str(e)}")


class TelecallerConfirmRequest(BaseModel):
    callback_date: Optional[str] = None
    callback_notes: Optional[str] = None


@router.post("/{order_id}/telecaller-confirm", dependencies=[Depends(verify_permission("view_calling_list"))])
def telecaller_confirm_order(
    order_id: int,
    body: Optional[TelecallerConfirmRequest] = None,
    db: SupabaseClient = Depends(get_supabase),
    user_email: Optional[str] = Header(None, alias="x-user-email"),
):
    """Telecaller confirms the order, sending it to the Sales Manager for approval, with optional scheduled follow-up."""
    try:
        if user_email:
            user_email = user_email.strip()

        order_resp = db.table("telecaller_orders").select("*").eq("order_id", order_id).execute()
        if not order_resp.data:
            raise HTTPException(status_code=404, detail="Order not found")
            
        order = order_resp.data[0]
        if order.get("status") != "unconfirmed":
            raise HTTPException(status_code=400, detail=f"Order is already {order.get('status')}")

        db.table("telecaller_orders").eq("order_id", order_id).update({
            "status": "pending",
            "updated_at": datetime.now().isoformat(),
        }).execute()

        try:
            users = _fetch_all(db, "app_users", "email, role")
            sm_emails = [u["email"] for u in users if u.get("role") == "sales_manager"]
            for sm_email in sm_emails:
                create_notification_helper(
                    db,
                    title="New Telecaller Order Pending",
                    message=f"{order.get('telecaller_email')} submitted an order for {order.get('customer_name')}",
                    notification_type="info",
                    user_email=sm_email,
                    entity_type="telecaller_order",
                    entity_id=order_id,
                )
        except Exception as n_err:
            logger.warning(f"Failed to send notification: {n_err}")

        # If follow-up callback requested upon approval, schedule it in calling_assignments
        if body and body.callback_date:
            try:
                target_email = user_email or order.get("telecaller_email")
                callback_time = body.callback_date[11:16] if len(body.callback_date) >= 16 else ""
                time_prefix = f"[Time: {callback_time}] " if callback_time else ""
                order_note = body.callback_notes or "Post-order follow-up"
                full_notes = f"{time_prefix}[Order #{order_id}] {order_note}".strip()

                cust_type = (order.get("customer_type") or "").strip().lower()
                entity_type = "distributor" if cust_type in ["distributor", "mantri"] else "customer"

                new_assign_row = {
                    "user_email": target_email,
                    "customer_id": order.get("customer_id"),
                    "entity_type": entity_type,
                    "assigned_date": body.callback_date,
                    "status": "Pending",
                    "reason": "Scheduled Callback",
                    "notes": full_notes,
                    "priority": "High",
                }
                new_assign_res = db.table("calling_assignments").insert(new_assign_row).execute()
                new_aid = (new_assign_res.data or [{}])[0].get("assignment_id")

                c_name = order.get("customer_name") or f"Customer #{order.get('customer_id')}"
                create_notification_helper(
                    db,
                    title="📅 Order Follow-Up Scheduled",
                    message=f"Follow-up for Order #{order_id} ({c_name}) scheduled on {body.callback_date}.",
                    notification_type="info",
                    user_email=target_email,
                    entity_type="calling_assignment",
                    entity_id=new_aid,
                    action_url=f"/calling-list?tab=2&open={new_aid}" if new_aid else "/calling-list?tab=2",
                )

                # Check if due today and trigger due notifications
                from routers.notifications import check_and_notify_due_callbacks
                check_and_notify_due_callbacks(db, target_email)
            except Exception as cb_err:
                logger.error(f"Error scheduling follow-up for order {order_id}: {cb_err}")
        
        return {"message": "Order confirmed and sent to Sales Manager"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error confirming telecaller order {order_id}: {e}")
        raise HTTPException(status_code=500, detail=f"Error confirming order: {str(e)}")


@router.get("/pending", dependencies=[Depends(verify_permission("view_sales"))])
def get_pending_telecaller_orders(db: SupabaseClient = Depends(get_supabase)):
    """Get only pending telecaller orders (convenience endpoint)."""
    return get_telecaller_orders(status="pending", db=db)


class BulkMarkApprovedRequest(BaseModel):
    order_ids: List[int]
    sale_id: Optional[int] = None

@router.post("/bulk-mark-approved", dependencies=[Depends(verify_permission("view_sales"))])
def bulk_mark_approved(
    body: BulkMarkApprovedRequest,
    db: SupabaseClient = Depends(get_supabase),
    user_email: Optional[str] = Header(None, alias="x-user-email"),
):
    """Mark multiple telecaller orders as approved (used when merging into a single sale)."""
    try:
        if user_email:
            user_email = user_email.strip()

        if not body.order_ids:
            return {"message": "No orders to approve"}

        data = {
            "status": "approved",
            "approved_by": user_email,
            "updated_at": datetime.now().isoformat()
        }
        if body.sale_id is not None:
            data["sale_id"] = body.sale_id

        # Update all orders in one go using in_
        res = db.table("telecaller_orders").in_("order_id", body.order_ids).update(data).execute()
        
        return {"message": f"{len(body.order_ids)} orders marked as approved", "updated": len(res.data) if res.data else 0}
    except Exception as e:
        logger.error(f"Error in bulk mark approved: {e}")
        raise HTTPException(status_code=500, detail=f"Error approving orders: {str(e)}")


@router.post("/{order_id}/approve", dependencies=[Depends(verify_permission("view_sales"))])
def approve_telecaller_order(
    order_id: int,
    body: TelecallerOrderApprove,
    db: SupabaseClient = Depends(get_supabase),
    user_email: Optional[str] = Header(None, alias="x-user-email"),
):
    """Approve a telecaller order — creates a real sale in the sales table."""
    try:
        if user_email:
            user_email = user_email.strip()

        order_resp = db.table("telecaller_orders").select("*").eq("order_id", order_id).execute()
        if not order_resp.data:
            raise HTTPException(status_code=404, detail="Order not found")

        order = order_resp.data[0]
        if order.get("status") != "pending":
            raise HTTPException(status_code=400, detail=f"Order is already {order.get('status')}")

        products_json = order.get("products_json", "[]")
        if isinstance(products_json, str):
            products = json.loads(products_json)
        else:
            products = products_json

        if not products:
            raise HTTPException(status_code=400, detail="Order has no products")

        customer_type = order.get("customer_type", "mantri")
        items_data = []
        total_amount = 0.0
        total_liters = 0.0

        products_resp = db.table("products").select("product_id, capacity_ltr, standard_rate, custom_rates, rate_gujarat_mantri, rate_gujarat_sabhasad").execute()
        products_dict = {p["product_id"]: p for p in (products_resp.data or [])}

        for p in products:
            pid = p.get("product_id")
            qty = p.get("quantity", 0)
            rate = p.get("rate", 0)
            if pid and qty > 0 and (not rate or rate <= 0):
                prod_data = products_dict.get(pid, {})
                c_rates = prod_data.get("custom_rates") or {}
                if isinstance(c_rates, str):
                    try:
                        c_rates = json.loads(c_rates)
                    except Exception:
                        c_rates = {}
                cat_key = "Mantri" if (customer_type or "").lower() in ("mantri", "distributor") else "Sabhasad"
                guj_rates = {}
                if isinstance(c_rates, dict):
                    guj_rates = next((v for k, v in c_rates.items() if k.strip().lower() == "gujarat" and isinstance(v, dict)), {})
                tier_col = "rate_gujarat_mantri" if cat_key == "Mantri" else "rate_gujarat_sabhasad"
                rate = (
                    next((v for k, v in guj_rates.items() if k.strip().lower() == cat_key.lower()), None)
                    or prod_data.get(tier_col)
                    or prod_data.get("standard_rate", 0)
                )

            amount = p.get("amount") or (qty * rate)
            if not pid or qty <= 0 or rate <= 0:
                continue
            items_data.append({"product_id": pid, "quantity": qty, "rate": rate, "amount": amount})
            total_amount += amount
            cap = (products_dict.get(pid, {}).get("capacity_ltr") or 0)
            total_liters += cap * qty

        if not items_data:
            raise HTTPException(status_code=400, detail="No valid items in order")

        try:
            invoice_no = db.rpc("get_next_invoice_no", {})
            if not invoice_no or not isinstance(invoice_no, str):
                raise ValueError(f"Unexpected RPC response: {invoice_no!r}")
        except Exception as rpc_err:
            logger.error(f"RPC get_next_invoice_no failed: {rpc_err}")
            raise HTTPException(status_code=500, detail="Could not generate invoice number")

        sale_data = {
            "invoice_no": invoice_no,
            "sale_date": datetime.now().strftime("%Y-%m-%d"),
            "total_amount": total_amount,
            "total_liters": total_liters,
            "payment_status": "Pending",
            "notes": order.get("notes") or None,
            "buyer_type": customer_type,
            "sale_stage": "confirmed",
        }

        cust_type_lower = (customer_type or "").lower().strip()
        if cust_type_lower in ("mantri", "distributor"):
            sale_data["distributor_id"] = order.get("customer_id")
            sale_data["customer_id"] = None
            sale_data["doctor_id"] = None
            sale_data["shopkeeper_id"] = None
            sale_data["field_officer_id"] = None
        elif cust_type_lower == "doctor":
            sale_data["doctor_id"] = order.get("customer_id")
            sale_data["customer_id"] = None
            sale_data["distributor_id"] = None
            sale_data["shopkeeper_id"] = None
            sale_data["field_officer_id"] = None
        elif cust_type_lower == "shopkeeper":
            sale_data["shopkeeper_id"] = order.get("customer_id")
            sale_data["customer_id"] = None
            sale_data["distributor_id"] = None
            sale_data["doctor_id"] = None
            sale_data["field_officer_id"] = None
        elif cust_type_lower in ("field officer", "field_officer"):
            sale_data["field_officer_id"] = order.get("customer_id")
            sale_data["customer_id"] = None
            sale_data["distributor_id"] = None
            sale_data["doctor_id"] = None
            sale_data["shopkeeper_id"] = None
        else:
            sale_data["customer_id"] = order.get("customer_id")
            sale_data["distributor_id"] = None
            sale_data["doctor_id"] = None
            sale_data["shopkeeper_id"] = None
            sale_data["field_officer_id"] = None

        sale_resp = db.table("sales").insert(sale_data).execute()
        if not sale_resp.data:
            raise HTTPException(status_code=500, detail="Failed to create sale")

        created_sale = sale_resp.data[0]
        sale_id = created_sale.get("sale_id")
        invoice_no = created_sale.get("invoice_no", invoice_no)

        sale_items_rows = []
        for item in items_data:
            row = {
                "sale_id": sale_id,
                "product_id": item["product_id"],
                "quantity": item["quantity"],
                "rate": item["rate"],
                "amount": item["amount"],
            }
            if customer_type not in ("mantri", "distributor") and order.get("customer_id"):
                row["customer_id"] = order["customer_id"]
            sale_items_rows.append(row)

        if sale_items_rows:
            db.table("sale_items").insert(sale_items_rows).execute()

        db.table("telecaller_orders").eq("order_id", order_id).update({
            "status": "approved",
            "sale_id": sale_id,
            "approved_by": user_email,
            "updated_at": datetime.now().isoformat(),
        }).execute()

        logger_instance = ActivityLogger(db)
        logger_instance.log_update_with_diff(
            user_email=user_email,
            entity_type="telecaller_order",
            entity_name=f"Order {order_id}",
            entity_id=order_id,
            extra_metadata={"details": f"Approved order (Invoice: {invoice_no})"},
            before={"status": "pending"},
            after={"status": "approved", "sale_id": sale_id, "invoice_no": invoice_no}
        )

        try:
            create_notification_helper(
                db,
                title="Order Approved",
                message=f"Your order for {order.get('customer_name')} has been approved (Invoice: {invoice_no})",
                notification_type="success",
                user_email=order.get("telecaller_email"),
                entity_type="telecaller_order",
                entity_id=order_id,
            )
        except Exception as n_err:
            logger.warning(f"Failed to send approval notification: {n_err}")

        return {
            "message": "Order approved and sale created",
            "sale_id": sale_id,
            "invoice_no": invoice_no,
            "total_amount": total_amount,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error approving telecaller order {order_id}: {e}")
        raise HTTPException(status_code=500, detail=f"Error approving order: {str(e)}")


@router.post("/{order_id}/reject", dependencies=[Depends(verify_permission("view_sales"))])
def reject_telecaller_order(
    order_id: int,
    body: TelecallerOrderReject,
    db: SupabaseClient = Depends(get_supabase),
    user_email: Optional[str] = Header(None, alias="x-user-email"),
):
    """Reject a telecaller order."""
    try:
        if user_email:
            user_email = user_email.strip()

        order_resp = db.table("telecaller_orders").select("*").eq("order_id", order_id).execute()
        if not order_resp.data:
            raise HTTPException(status_code=404, detail="Order not found")

        order = order_resp.data[0]
        if order.get("status") != "pending":
            raise HTTPException(status_code=400, detail=f"Order is already {order.get('status')}")

        db.table("telecaller_orders").eq("order_id", order_id).update({
            "status": "rejected",
            "rejected_reason": body.reason,
            "approved_by": user_email,
            "updated_at": datetime.now().isoformat(),
        }).execute()

        logger_instance = ActivityLogger(db)
        logger_instance.log_update_with_diff(
            user_email=user_email,
            entity_type="telecaller_order",
            entity_name=f"Order {order_id}",
            entity_id=order_id,
            extra_metadata={"details": f"Rejected order. Reason: {body.reason}"},
            before={"status": "pending"},
            after={"status": "rejected", "rejected_reason": body.reason}
        )

        try:
            create_notification_helper(
                db,
                title="Order Rejected",
                message=f"Your order for {order.get('customer_name')} was rejected. Reason: {body.reason}",
                notification_type="warning",
                user_email=order.get("telecaller_email"),
                entity_type="telecaller_order",
                entity_id=order_id,
            )
        except Exception as n_err:
            logger.warning(f"Failed to send rejection notification: {n_err}")

        return {"message": "Order rejected", "reason": body.reason}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error rejecting telecaller order {order_id}: {e}")
        raise HTTPException(status_code=500, detail=f"Error rejecting order: {str(e)}")


@router.get("/my-confirmation-calls", dependencies=[Depends(verify_permission("view_calling_list"))])
def get_my_confirmation_calls(
    date: Optional[str] = None,
    db: SupabaseClient = Depends(get_supabase),
    user_email: str = Header(..., alias="x-user-email"),
):
    """Get pending telecaller orders for the logged-in user scheduled for a specific date (defaults to today IST)."""
    try:
        if user_email:
            user_email = user_email.strip()
        if not user_email:
            raise HTTPException(status_code=401, detail="User email required")

        IST = pytz.timezone("Asia/Kolkata")
        if not date:
            today_ist = datetime.now(IST)
        else:
            today_ist = IST.localize(datetime.strptime(date, "%Y-%m-%d"))

        start_ist = today_ist.replace(hour=0, minute=0, second=0, microsecond=0)
        end_ist = start_ist + timedelta(days=1)

        start_utc = start_ist.astimezone(pytz.utc).isoformat()
        end_utc = end_ist.astimezone(pytz.utc).isoformat()

        q = db.table("telecaller_orders").select("*") \
            .eq("telecaller_email", user_email) \
            .eq("status", "unconfirmed") \
            .order("created_at", desc=True)

        if date:
            q = q.gte("confirmation_date", start_utc).lt("confirmation_date", end_utc)
            
        resp = q.execute()
        orders = resp.data or []

        # Parse products_json so the frontend doesn't have to
        for o in orders:
            pj = o.get("products_json")
            if isinstance(pj, str):
                try:
                    o["products"] = json.loads(pj)
                except Exception:
                    o["products"] = []
            elif isinstance(pj, list):
                o["products"] = pj
            else:
                o["products"] = o.get("products") or []

        return orders
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching confirmation calls: {e}")
        raise HTTPException(status_code=500, detail=f"Error fetching confirmation calls: {str(e)}")


@router.get("/export-merged-excel/{sale_id}", dependencies=[Depends(verify_permission("view_sales"))])
def export_merged_excel(sale_id: int, db: SupabaseClient = Depends(get_supabase)):
    """Export telecaller orders merged into a specific sale as an Excel file."""
    try:
        resp = db.table("telecaller_orders").select("*").eq("sale_id", sale_id).execute()
        orders = resp.data or []
        
        data = []
        for o in orders:
            prods = o.get("products_json") or "[]"
            try:
                if isinstance(prods, str):
                    prods = json.loads(prods)
                prod_str = ", ".join([f"{p.get('product_name') or p.get('name', 'Unknown')} (Qty: {p.get('quantity', 1)})" for p in prods])
            except:
                prod_str = str(prods)
            
            data.append({
                "Date": o.get("created_at", "")[:10],
                "Telecaller Email": o.get("telecaller_email", ""),
                "Customer Name": o.get("customer_name", ""),
                "Village": o.get("customer_village", ""),
                "Mobile": o.get("customer_mobile", ""),
                "Products": prod_str,
                "Notes": o.get("notes", ""),
                "Status": o.get("status", "")
            })
            
        import pandas as pd
        import io
        df = pd.DataFrame(data)
        output = io.BytesIO()
        with pd.ExcelWriter(output, engine='openpyxl') as writer:
            df.to_excel(writer, index=False, sheet_name='Merged Orders')
        output.seek(0)
        
        headers = {
            'Content-Disposition': f'attachment; filename="merged_orders_sale_{sale_id}.xlsx"'
        }
        return StreamingResponse(output, headers=headers, media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    except Exception as e:
        logger.error(f"Error exporting merged excel: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/export-confirmations-excel", dependencies=[Depends(verify_permission("view_calling_list"))])
def export_confirmations_excel(
    date: Optional[str] = None,
    user_email: str = Header(..., alias="x-user-email"),
    db: SupabaseClient = Depends(get_supabase),
):
    """Export telecaller orders to Excel, optionally filtered by date. Telecallers only see their own."""
    try:
        user_resp = db.table("app_users").select("role").eq("email", user_email).execute()
        role = user_resp.data[0]["role"] if user_resp.data else None
        
        q = db.table("telecaller_orders").select("*").in_("status", ["unconfirmed", "pending", "approved", "rejected"])
        
        if role in ["telecaller", "telecaller1", "telecaller2"]:
            q = q.eq("telecaller_email", user_email)
            
        if date:
            q = q.like("created_at", f"{date}%")
            
        resp = q.execute()
        orders = resp.data or []
        
        data = []
        for o in orders:
            prods = o.get("products_json") or "[]"
            try:
                if isinstance(prods, str):
                    prods = json.loads(prods)
                prod_str = ", ".join([f"{p.get('product_name') or p.get('name', 'Unknown')} (Qty: {p.get('quantity', 1)})" for p in prods])
            except:
                prod_str = str(prods)
                
            data.append({
                "Date": o.get("created_at", "")[:10],
                "Time": o.get("created_at", "")[11:16] if len(o.get("created_at", "")) > 16 else "",
                "Customer Name": o.get("customer_name", ""),
                "Village": o.get("customer_village", ""),
                "Mobile": o.get("customer_mobile", ""),
                "Products": prod_str,
                "Status": o.get("status", ""),
                "Notes": o.get("notes", ""),
            })
            
        import pandas as pd
        import io
        df = pd.DataFrame(data)
        output = io.BytesIO()
        with pd.ExcelWriter(output, engine='openpyxl') as writer:
            df.to_excel(writer, index=False, sheet_name='Telecaller Orders')
        output.seek(0)
        
        filename_date = date if date else "all"
        headers = {
            'Content-Disposition': f'attachment; filename="telecaller_orders_{filename_date}.xlsx"'
        }
        return StreamingResponse(output, headers=headers, media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    except Exception as e:
        logger.error(f"Error exporting confirmations excel: {e}")
        raise HTTPException(status_code=500, detail=str(e))


class ExportSelectedOrdersRequest(BaseModel):
    order_ids: List[int]


@router.post("/export-selected", dependencies=[Depends(verify_permission("view_sales"))])
def export_selected_orders(
    body: ExportSelectedOrdersRequest,
    db: SupabaseClient = Depends(get_supabase),
):
    """Export selected pending telecaller orders to Excel (pre-approval download)."""
    try:
        if not body.order_ids:
            raise HTTPException(status_code=400, detail="No order IDs provided")

        resp = db.table("telecaller_orders").select("*").in_("order_id", body.order_ids).execute()
        orders = resp.data or []

        if not orders:
            raise HTTPException(status_code=404, detail="No orders found for given IDs")

        data = []
        for o in orders:
            prods = o.get("products_json") or "[]"
            try:
                if isinstance(prods, str):
                    prods = json.loads(prods)
                rows = []
                total_amount = 0.0
                for p in prods:
                    qty = p.get("quantity", 1)
                    rate = p.get("rate", 0)
                    amt = p.get("amount", qty * rate)
                    total_amount += amt
                    rows.append(f"{p.get('product_name') or p.get('name', 'Unknown')} x{qty} @₹{rate} = ₹{amt}")
                prod_str = " | ".join(rows)
            except Exception:
                prod_str = str(prods)
                total_amount = 0.0

            # Format created_at as IST
            created_raw = o.get("created_at", "")
            try:
                from datetime import timezone as tz
                dt = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
                IST = pytz.timezone("Asia/Kolkata")
                dt_ist = dt.astimezone(IST)
                created_str = dt_ist.strftime("%d-%m-%Y %I:%M %p")
            except Exception:
                created_str = created_raw[:16] if created_raw else ""

            data.append({
                "Sr No": len(data) + 1,
                "Date": created_str,
                "Telecaller": o.get("telecaller_email", ""),
                "Customer Name": o.get("customer_name", ""),
                "Village": o.get("customer_village", ""),
                "Mobile": o.get("customer_mobile", ""),
                "Customer Type": o.get("customer_type", ""),
                "Products": prod_str,
                "Total Amount (₹)": total_amount,
                "Notes": o.get("notes", ""),
                "Confirmation Date": o.get("confirmation_date", "")[:10] if o.get("confirmation_date") else "",
                "Status": o.get("status", "pending").upper(),
            })

        import pandas as pd
        import io as _io
        df = pd.DataFrame(data)
        output = _io.BytesIO()
        with pd.ExcelWriter(output, engine='openpyxl') as writer:
            df.to_excel(writer, index=False, sheet_name='Pending Orders')
            # Auto-size columns
            ws = writer.sheets['Pending Orders']
            for col in ws.columns:
                max_len = max((len(str(cell.value or "")) for cell in col), default=10)
                ws.column_dimensions[col[0].column_letter].width = min(max_len + 4, 60)
        output.seek(0)

        from datetime import date as _date
        today = _date.today().strftime("%d-%m-%Y")
        headers_resp = {
            'Content-Disposition': f'attachment; filename="telecaller_orders_{today}.xlsx"'
        }
        return StreamingResponse(output, headers=headers_resp, media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error exporting selected orders excel: {e}")
        raise HTTPException(status_code=500, detail=str(e))



@router.get("/{order_id}", dependencies=[Depends(verify_permission("view_sales"))])
def get_telecaller_order(order_id: int, db: SupabaseClient = Depends(get_supabase)):
    """Get a single telecaller order by ID."""
    try:
        resp = db.table("telecaller_orders").select("*").eq("order_id", order_id).execute()
        if not resp.data:
            raise HTTPException(status_code=404, detail="Order not found")
        return resp.data[0]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error fetching order: {str(e)}")


