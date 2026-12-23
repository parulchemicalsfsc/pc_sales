import axios, { AxiosError } from "axios";
import { supabase } from "../lib/supabaseClient";

// Resolve API base URL from the single canonical env var: VITE_API_BASE_URL
// Set this in:
//   .env              → http://127.0.0.1:8000        (local dev)
//   .env.production   → https://your-backend.onrender.com  (prod build)
// Vercel dashboard → Environment Variable VITE_API_BASE_URL
const resolveApiBaseUrl = (): string => {
  const url =
    (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";

  if (!url) {
    console.warn(
      "[API] VITE_API_BASE_URL is not set. " +
        "Add it to your .env file (local) or Vercel/Render dashboard (prod)."
    );
  }

  return url.replace(/\/+$/, ""); // strip trailing slash
};

const API_BASE_URL = resolveApiBaseUrl();
console.info(`[API] Using base URL: ${API_BASE_URL || "(not set)"}`);

export const apiClient = axios.create({
  baseURL: API_BASE_URL,

  timeout: 30000, // 30 second timeout

  headers: {
    "Content-Type": "application/json",
  },
});

// Add request interceptor to include Supabase JWT Bearer token, user email, and role in headers
apiClient.interceptors.request.use(
  async (config) => {
    // 1. Authoritative: Get current access token from Supabase client session.
    let token: string | null = null;
    try {
      const { data: { session }, error } = await supabase.auth.getSession();
      if (!error && session) {
        const nowSec = Math.floor(Date.now() / 1000);
        // If session is expired or within 120s of expiry, refresh proactively
        if (session.expires_at && session.expires_at - nowSec < 120) {
          try {
            const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
            if (!refreshErr && refreshed.session?.access_token) {
              token = refreshed.session.access_token;
              try {
                localStorage.setItem("supabase_token", token);
              } catch (_) {}
            }
          } catch (rErr) {
            console.warn("[API] Proactive token refresh error:", rErr);
          }
        }
        if (!token && session.access_token) {
          token = session.access_token;
          try {
            localStorage.setItem("supabase_token", token);
          } catch (_) {}
        }
      }
    } catch (err) {
      console.warn("[API] Failed to get session from Supabase:", err);
    }

    // 2. Fallback to localStorage if SDK check returned nothing
    if (!token) {
      token = localStorage.getItem("supabase_token");
    }

    // 3. Fallback to scanning localStorage for Supabase SDK storage key
    if (!token) {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith("sb-") && key.endsWith("-auth-token")) {
          try {
            const parsed = JSON.parse(localStorage.getItem(key) || "{}");
            if (parsed.access_token) {
              token = parsed.access_token;
              break;
            }
          } catch (_) {}
        }
      }
    }

    // 4. Attach Bearer token to Authorization header if present
    if (token) {
      if (config.headers && typeof (config.headers as any).set === "function") {
        (config.headers as any).set("Authorization", `Bearer ${token}`);
      } else {
        config.headers = config.headers || {};
        config.headers["Authorization"] = `Bearer ${token}`;
      }
    }

    // 5. Retain legacy headers for backward compatibility with un-migrated endpoints
    const userEmail = localStorage.getItem("user_email");
    if (userEmail) {
      config.headers["x-user-email"] = userEmail;
    }
    const userRole = localStorage.getItem("user_role");
    if (userRole) {
      config.headers["x-user-role"] = userRole;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  },
);

// Add response interceptor for error handling
apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as any;

    // If backend reports 401 Unauthorized, attempt a silent token refresh and retry once
    if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
      originalRequest._retry = true;
      try {
        const { data, error: refreshErr } = await supabase.auth.refreshSession();
        if (!refreshErr && data.session?.access_token) {
          const newToken = data.session.access_token;
          try {
            localStorage.setItem("supabase_token", newToken);
          } catch (_) {}

          if (originalRequest.headers) {
            if (typeof originalRequest.headers.set === "function") {
              originalRequest.headers.set("Authorization", `Bearer ${newToken}`);
            } else {
              originalRequest.headers["Authorization"] = `Bearer ${newToken}`;
            }
          }
          return apiClient(originalRequest);
        }
      } catch (refreshException) {
        console.warn("[API] Silent session refresh on 401 failed:", refreshException);
      }

      // If refresh failed, remove stale token from storage
      try {
        localStorage.removeItem("supabase_token");
      } catch (_) {}
    }

    if (error.code === "ECONNABORTED" || error.message.includes("timeout")) {
      const timeoutError = new Error(
        "Request timeout - Server may be starting up",
      );
      (timeoutError as any).isTimeout = true;
      (timeoutError as any).status = 3000;
      throw timeoutError;
    }

    if (!error.response) {
      const networkError = new Error("Network error - Unable to reach server");
      (networkError as any).isNetworkError = true;
      throw networkError;
    }

    throw error;
  },
);

// Dashboard API
export const dashboardAPI = {
  getMetrics: async (startDate?: string, endDate?: string) => {
    let url = "/api/dashboard/metrics";
    const params = new URLSearchParams();
    if (startDate) params.append("start_date", startDate);
    if (endDate) params.append("end_date", endDate);

    if (params.toString()) {
      url += `?${params.toString()}`;
    }

    const response = await apiClient.get(url);
    return response.data;
  },
  getSystemStartDate: async () => {
    const response = await apiClient.get("/api/dashboard/system-start-date");
    return response.data;
  },
  getRecentSales: async (limit?: number) => {
    const response = await apiClient.get("/api/dashboard/recent-sales", {
      params: limit ? { limit } : undefined,
    });
    return response.data;
  },
  getTopProducts: async () => {
    const response = await apiClient.get("/api/dashboard/top-products");
    return response.data;
  },
  getTopCustomers: async () => {
    const response = await apiClient.get("/api/dashboard/top-customers");
    return response.data;
  },
  getSalesChart: async (period: string = "7d") => {
    const response = await apiClient.get(
      `/api/dashboard/sales-chart?period=${period}`,
    );
    return response.data;
  },

  getSalesTrend: async (days?: number) => {
    const response = await apiClient.get("/api/dashboard/sales-trend", {
      params: days ? { days } : undefined,
    });
    return response.data;
  },

  getUpcomingDemos: async (limit?: number) => {
    const response = await apiClient.get("/api/dashboard/upcoming-demos", {
      params: limit ? { limit } : undefined,
    });

    return response.data;
  },
  getCollectedPayments: async (startDate: string, endDate: string) => {
    const response = await apiClient.get("/api/dashboard/collected-payments", {
      params: { start_date: startDate, end_date: endDate },
    });
    return response.data;
  },
};

// Attendance API
export const attendanceAPI = {
  // ─── New duty-sheet endpoints (admin / sales_manager only) ─────────────

  /** Check whether the duty-sheet popup should open for this session. */
  getDutySheetStatus: async () => {
    const role = localStorage.getItem("user_role") ?? "";
    return apiClient.get("/api/attendance/duty-sheet-status", {
      headers: { "x-user-role": role },
    });
  },

  /** Fetch all active telecallers with their current duty status for today. */
  getAllTelecallers: async () => {
    return apiClient.get("/api/attendance/telecallers");
  },

  /** Admin / SM submits the duty toggles for today. */
  submitDutySheet: async (
    telecallers: { email: string; is_on_duty: boolean }[]
  ) => {
    const role = localStorage.getItem("user_role") ?? "";
    return apiClient.post(
      "/api/attendance/submit-duty-sheet",
      { telecallers },
      { headers: { "x-user-role": role } }
    );
  },

  // ─── Legacy endpoints (no longer called from UI) ────────────────────────
  // TODO: remove in next cleanup cycle once backward-compat period ends.

  getStatus: async () => {
    const response = await apiClient.get("/api/attendance/status");
    return response;
  },
  mark: async (isPresent: boolean) => {
    const response = await apiClient.post("/api/attendance/mark", {
      is_present: isPresent,
    });
    return response;
  },
};

// Customer API
export const customerAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/customers", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/customers/${id}`);
    return response.data;
  },
  getSummary: async (id: number) => {
    const response = await apiClient.get(`/api/customers/${id}/summary`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/customers", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/customers/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/customers/${id}`);
    return response.data;
  },
  /** Probe for a duplicate mobile. Returns { duplicate_found, existing_record }. Never throws on 404/non-error. */
  checkPhone: async (mobile: string, excludeId?: number) => {
    const params: any = { mobile };
    if (excludeId !== undefined) params.exclude_id = excludeId;
    const response = await apiClient.get("/api/customers/check-phone", { params });
    return response.data as { duplicate_found: boolean; existing_record: any | null };
  },
  search: async (q: string) => {
    const response = await apiClient.get("/api/customers/search", { params: { q } });
    return response.data;
  },
};

// Product API
export const productAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/products", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/products/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/products", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/products/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/products/${id}`);
    return response.data;
  },
};

// Reports API
export const reportsAPI = {
  getSalesTrend: async (params: { interval: string, start_date?: string, end_date?: string }) => {
    const response = await apiClient.get("/api/reports/sales-trend", { params });
    return response.data;
  },
  getPaymentTrend: async (params: { interval: string, start_date?: string, end_date?: string }) => {
    const response = await apiClient.get("/api/reports/payment-trend", { params });
    return response.data;
  },
  getSalesOrderSummaryPdf: async (params: { start_date?: string, end_date?: string }) => {
    const response = await apiClient.get("/api/reports/sales-order-summary-pdf", {
      params,
      responseType: "blob",
    });
    return response.data;
  },

  getCustomersPdf: async (params: { status?: string }) => {
    const response = await apiClient.get("/api/reports/customers-pdf", {
      params,
      responseType: "blob",
    });
    return response.data;
  },

  getInvoicesPdf: async (params: { start_date?: string; end_date?: string }) => {
    const response = await apiClient.get("/api/reports/invoices-pdf", {
      params,
      responseType: "blob",
    });
    return response.data;
  },

  getPaymentsPdf: async (params: { start_date?: string; end_date?: string }) => {
    const response = await apiClient.get("/api/reports/payments-pdf", {
      params,
      responseType: "blob",
    });
    return response.data;
  },

  getCallingListPdf: async () => {
    const response = await apiClient.get("/api/reports/calling-list-pdf", {
      responseType: "blob",
    });
    return response.data;
  },

  // Phase 1 + 2: Unified filter analytics
  getFilterOptions: async () => {
    const response = await apiClient.get("/api/reports/filter-options");
    return response.data;
  },

  getAnalyticsSummary: async (params: {
    start_date?: string;
    end_date?: string;
    district?: string;
    village?: string;
    product_id?: number;
  }) => {
    const response = await apiClient.get("/api/reports/analytics-summary", { params });
    return response.data;
  },

  getDimensionBreakdown: async (params: {
    dimension: "district" | "village" | "product" | "customer";
    start_date?: string;
    end_date?: string;
    district?: string;
    village?: string;
    product_id?: number;
  }) => {
    const response = await apiClient.get("/api/reports/dimension-breakdown", { params });
    return response.data;
  },

  // Phase 4: Filter-aware enhanced downloads
  getSalesAnalyticsPdf: async (params: {
    start_date?: string; end_date?: string;
    district?: string; village?: string; product_id?: number;
  }) => {
    const response = await apiClient.get("/api/reports/sales-analytics-pdf", { params, responseType: "blob" });
    return response.data;
  },

  getSalesAnalyticsExcel: async (params: {
    start_date?: string; end_date?: string;
    district?: string; village?: string; product_id?: number;
  }) => {
    const response = await apiClient.get("/api/reports/sales-analytics-excel", { params, responseType: "blob" });
    return response.data;
  },

  getProductReportPdf: async (params: {
    start_date?: string; end_date?: string;
    district?: string; village?: string;
  }) => {
    const response = await apiClient.get("/api/reports/product-report-pdf", { params, responseType: "blob" });
    return response.data;
  },

  getProductReportExcel: async (params: {
    start_date?: string; end_date?: string;
    district?: string; village?: string;
  }) => {
    const response = await apiClient.get("/api/reports/product-report-excel", { params, responseType: "blob" });
    return response.data;
  },

  getCustomerAnalyticsPdf: async (params: {
    start_date?: string; end_date?: string;
    district?: string; village?: string;
  }) => {
    const response = await apiClient.get("/api/reports/customer-analytics-pdf", { params, responseType: "blob" });
    return response.data;
  },

  getCustomerAnalyticsExcel: async (params: {
    start_date?: string; end_date?: string;
    district?: string; village?: string;
  }) => {
    const response = await apiClient.get("/api/reports/customer-analytics-excel", { params, responseType: "blob" });
    return response.data;
  },

  getTelecallerDashboard: async (params: {
    start_date?: string;
    end_date?: string;
    telecaller_email?: string;
    order_status?: string;
    role?: string;
  }) => {
    const response = await apiClient.get("/api/reports/telecaller-dashboard", { params });
    return response.data;
  },

  downloadTelecallerReport: async (params: {
    report: string;
    format: "pdf" | "excel";
    start_date?: string;
    end_date?: string;
    telecaller_email?: string;
    order_status?: string;
    role?: string;
    district?: string;
    village?: string;
  }) => {
    const { report, format, ...queryParams } = params;
    const response = await apiClient.get(`/api/reports/telecaller/${report}/${format}`, {
      params: queryParams,
      responseType: "blob",
    });
    return response.data;
  },

  getTelecallerCharts: async (params: {
    start_date?: string;
    end_date?: string;
    telecaller_email?: string;
    view_by?: string;
    role?: string;
  }) => {
    const response = await apiClient.get("/api/reports/telecaller/charts", { params });
    return response.data;
  },
};

// Forecasting API
export const forecastingAPI = {
  getMonthly: async (params?: { history_months?: number; forecast_months?: number; district?: string; village?: string; }) => {
    const response = await apiClient.get("/api/forecasting/monthly", { params });
    return response.data;
  },
  getDistrict: async (params?: { forecast_month?: string; }) => {
    const response = await apiClient.get("/api/forecasting/district", { params });
    return response.data;
  },
  getVillage: async (params?: { forecast_month?: string; district?: string; }) => {
    const response = await apiClient.get("/api/forecasting/village", { params });
    return response.data;
  },
};

// Distributor API
export const distributorAPI = {
  getAll: async (params?: any) => {
    // TEMPORARY PHASE 3 INTEGRATION: Consume dynamically merged REDEMO endpoint
    const response = await apiClient.get("/api/distributors/resolved", { params });
    // ORIGINAL ENDPOINT (for rollback): 
    // const response = await apiClient.get("/api/distributors", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/distributors/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/distributors", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/distributors/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/distributors/${id}`);
    return response.data;
  },
  getForCalculator: async () => {
    const response = await apiClient.get("/api/distributors/calculator");
    return response.data;
  },
  /** Probe for a duplicate mantri_mobile. Returns { duplicate_found, existing_record }. Never throws on 404/non-error. */
  checkPhone: async (mobile: string, excludeId?: number) => {
    const params: any = { mobile };
    if (excludeId !== undefined) params.exclude_id = excludeId;
    const response = await apiClient.get("/api/distributors/check-phone", { params });
    return response.data as { duplicate_found: boolean; existing_record: any | null };
  },
  search: async (q: string) => {
    const response = await apiClient.get("/api/distributors/search", { params: { q } });
    return response.data;
  },
};

// Shopkeeper API
export const shopkeeperAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/shopkeepers", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/shopkeepers/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/shopkeepers", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/shopkeepers/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/shopkeepers/${id}`);
    return response.data;
  },
};

// Doctor API
export const doctorAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/doctors", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/doctors/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/doctors", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/doctors/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/doctors/${id}`);
    return response.data;
  },
};

// Field Officer API
export const fieldOfficerAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/field-officers", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/field-officers/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/field-officers", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/field-officers/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/field-officers/${id}`);
    return response.data;
  },
};

// Sales API
export const salesAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/sales", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/sales/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/sales", data);
    return response.data;
  },
  confirmSales: async (saleIds: number[]) => {
    const response = await apiClient.post("/api/sales/confirm", { sale_ids: saleIds });
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/sales/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/sales/${id}`);
    return response.data;
  },
  getPending: async () => {
    const response = await apiClient.get("/api/sales/pending-payments");
    return response.data;
  },
  /** Fetch all sales where company owes a refund to customer (payment_status = 'Refund Due') */
  getRefundDue: async () => {
    const response = await apiClient.get("/api/sales/refund-due");
    return response.data;
  },
};

// Payment API
export const paymentAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/payments", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/payments/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/payments", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/payments/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/payments/${id}`);
    return response.data;
  },
  getHistory: async (saleId: number) => {
    const response = await apiClient.get(`/api/payments/sale/${saleId}`);
    return response.data;
  },
  getPending: async () => {
    const response = await apiClient.get("/api/payments/pending");
    return response.data;
  },
};

// Notes API (Credit / Debit Notes)
export const notesAPI = {
  /** List all notes (paginated). Useful for finance summaries. */
  getAll: async (params?: { skip?: number; limit?: number; note_type?: string; status?: string; requires_pickup?: boolean }) => {
    const response = await apiClient.get("/api/notes/", { params });
    return response.data;
  },

  /** Get all notes attached to a specific sale. */
  getBySale: async (saleId: number) => {
    const response = await apiClient.get(`/api/notes/sale/${saleId}`);
    return response.data;
  },

  /** Create a new credit or debit note. */
  create: async (data: {
    note_type: "credit" | "debit";
    sale_id: number;
    amount: number;
    reason: string;
    issue_date: string;
    adjust_inventory?: boolean;
    requires_pickup?: boolean;
    pickup_items?: string;
    debit_invoice_no?: string;
    return_items?: Array<{
      product_id: number;
      product_name: string;
      original_qty: number;
      return_qty: number;
      rate: number;
      return_amount: number;
    }>;
  }) => {
    const response = await apiClient.post("/api/notes/", data);
    return response.data;
  },

  /** Fetch original sale items + already-returned quantities for the credit note return dialog */
  getSaleItems: async (saleId: number): Promise<{ sale: any; items: any[] }> => {
    const response = await apiClient.get(`/api/notes/sale/${saleId}/items`);
    return response.data;
  },

  /** Void a note (admin/manager only). Notes are never hard-deleted. */
  void: async (noteId: number) => {
    const response = await apiClient.patch(`/api/notes/${noteId}/void`);
    return response.data;
  },
  /** Update reverse logistics pickup status */
  updatePickupStatus: async (noteId: number, data: { pickup_status: string, pickup_date?: string, returned_date?: string }) => {
    const response = await apiClient.patch(`/api/notes/${noteId}/pickup_status`, data);
    return response.data;
  },
};

// Plans API
export const plansAPI = {
  getByCustomer: async (params: {
    plan_date?: string;
    customer_id?: string;
    status?: string;
    user_email?: string;
  }) => {
    try {
      const response = await apiClient.get("/api/v1/plans/by-customer", { params });
      return response.data || [];
    } catch (err) {
      console.warn("[Plans] Could not load customer plans:", err);
      return [];
    }
  },
};

// Demo API
export const demoAPI = {
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/demos", { params });
    return response.data;
  },
  getById: async (id: number) => {
    const response = await apiClient.get(`/api/demos/${id}`);
    return response.data;
  },
  create: async (data: any) => {
    const response = await apiClient.post("/api/demos", data);
    return response.data;
  },
  update: async (id: number, data: any) => {
    const response = await apiClient.put(`/api/demos/${id}`, data);
    return response.data;
  },
  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/demos/${id}`);
    return response.data;
  },
  updateStatus: async (id: number, status: string, notes?: string) => {
    const response = await apiClient.put(`/api/demos/${id}/status`, null, {
      params: { conversion_status: status, notes },
    });
    return response.data;
  },
  getSuggestions: async (limit = 20) => {
    const response = await apiClient.get("/api/demos/suggestions", { params: { limit } });
    return response.data;
  },
  getRedemoHistory: async (params?: { skip?: number; limit?: number }) => {
    const response = await apiClient.get("/api/demos/redemo", { params });
    return response.data;
  },
};

export const automationAPI = {
  getMyAssignments: async (params?: { status?: string; page?: number; limit?: number; from_date?: string; to_date?: string }) => {
    const response = await apiClient.get("/api/automation/my-assignments", { params });
    return response.data;
  },
  reorderAssignments: async (assignmentIds: number[]) => {
    const response = await apiClient.post("/api/automation/reorder-assignments", { assignment_ids: assignmentIds });
    return response.data;
  },
  getMyCallbacks: async (date?: string) => {
    const response = await apiClient.get("/api/automation/my-callbacks", { params: { date } });
    return response.data;
  },
  getCallingSummary: async () => {
    const response = await apiClient.get("/api/automation/calling-summary");
    return response.data;
  },
  startCallTimer: async (
    assignmentIdOrPayload: number | { assignment_id?: number; entity_id?: number; entity_type?: string }
  ) => {
    const payload = typeof assignmentIdOrPayload === "number"
      ? { assignment_id: assignmentIdOrPayload }
      : assignmentIdOrPayload;
    const response = await apiClient.post("/api/automation/start-call-timer", payload);
    return response.data;
  },
  submitCallOverrunReason: async (payload: {
    assignment_id?: number;
    entity_id?: number;
    entity_type?: string;
    customer_name?: string;
    elapsed_minutes: number;
    reason: string;
    log_id?: number;
  }) => {
    const response = await apiClient.post("/api/automation/submit-call-overrun-reason", payload);
    return response.data;
  },
  updateCallStatus: async (assignmentId: number, outcome: string, notes?: string, callbackDate?: string, surveyData?: any) => {
    const payload: any = {
      assignment_id: assignmentId,
      call_outcome: outcome,
      notes,
    };
    if (callbackDate) {
      payload.callback_date = callbackDate;
    }
    if (surveyData) {
      payload.survey_data = surveyData;
    }
    const response = await apiClient.post("/api/automation/update-call-status", payload);
    return response.data;
  },
  logAdhocCall: async (payload: { entity_id: number; entity_type: string; call_outcome: string; notes?: string; callback_date?: string; survey_data?: any }) => {
    const response = await apiClient.post("/api/automation/log-adhoc-call", payload);
    return response.data;
  },
  getTelecallers: async () => {
    const response = await apiClient.get("/api/automation/telecallers");
    return response.data;
  },
  getAdminAssignments: async (params?: { target_date?: string; page?: number; limit?: number }) => {
    const response = await apiClient.get("/api/automation/admin/assignments", { params });
    return response.data;
  },
  exportAdminAssignmentsExcel: async (target_date?: string) => {
    const response = await apiClient.get("/api/automation/admin/export-assignments-excel", {
      params: { target_date },
      responseType: "blob",
    });
    return response.data;
  },
  getTelecallerProfile: async (email: string) => {
    const response = await apiClient.get("/api/automation/admin/telecaller-profile", { params: { email } });
    return response.data;
  },
  getMyPerformance: async (params?: { email?: string; start_date?: string; end_date?: string }) => {
    const response = await apiClient.get("/api/automation/my-performance", { params });
    return response.data;
  },
  adminDistributeMantris: async () => {
    const response = await apiClient.post("/api/automation/admin/distribute-mantris");
    return response.data;
  },
  checkVillageStatus: async (payload: {
    state?: string;
    district?: string;
    taluka?: string;
    village?: string;
  }) => {
    const response = await apiClient.post("/api/automation/admin/check-village-status", payload);
    return response.data;
  },
  adminDistributeSabhsads: async (payload: {
    telecaller_emails: string[];
    state: string;
    district: string;
    taluka: string;
    village: string;
    reassign_existing?: boolean;
  }) => {
    const response = await apiClient.post("/api/automation/admin/distribute-sabhsads", payload);
    return response.data;
  },
  adminUndoVillageAssignment: async (telecaller_email: string, village: string) => {
    const response = await apiClient.post("/api/automation/admin/undo-village-assignment", { telecaller_email, village });
    return response.data;
  },
  getLocations: async () => {
    const response = await apiClient.get("/api/automation/locations");
    return response.data;
  },
  adminReassign: async (assignmentId: number, newUserEmail: string) => {
    const response = await apiClient.post("/api/automation/admin/reassign", {
      assignment_id: assignmentId,
      new_user_email: newUserEmail,
    });
    return response.data;
  },
  getDistributionStatus: async () => {
    const response = await apiClient.get("/api/automation/distribution-status");
    return response.data;
  },
  bulkReassign: async (targetEmail: string, priority: string, count: number) => {
    const response = await apiClient.post("/api/automation/admin/bulk-reassign", {
      target_email: targetEmail,
      priority,
      count,
    });
    return response.data;
  },
  getAvailableCounts: async (targetEmail: string) => {
    const response = await apiClient.get("/api/automation/admin/available-counts", {
      params: { target_email: targetEmail },
    });
    return response.data as { High: number; Medium: number; Low: number };
  },
  refreshDistribution: async () => {
    const response = await apiClient.post("/api/automation/admin/refresh-distribution");
    return response.data;
  },
  transferPending: async (fromUserEmail: string, toUserEmail: string) => {
    const response = await apiClient.post("/api/automation/admin/transfer-pending", {
      from_user_email: fromUserEmail,
      to_user_email: toUserEmail,
    });
    return response.data;
  },
};
// File/Import API

export const fileAPI = {
  preprocessDistributors: async (formData: FormData) => {
    const response = await apiClient.post("/api/imports/distributors/preprocess", formData, {
      headers: {
        "Content-Type": undefined,
      },
    });
    return response.data;
  },
  confirmImportDistributors: async (selectedRows: any[], fileName?: string) => {
    const response = await apiClient.post("/api/imports/distributors/confirm-import", {
      selected_rows: selectedRows,
      file_name: fileName,
    });
    return response.data;
  },
  preprocessSabhasads: async (formData: FormData) => {
    const response = await apiClient.post("/api/imports/sabhasad/preprocess", formData, {
      headers: {
        "Content-Type": undefined,
      },
    });
    return response.data;
  },
  confirmImportSabhasads: async (selectedRows: any[], fileName?: string) => {
    const response = await apiClient.post("/api/imports/sabhasad/confirm-import", {
      selected_rows: selectedRows,
      file_name: fileName,
    });
    return response.data;
  },
  uploadFile: async (formData: FormData) => {
    const response = await apiClient.post("/api/imports/excel", formData, {
      headers: {
        "Content-Type": undefined, // Force browser/axios to set it
      },
    });
    return response.data;
  },
  upload: async (formData: FormData) => {
    // Explicitly set Content-Type: undefined to let axios/browser handle it
    const response = await apiClient.post("/api/imports/excel", formData, {
      headers: {
        "Content-Type": undefined,
      },
    });
    return response.data;
  },
  getImportHistory: async () => {
    const response = await apiClient.get("/api/imports/history");
    return response.data;
  },
  rollbackLatestImport: async (moduleName: string) => {
    const response = await apiClient.post("/api/imports/rollback-latest", {
      module_name: moduleName,
    });
    return response.data;
  },
  deleteImportHistory: async (importId: number) => {
    const response = await apiClient.delete(`/api/imports/history/${importId}`);
    return response.data;
  },
};

// Admin API
export const adminAPI = {
  getUserSessionsForDate: async (date?: string) => {
    const params = date ? { date } : {};
    const response = await apiClient.get("/api/admin/user-sessions", { params });
    return response.data;
  },
  getUserSessionHistory: async (email: string) => {
    const response = await apiClient.get("/api/admin/user-sessions/history", {
      params: { email },
    });
    return response.data;
  },
  getActivityLogs: async (params?: {
    limit?: number;
    offset?: number;
    user_email?: string;
    action_type?: string;
    entity_type?: string;
    start_date?: string;
    end_date?: string;
  }) => {
    const response = await apiClient.get("/api/admin/activity-logs", {
      params,
    });
    return response.data;
  },

  getActivityStats: async (days?: number) => {
    const response = await apiClient.get("/api/admin/activity-logs/stats", {
      params: days ? { days } : undefined,
    });
    return response.data;
  },

  getUsers: async () => {
    const response = await apiClient.get("/api/admin/users");
    return response.data;
  },

  deleteActivityLog: async (logId: number) => {
    const response = await apiClient.delete(
      `/api/admin/activity-logs/${logId}`,
    );
    return response.data;
  },

  deleteOldActivityLogs: async (daysOld: number = 90) => {
    const response = await apiClient.delete("/api/admin/activity-logs/bulk", {
      params: { days_old: daysOld },
    });
    return response.data;
  },

  // ─── User Management ──────────────────────────────────────────────────────

  /** Get all app users, optionally filtered by status */
  getAppUsers: async (status: "active" | "inactive" | "all" = "all") => {
    const response = await apiClient.get("/api/admin/app-users", {
      params: { status },
    });
    return response.data;
  },

  /** Create a new user via Supabase Auth (requires create_user permission) */
  createUser: async (data: { name: string; email: string; password: string; role: string }) => {
    const response = await apiClient.post("/api/admin/users", data);
    return response.data;
  },

  /** Activate or deactivate a user (requires manage_users permission) */
  setUserStatus: async (email: string, isActive: boolean) => {
    const response = await apiClient.patch(
      `/api/admin/users/${encodeURIComponent(email)}/status`,
      { is_active: isActive },
    );
    return response.data;
  },

  /** Update an active user's display name (requires manage_users permission) */
  updateUserProfile: async (email: string, name: string) => {
    const response = await apiClient.patch(
      `/api/admin/users/${encodeURIComponent(email)}/profile`,
      { name },
    );
    return response.data;
  },

  /** Reset a user's password via Supabase Auth Admin API (requires manage_users permission) */
  resetUserPassword: async (email: string, newPassword: string) => {
    const response = await apiClient.patch(
      `/api/admin/users/${encodeURIComponent(email)}/password`,
      { new_password: newPassword },
    );
    return response.data;
  },

  /** Change a user's role — admin/developer cannot be assigned (requires manage_users permission) */
  updateUserRole: async (email: string, role: string) => {
    const response = await apiClient.patch(
      `/api/admin/users/${encodeURIComponent(email)}/role`,
      { role },
    );
    return response.data;
  },
};

// Notifications API
export const notificationsAPI = {
  getAll: async (params?: {
    limit?: number;
    offset?: number;
    is_read?: boolean;
    notification_type?: string;
  }) => {
    const response = await apiClient.get("/api/notifications", { params });
    return response.data;
  },

  getUnreadCount: async () => {
    const response = await apiClient.get("/api/notifications/unread-count");
    return response.data;
  },

  getById: async (id: number) => {
    const response = await apiClient.get(`/api/notifications/${id}`);
    return response.data;
  },

  create: async (data: {
    user_email?: string;
    title: string;
    message: string;
    notification_type: string;
    entity_type?: string;
    entity_id?: number;
    action_url?: string;
  }) => {
    const response = await apiClient.post("/api/notifications", data);
    return response.data;
  },

  markAsRead: async (id: number) => {
    const response = await apiClient.put(
      `/api/notifications/${id}/mark-read`,
      {},
    );
    return response.data;
  },

  markAllAsRead: async () => {
    const response = await apiClient.put(
      "/api/notifications/mark-all-read",
      {},
    );
    return response.data;
  },

  delete: async (id: number) => {
    const response = await apiClient.delete(`/api/notifications/${id}`);
    return response.data;
  },

  deleteOld: async (daysOld: number = 30) => {
    const response = await apiClient.delete(
      `/api/notifications/delete-old?days_old=${daysOld}`,
    );
    return response.data;
  },
};

// Algorithm API
export const algorithmAPI = {
  run: async (file?: File, useSample: boolean = false) => {
    if (useSample) {
      const response = await apiClient.post('/api/algorithm/run?use_sample=true', undefined, {
        timeout: 60000,
      });
      return response.data;
    }
    const formData = new FormData();
    if (file) formData.append('file', file);
    const response = await apiClient.post('/api/algorithm/run', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 60000,
    });
    return response.data;
  },
};

// Helper to set user email for requests
export const setUserEmail = (email: string) => {
  localStorage.setItem("user_email", email);
};

export const clearUserEmail = () => {
  localStorage.removeItem("user_email");
};

// ─── RBAC API ─────────────────────────────────────────────────────────────────
export const rbacAPI = {
  /** Get full list of roles (admin only) */
  getRoles: () => apiClient.get("/api/rbac/roles").then((r) => r.data),

  /** Get master permission list (admin only) */
  getPermissions: () =>
    apiClient.get("/api/rbac/permissions").then((r) => r.data),

  /** Get permission IDs assigned to a specific role */
  getRolePermissions: (roleId: number) =>
    apiClient
      .get(`/api/rbac/roles/${roleId}/permissions`)
      .then((r) => r.data),

  /** Replace a role's permissions with a new list */
  updateRolePermissions: (roleId: number, permissionIds: number[]) =>
    apiClient
      .put(`/api/rbac/roles/${roleId}/permissions`, permissionIds)
      .then((r) => r.data),

  /** Create a new custom role */
  createRole: (displayName: string, description?: string) =>
    apiClient
      .post("/api/rbac/roles", { display_name: displayName, description })
      .then((r) => r.data),

  /** Delete a non-system role */
  deleteRole: (roleId: number) =>
    apiClient.delete(`/api/rbac/roles/${roleId}`).then((r) => r.data),
};

// Activity API
export const activityAPI = {
  getMyLogs: async (date?: string, limit?: number) => {
    const params: Record<string, any> = {};
    if (date) params.date = date;
    if (limit !== undefined) params.limit = limit;
    const response = await apiClient.get("/api/admin/my-logs", { params });
    return response.data;
  },
  getSessionToday: async () => {
    const response = await apiClient.get("/api/user-sessions/today");
    return response.data;
  },
  sendHeartbeat: async (deltaSeconds: number) => {
    const response = await apiClient.post("/api/user-sessions/heartbeat", {
      delta_seconds: deltaSeconds,
    });
    return response.data;
  },
  logAuth: async (action: "LOGIN" | "LOGOUT") => {
    const response = await apiClient.post("/api/user-sessions/log-auth", {
      action,
    });
    return response.data;
  },
};

// Export the axios instance for direct use if needed
export default apiClient;

// Chat Message API
export const chatAPI = {
  /** Edit a message (owner only, ≤5 min old). */
  editMessage: async (messageId: number, content: string, mentions?: string[]) => {
    const response = await apiClient.put(`/api/chat/messages/${messageId}`, { content, mentions });
    return response.data;
  },
  /** Soft-delete a message (owner OR delete_message perm, ≤24 h old). */
  deleteMessage: async (messageId: number) => {
    const response = await apiClient.delete(`/api/chat/messages/${messageId}`);
    return response.data;
  },
  /** Search messages for Archive view */
  searchMessages: async (params?: {
    query?: string;
    users?: string;
    date_from?: string;
    date_to?: string;
    mentions_me?: boolean;
  }) => {
    const response = await apiClient.get("/api/chat/messages/search", { params });
    return response.data;
  },
};

// Telecaller Orders API
export const telecallerOrderAPI = {
  create: async (data: any) => {
    const response = await apiClient.post("/api/telecaller-orders", data);
    return response.data;
  },
  getAll: async (params?: any) => {
    const response = await apiClient.get("/api/telecaller-orders", { params });
    return response.data;
  },
  getPending: async () => {
    const response = await apiClient.get("/api/telecaller-orders/pending");
    return response.data;
  },
  approve: async (orderId: number, notes?: string) => {
    const response = await apiClient.post(`/api/telecaller-orders/${orderId}/approve`, { notes });
    return response.data;
  },
  telecallerConfirm: async (orderId: number, followUp?: { callback_date?: string; callback_notes?: string }) => {
    const response = await apiClient.post(`/api/telecaller-orders/${orderId}/telecaller-confirm`, followUp || {});
    return response.data;
  },
  bulkMarkApproved: async (orderIds: number[], saleId?: number) => {
    const response = await apiClient.post(`/api/telecaller-orders/bulk-mark-approved`, {
      order_ids: orderIds,
      sale_id: saleId,
    });
    return response.data;
  },
  reject: async (orderId: number, reason: string) => {
    const response = await apiClient.post(`/api/telecaller-orders/${orderId}/reject`, { reason });
    return response.data;
  },
  getById: async (orderId: number) => {
    const response = await apiClient.get(`/api/telecaller-orders/${orderId}`);
    return response.data;
  },
  getMyConfirmationCalls: async (date?: string) => {
    const params = date ? { date } : {};
    const response = await apiClient.get("/api/telecaller-orders/my-confirmation-calls", { params });
    return response.data;
  },
  exportMergedExcel: async (saleId: number) => {
    const response = await apiClient.get(`/api/telecaller-orders/export-merged-excel/${saleId}`, {
      responseType: 'blob',
    });
    return response;
  },
  exportConfirmationsExcel: async (date?: string) => {
    const params = date ? { date } : {};
    const response = await apiClient.get("/api/telecaller-orders/export-confirmations-excel", {
      params,
      responseType: 'blob',
    });
    return response;
  },
  exportSelectedOrders: async (orderIds: number[]) => {
    const response = await apiClient.post("/api/telecaller-orders/export-selected", {
      order_ids: orderIds,
    }, {
      responseType: 'blob',
    });
    return response;
  },
};

/**
 * Safe error parser to extract user-friendly error strings from server responses,
 * especially handling FastAPI validation errors (422) which are returned as arrays of objects.
 */
export function formatError(err: any): string {
  if (!err) return "";
  if (typeof err === "string") return err;

  // Extract from AxiosError response structure
  const responseData = err?.response?.data;
  
  if (responseData) {
    // 1. If detail exists
    const detail = responseData.detail;
    if (detail) {
      if (typeof detail === "string") {
        return detail;
      }
      if (Array.isArray(detail)) {
        return detail
          .map((d: any) => {
            if (typeof d === "string") return d;
            if (d && typeof d === "object") {
              const loc = d.loc ? d.loc.filter((l: any) => l !== "body" && l !== "query").join(".") : "";
              const msg = d.msg || JSON.stringify(d);
              return loc ? `${loc}: ${msg}` : msg;
            }
            return String(d);
          })
          .join(", ");
      }
      if (typeof detail === "object") {
        return JSON.stringify(detail);
      }
    }

    // 2. If message or error exists in response body
    const msg = responseData.message || responseData.error;
    if (msg) {
      return typeof msg === "string" ? msg : JSON.stringify(msg);
    }
  }

  // 3. Fallback to general Axios error messages or JavaScript Error messages
  const fallback = err?.message || err?.error || String(err);
  return typeof fallback === "string" ? fallback : JSON.stringify(fallback);
}

// AI Call Logger API commented out — no Groq/Sarvam AI API calls or note modifications
// export const callLoggerAPI = {
//   transcribeChunk: async (blob: Blob, language: string, provider: string = "sarvam") => {
//     const form = new FormData();
//     form.append("file", blob, "chunk.webm");
//     form.append("language", language);
//     form.append("provider", provider);
//     const response = await apiClient.post("/api/call-logger/transcribe-chunk", form, {
//       headers: { "Content-Type": "multipart/form-data" },
//     });
//     return response.data;
//   },
//   analyzeTranscript: async (transcript: string) => {
//     const response = await apiClient.post("/api/call-logger/analyze", { transcript });
//     return response.data;
//   },
// };

// Tally Integration API
export const tallyAPI = {
  getCustomerLedger: async (params: { company: string; customer: string }) => {
    const response = await apiClient.get("/api/tally/customer-ledger", { params });
    return response.data;
  },
  getVouchers: async (params?: {
    page?: number;
    page_size?: number;
    voucher_type?: string;
    customer?: string;
    company?: string;
    search?: string;
    date_from?: string;
    date_to?: string;
    order?: string;
  }) => {
    const response = await apiClient.get("/api/tally/vouchers", { params });
    return response.data;
  },
  getStats: async (params?: { company?: string }) => {
    const response = await apiClient.get("/api/tally/stats", { params });
    return response.data;
  },
  getFilterOptions: async (params?: { company?: string }) => {
    const response = await apiClient.get("/api/tally/filter-options", { params });
    return response.data;
  },
};
