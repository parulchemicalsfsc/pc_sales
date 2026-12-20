import { useEffect, useState, useCallback, useRef, DragEvent, useReducer } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { PERMISSIONS } from "../config/permissions";
import {
  Box,
  Typography,
  Tabs,
  Tab,
  Paper,
  Button,
  IconButton,
  Chip,
  Stack,
  Alert,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,

  Snackbar,
  Tooltip,
  TablePagination,
  Divider,
  LinearProgress as MuiLinearProgress,
  Grid,
  useTheme,
  alpha,
  useMediaQuery,
  Avatar,
  MenuItem,
  Select,
  FormControl,
  InputLabel,
  Autocomplete,
  Checkbox,
  FormControlLabel,
  InputAdornment,
  Collapse,
  Switch,
} from "@mui/material";
import {
  Phone as PhoneIcon,
  CheckCircle as CheckIcon,
  CheckCircleOutline as CheckCircleOutlineIcon,
  Event as EventIcon,
  Notifications as NotificationsIcon,
  Refresh as RefreshIcon,
  ReportProblem as WrongIcon,
  ShoppingCart as ShoppingCartIcon,
  Assignment as AssignmentIcon,
  Place as PlaceIcon,
  PhoneDisabled as PhoneDisabledIcon,
  CallMissed as CallMissedIcon,
  Close as CloseIcon,
  CalendarMonth as CalendarIcon,
  Receipt as ReceiptIcon,
  AccountBalanceWallet as WalletIcon,
  TrendingUp as TrendingUpIcon,
  LocationOn as LocationIcon,
  Calculate as CalculateIcon,
  HelpOutline as HelpIcon,
  Search as SearchIcon,
  Download as DownloadIcon,
  DragIndicator as DragIndicatorIcon,
} from "@mui/icons-material";
import { automationAPI, customerAPI, distributorAPI, telecallerOrderAPI, productAPI } from "../services/api";
import { getProductRate } from "../utils/pricing";
import { useAuth } from "../contexts/AuthContext";
import { useTranslation } from "../hooks/useTranslation";
import {
  CALL_OVERRUN_LIMIT_SECONDS,
  clearTrackedCall,
  getCallElapsedSeconds,
  getTrackedCall,
  isCallOverrunLocked,
  isTelecallerRole,
  markSubmittedAwaitingReason,
  startTrackedCall,
} from "../utils/telecallerCallLock";
// import { FEATURE_FLAGS } from "../config/featureFlags";
import VoiceTextField from "../components/VoiceTextField";
import MyPerformanceWidget from "../components/MyPerformanceWidget";
import TelecallerQuestionnaire, {
  initialQuestionnaireData,
  QuestionnaireData,
  formatQuestionnaireNotes,
  cleanQuestionnaireData,
} from "../components/TelecallerQuestionnaire";

// ── Types ──────────────────────────────────────────────
interface Assignment {
  assignment_id: number;
  user_email: string;
  customer_id: number;
  priority: string;
  reason: string;
  status: string;
  notes: string;
  assigned_date: string;
  name: string;
  mobile: string;
  village: string;
  entity_type?: string;
  taluka?: string;
  district?: string;
  state?: string;
  customer_type?: string;
  customer_code?: string;
  priority_label?: string;
  priority_score?: number;
  updated_at?: string;
  last_call?: {
    call_outcome: string;
    notes: string;
    created_at: string;
  };
}

interface Pagination { page: number; limit: number; total: number; total_pages: number; }
interface Summary { total?: number; to_call: number; called: number; callbacks?: number; confirmation_calls?: number; }
interface Telecaller { email: string; name: string; role: string; }

// ── Constants ──────────────────────────────────────────
const CALL_OUTCOMES = [
  { value: "connected", label: "Connected", desc: "Spoke with the person", icon: <CheckIcon />, color: "#16a34a" },
  { value: "not_reachable", label: "Not Reachable", desc: "No answer / switched off", icon: <PhoneDisabledIcon />, color: "#dc2626" },
  { value: "callback", label: "Followback", desc: "Asked to follow back", icon: <CallMissedIcon />, color: "#ea580c" },
  { value: "wrong_number", label: "Wrong Number", desc: "Invalid contact", icon: <WrongIcon />, color: "#71717a" },
  { value: "take_order", label: "Take Order", desc: "Create a sale for this Sabhasad", icon: <ShoppingCartIcon />, color: "#3b82f6" },
];

const STATUS_CHIP: Record<string, { bg: string; fg: string }> = {
  Pending: { bg: "#eff6ff", fg: "#2563eb" },
  Called: { bg: "#f0fdf4", fg: "#16a34a" },
  "Not Reachable": { bg: "#fef2f2", fg: "#dc2626" },
  Callback: { bg: "#fff7ed", fg: "#ea580c" },
  "Wrong Number": { bg: "#f4f4f5", fg: "#71717a" },
};

const PRIORITY_DOT: Record<string, string> = { High: "#dc2626", Medium: "#eab308", Low: "#16a34a" };

// Priority colour map based on priority_label from backend
const PRIORITY_COLORS: Record<string, { bg: string; bgDark: string; border: string; fg: string }> = {
  URGENT: { bg: "rgba(22,163,74,0.08)", bgDark: "rgba(22,163,74,0.15)", border: "#16a34a", fg: "#16a34a" },
  HIGH: { bg: "rgba(22,163,74,0.06)", bgDark: "rgba(22,163,74,0.12)", border: "#22c55e", fg: "#16a34a" },
  MEDIUM: { bg: "rgba(234,179,8,0.08)", bgDark: "rgba(234,179,8,0.15)", border: "#eab308", fg: "#a16207" },
  LOW: { bg: "rgba(220,38,38,0.06)", bgDark: "rgba(220,38,38,0.12)", border: "#dc2626", fg: "#dc2626" },
};

// ── Helpers ─────────────────────────────────────────────

/** Safely parse a telecaller order's products field into an array. */
function parseOrderProducts(order: any): any[] {
  if (Array.isArray(order.products)) return order.products;
  if (Array.isArray(order.products_json)) return order.products_json;
  if (typeof order.products_json === "string") {
    try { return JSON.parse(order.products_json); } catch { return []; }
  }
  if (typeof order.products === "string") {
    try { return JSON.parse(order.products); } catch { return []; }
  }
  return [];
}

/** Display name with customer code appended in brackets, e.g. "Dipakbhai (202927)". */
function displayName(item: { name?: string; customer_code?: string }): string {
  if (!item.name) return "Unknown";
  return item.customer_code ? `${item.name} (${item.customer_code})` : item.name;
}

// ── Live Timer Hook ────────────────────────────────────


// ── Wizard Reducer for Call Outcome Dialog ─────────────
type WizardState = {
  callConn: string; callReach: string; callInterest: string;
  interestedIntro: boolean; interestedDetails: string; callReason: string;
  callSubReason: string; qualityFollowUpDate: string; callRetry: string;
  notes: string; callbackDate: string; enableFollowUp: boolean;
  dmName: string; dmPhone: string; dmScheduleToggle: boolean; dmScheduleDate: string;
  otherScheduleToggle: boolean; otherScheduleDate: string;
  questionnaire: QuestionnaireData;
};

type WizardAction =
  | { type: "SET"; field: keyof WizardState; value: any }
  | { type: "RESET" };

const initialWizardState: WizardState = {
  callConn: "", callReach: "", callInterest: "",
  interestedIntro: false, interestedDetails: "", callReason: "",
  callSubReason: "", qualityFollowUpDate: "", callRetry: "",
  notes: "", callbackDate: "", enableFollowUp: false,
  dmName: "", dmPhone: "", dmScheduleToggle: false, dmScheduleDate: "",
  otherScheduleToggle: false, otherScheduleDate: "",
  questionnaire: initialQuestionnaireData,
};

function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case "SET": return { ...state, [action.field]: action.value };
    case "RESET": return initialWizardState;
    default: return state;
  }
}


// ── Main Component ─────────────────────────────────────
export default function CallingList() {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const isDark = theme.palette.mode === "dark";
  const { user, role, hasPermission } = useAuth();
  const isTelecaller = isTelecallerRole(role);
  const { t } = useTranslation();

  const appendUnlockedOverrunNote = (rawNotes: string): string => {
    if (!isTelecaller || !user?.email) return rawNotes;
    const cur = getTrackedCall(user.email);
    if (cur?.reasonSubmitted && cur.submittedReason) {
      const tag = `[Overrun Reason (${cur.overrunMinutes || 15}m): ${cur.submittedReason}]`;
      if (!rawNotes.includes(tag)) {
        return rawNotes ? `${rawNotes} | ${tag}` : tag;
      }
    }
    return rawNotes;
  };

  const finalizeCallLockOnSubmit = (
    apiRes: any,
    meta: { assignmentId?: number; entityId?: number; entityType?: string; customerName?: string; mobile?: string }
  ) => {
    if (!isTelecaller || !user?.email) return;
    const cur = getTrackedCall(user.email);
    if (cur?.reasonSubmitted) {
      clearTrackedCall(user.email);
      return;
    }
    const elapsedSec = cur ? getCallElapsedSeconds(cur) : (apiRes?.raw_elapsed_seconds || 0);
    const exceeded = Boolean(apiRes?.exceeded_15_min) || elapsedSec > CALL_OVERRUN_LIMIT_SECONDS;
    if (exceeded) {
      const rawMins = apiRes?.raw_elapsed_seconds
        ? Math.floor(apiRes.raw_elapsed_seconds / 60)
        : Math.floor(elapsedSec / 60);
      markSubmittedAwaitingReason(user.email, {
        assignmentId: meta.assignmentId ?? cur?.assignmentId,
        entityId: meta.entityId ?? cur?.entityId,
        entityType: meta.entityType ?? cur?.entityType,
        customerName: meta.customerName ?? cur?.customerName,
        mobile: meta.mobile ?? cur?.mobile,
        logId: apiRes?.call_log_id,
        overrunMinutes: Math.max(rawMins, 15),
      });
    } else {
      clearTrackedCall(user.email);
    }
  };
  const navigate = useNavigate();

  const [helpOpen, setHelpOpen] = useState(false);
  const [tab, setTab] = useState(0);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [searchParams] = useSearchParams();
  const [pagination, setPagination] = useState<Pagination>({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [summary, setSummary] = useState<Summary>({ to_call: 0, called: 0 });
  const [callbacks, setCallbacks] = useState<any[]>([]);
  const [confirmationOrders, setConfirmationOrders] = useState<any[]>([]);
  const [confirmationDateFilter, setConfirmationDateFilter] = useState<string>("");
  const [followbackDateFilter, setFollowbackDateFilter] = useState<string>("");
  const [calledFromDate, setCalledFromDate] = useState<string>("");
  const [calledToDate, setCalledToDate] = useState<string>("");
  const [tab3Loading, setTab3Loading] = useState(false);
  const [processingOrder, setProcessingOrder] = useState<number | null>(null);
  // State for followup/order confirmation call dialog
  const [callbackCallItem, setCallbackCallItem] = useState<any | null>(null); // item from followups tab
  const [orderCallItem, setOrderCallItem] = useState<any | null>(null);       // order from confirmations tab
  
  const [orderDate, setOrderDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; sev: "success" | "error" | "info" } | null>(null);
  const [showPerformance, setShowPerformance] = useState(false);

  // History Dialog
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItem, setHistoryItem] = useState<Assignment | null>(null);
  const [customerSummary, setCustomerSummary] = useState<any>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  // Inline call history shown inside the Log Call Outcome dialog
  const [dialogHistory, setDialogHistory] = useState<any>(null);
  const [dialogHistoryLoading, setDialogHistoryLoading] = useState(false);



  // Helper to format Date to YYYY-MM-DDTHH:mm
  const formatDateTimeLocal = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  // Order Approval Dialog State (Tab 3)
  const [approvalDialogOpen, setApprovalDialogOpen] = useState(false);
  const [orderToApprove, setOrderToApprove] = useState<any | null>(null);
  const [orderFollowUpEnabled, setOrderFollowUpEnabled] = useState(true);
  const [orderFollowUpDate, setOrderFollowUpDate] = useState("");
  const [orderFollowUpNotes, setOrderFollowUpNotes] = useState("");

  // Call Outcome Dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [activeItem, setActiveItem] = useState<Assignment | null>(null);
  const [outcome, setOutcome] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Wizard States via Reducer
  const [wizardState, dispatchWizard] = useReducer(wizardReducer, initialWizardState);

  // Destructure for easier access in the JSX
  const {
    callConn, callReach, callInterest, interestedIntro, interestedDetails,
    callReason, callSubReason, qualityFollowUpDate, callRetry, notes, callbackDate, enableFollowUp,
    dmName, dmPhone, dmScheduleToggle, dmScheduleDate, otherScheduleToggle, otherScheduleDate
  } = wizardState;

  // Helper wrappers for JSX
  const setCallConn = (v: any) => dispatchWizard({ type: "SET", field: "callConn", value: v });
  const setCallReach = (v: any) => dispatchWizard({ type: "SET", field: "callReach", value: v });
  const setCallInterest = (v: any) => dispatchWizard({ type: "SET", field: "callInterest", value: v });
  const setInterestedIntro = (v: any) => dispatchWizard({ type: "SET", field: "interestedIntro", value: v });
  const setInterestedDetails = (v: any) => dispatchWizard({ type: "SET", field: "interestedDetails", value: v });
  const setCallReason = (v: any) => dispatchWizard({ type: "SET", field: "callReason", value: v });
  const setCallSubReason = (v: any) => dispatchWizard({ type: "SET", field: "callSubReason", value: v });
  const setQualityFollowUpDate = (v: any) => dispatchWizard({ type: "SET", field: "qualityFollowUpDate", value: v });
  const setCallRetry = (v: any) => dispatchWizard({ type: "SET", field: "callRetry", value: v });
  const setNotes = (v: any) => dispatchWizard({ type: "SET", field: "notes", value: v });
  const setCallbackDate = (v: any) => dispatchWizard({ type: "SET", field: "callbackDate", value: v });
  const setEnableFollowUp = (v: any) => dispatchWizard({ type: "SET", field: "enableFollowUp", value: v });
  const setDmName = (v: any) => dispatchWizard({ type: "SET", field: "dmName", value: v });
  const setDmPhone = (v: any) => dispatchWizard({ type: "SET", field: "dmPhone", value: v });
  const setDmScheduleToggle = (v: any) => dispatchWizard({ type: "SET", field: "dmScheduleToggle", value: v });
  const setDmScheduleDate = (v: any) => dispatchWizard({ type: "SET", field: "dmScheduleDate", value: v });
  const setOtherScheduleToggle = (v: any) => dispatchWizard({ type: "SET", field: "otherScheduleToggle", value: v });
  const setOtherScheduleDate = (v: any) => dispatchWizard({ type: "SET", field: "otherScheduleDate", value: v });
  const setQuestionnaire = (v: any) => dispatchWizard({ type: "SET", field: "questionnaire", value: typeof v === "function" ? v(wizardState.questionnaire) : v });

  const resetWizard = () => {
    setOutcome("");
    dispatchWizard({ type: "RESET" });
  };

  // Estimation Calculator Dialog
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcLoading, setCalcLoading] = useState(false);
  const [mantris, setMantris] = useState<any[]>([]);
  const [selectedMantriId, setSelectedMantriId] = useState<string>("");
  const [approxLiter, setApproxLiter] = useState<number>(5);

  // Quick Call Search & Queue
  const [qcSearch, setQcSearch] = useState("");
  const [qcResults, setQcResults] = useState<any[]>([]);
  const [qcSearching, setQcSearching] = useState(false);
  const [qcSelectedIds, setQcSelectedIds] = useState<Set<number>>(new Set());
  const [qcQueue, setQcQueue] = useState<any[]>([]);
  const [qcCurrentIndex, setQcCurrentIndex] = useState(0);
  const [qcDialogOpen, setQcDialogOpen] = useState(false);
  const isQuickCall = qcDialogOpen && qcQueue.length > 0;

  useEffect(() => {
    if (dialogOpen || qcDialogOpen) {
      let targetId = null;
      if (orderCallItem) targetId = orderCallItem.customer_id;
      else if (isQuickCall && qcQueue[qcCurrentIndex]) targetId = qcQueue[qcCurrentIndex].customer_id;
      else if (activeItem) targetId = activeItem.customer_id;

      if (targetId) {
        setDialogHistory(null);
        setDialogHistoryLoading(true);
        customerAPI.getSummary(targetId)
          .then(data => setDialogHistory(data))
          .catch(() => setDialogHistory(null))
          .finally(() => setDialogHistoryLoading(false));
      }
    }
  }, [dialogOpen, qcDialogOpen, activeItem, orderCallItem, isQuickCall, qcCurrentIndex, qcQueue]);

  // Drag & Drop state for assignment cards
  const dragIndexRef = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [isDraggingCard, setIsDraggingCard] = useState(false);

  const handleDragStart = (e: DragEvent<HTMLDivElement>, index: number) => {
    dragIndexRef.current = index;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));

    // Create a custom drag ghost image styled blue
    const original = e.currentTarget;
    const clone = original.cloneNode(true) as HTMLElement;
    const rect = original.getBoundingClientRect();

    clone.style.cssText = `
      position: fixed;
      top: -9999px;
      left: -9999px;
      width: ${rect.width}px;
      background-color: ${isDark ? "#1d4ed8" : "#dbeafe"} !important;
      border: 2px solid #2563eb !important;
      border-left: 4px solid #2563eb !important;
      border-radius: 8px;
      box-shadow: 0 4px 24px rgba(37, 99, 235, 0.35);
      opacity: 1;
      pointer-events: none;
      z-index: -1;
    `;
    document.body.appendChild(clone);
    e.dataTransfer.setDragImage(clone, e.clientX - rect.left, e.clientY - rect.top);

    // Remove the clone after browser captures the image
    setTimeout(() => {
      document.body.removeChild(clone);
      setIsDraggingCard(true);
    }, 0);
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>, index: number) => {
    e.preventDefault();
    if (dragIndexRef.current !== null && dragIndexRef.current !== index) {
      setDragOverIndex(index);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>, dropIndex: number) => {
    e.preventDefault();
    const fromIndex = dragIndexRef.current;
    if (fromIndex === null || fromIndex === dropIndex) {
      setDragOverIndex(null);
      setIsDraggingCard(false);
      dragIndexRef.current = null;
      return;
    }
    const next = [...assignments];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(dropIndex, 0, moved);
    setAssignments(next);
    setDragOverIndex(null);
    setIsDraggingCard(false);
    dragIndexRef.current = null;
    // Persist the new order so it survives tab switches / re-fetches.
    automationAPI.reorderAssignments(next.map(a => a.assignment_id))
      .catch(err => console.error("Failed to persist reorder:", err));
  };

  const handleDragEnd = () => {
    setDragOverIndex(null);
    setIsDraggingCard(false);
    dragIndexRef.current = null;
  };



  // ── CSV Download ─────────────────────────────────────────
  const handleDownloadCSV = (data: any[], filename: string) => {
    if (!data || !data.length) {
      setToast({ msg: "No data to download", sev: "info" });
      return;
    }
    const headers = ["Name", "Mobile", "Village", "Status", "Priority", "Notes", "Last Call Date"];
    const csvRows = [headers.join(",")];
    data.forEach(item => {
      const row = [
        `"${(item.name || '').replace(/"/g, '""')}"`,
        `"${item.mobile || ''}"`,
        `"${(item.village || '').replace(/"/g, '""')}"`,
        `"${item.status || ''}"`,
        `"${item.priority_label || item.priority || ''}"`,
        `"${(item.notes || '').replace(/"/g, '""')}"`,
        `"${item.last_call?.created_at ? new Date(item.last_call.created_at).toLocaleDateString() : (item.updated_at ? new Date(item.updated_at).toLocaleDateString() : '')}"`
      ];
      csvRows.push(row.join(","));
    });
    const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${filename}_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadCalledCSV = async () => {
    try {
      const res = await automationAPI.getMyAssignments({ status: "completed", page: 1, limit: 1000, from_date: calledFromDate || undefined, to_date: calledToDate || undefined });
      handleDownloadCSV(res.assignments || [], "Called_List");
    } catch (e) {
      setToast({ msg: "Failed to export data", sev: "error" });
    }
  };

  const downloadToCallCSV = async () => {
    try {
      const res = await automationAPI.getMyAssignments({ status: "Pending", page: 1, limit: 1000 });
      let fetched = res.assignments || [];
      fetched = fetched.filter((a: Assignment) => a.reason !== "Scheduled Callback");
      handleDownloadCSV(fetched, "To_Call_List");
    } catch (e) {
      setToast({ msg: "Failed to export data", sev: "error" });
    }
  };

  // ── Data ────────────────────────────────────────────────
  const load = useCallback(async (page = 1) => {
    if (tab === 2 || tab === 3) return;
    try {
      setLoading(true);
      setError(null);
      const status = tab === 0 ? "Pending" : "completed";
      const from_date = tab === 1 ? calledFromDate || undefined : undefined;
      const to_date = tab === 1 ? calledToDate || undefined : undefined;
      const res = await automationAPI.getMyAssignments({ status, page, limit: 20, from_date, to_date });
      let fetched = res.assignments || [];
      // Tab 0 (To Call): exclude Scheduled Callback entries — those belong in Follow-ups
      if (tab === 0) {
        fetched = fetched.filter((a: Assignment) => a.reason !== "Scheduled Callback");
      }

      // Called tab: sort newest-first by last call / completion time.
      // (To Call tab keeps the persisted drag-and-drop order, so it is not re-sorted here.)
      if (tab === 1) {
        const getTime = (a: any) => new Date(a.last_call?.created_at || a.updated_at || a.assigned_date || 0).getTime();
        fetched.sort((a: any, b: any) => getTime(b) - getTime(a));
      }

      setAssignments(fetched);
      setPagination(res.pagination || { page: 1, limit: 20, total: 0, total_pages: 1 });
    } catch (e: any) {
      setError(e?.message || "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [tab, calledFromDate, calledToDate]);
  const fetchSummary = useCallback(async () => {
    try {
      const s = await automationAPI.getCallingSummary();
      setSummary(s);
    } catch (e) {
      console.error("Failed to fetch summary");
    }
  }, []);

  useEffect(() => {
    fetchSummary();
    const interval = setInterval(() => {
      // Skip background polls to save bandwidth
      if (!document.hidden) fetchSummary();
    }, 30000);
    return () => clearInterval(interval);
  }, [fetchSummary]);

  const loadCallbacks = useCallback(async () => {
    try {
      const res = await automationAPI.getMyCallbacks(followbackDateFilter || undefined);
      setCallbacks(res);
    } catch (e) {
      console.error(e);
    }
  }, [followbackDateFilter]);

  const loadConfirmationOrders = useCallback(async () => {
    try {
      setTab3Loading(true);
      const res = await telecallerOrderAPI.getMyConfirmationCalls(confirmationDateFilter || undefined);
      setConfirmationOrders(res);
    } catch (e) {
      console.error(e);
    } finally {
      setTab3Loading(false);
    }
  }, [confirmationDateFilter]);

  useEffect(() => {
    if (tab === 2) loadCallbacks();
    if (tab === 3 && role === "telecaller") loadConfirmationOrders();
  }, [tab, role, loadCallbacks, loadConfirmationOrders]);

  useEffect(() => {
    if (tab !== 3 || role !== "telecaller") return;
    const interval = setInterval(() => {
      // Skip background polls to save bandwidth
      if (!document.hidden) loadConfirmationOrders();
    }, 30000);
    return () => clearInterval(interval);
  }, [tab, role, loadConfirmationOrders]);
  
  const openApprovalDialog = (order: any) => {
    setOrderToApprove(order);
    setOrderFollowUpEnabled(true);
    const defaultDate = new Date();
    defaultDate.setDate(defaultDate.getDate() + 3);
    defaultDate.setHours(11, 0, 0, 0);
    setOrderFollowUpDate(formatDateTimeLocal(defaultDate));
    setOrderFollowUpNotes("Check product delivery and condition");
    setApprovalDialogOpen(true);
  };

  const handleApproveOrder = async (orderId: number, followUp?: { callback_date?: string; callback_notes?: string }) => {
    try {
      setProcessingOrder(orderId);
      await telecallerOrderAPI.telecallerConfirm(orderId, followUp);
      setToast({
        msg: followUp ? "Order Approved & Follow-Up Scheduled!" : "Order Confirmed & Sent to Sales Manager",
        sev: "success"
      });
      // Optimistically remove card, then reload to keep list fresh
      setConfirmationOrders(prev => prev.filter(o => o.order_id !== orderId));
      setApprovalDialogOpen(false);
      setOrderToApprove(null);
      loadConfirmationOrders();
      loadCallbacks();
      fetchSummary();
    } catch (e: any) {
      setToast({ msg: e?.response?.data?.detail || "Failed to approve", sev: "error" });
    } finally {
      setProcessingOrder(null);
    }
  };

  const handleRejectOrder = async (orderId: number) => {
    try {
      setProcessingOrder(orderId);
      await telecallerOrderAPI.reject(orderId, "Rejected from Calling List");
      setToast({ msg: "Order Rejected", sev: "success" });
      setConfirmationOrders(prev => prev.filter(o => o.order_id !== orderId));
      loadConfirmationOrders();
      fetchSummary();
    } catch (e: any) {
      setToast({ msg: e?.response?.data?.detail || "Failed to reject", sev: "error" });
    } finally {
      setProcessingOrder(null);
    }
  };

  useEffect(() => { load(1); }, [load]);

  // Support tab param from notification URL (e.g. ?tab=2)
  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam !== null) {
      const parsedTab = parseInt(tabParam, 10);
      if (!isNaN(parsedTab) && parsedTab >= 0 && parsedTab <= 3) {
        setTab(parsedTab);
      }
    }
  }, [searchParams]);

  // Auto-open call dialog if ?open=<assignment_id> is in the URL (from notification deep-link)
  useEffect(() => {
    const openId = searchParams.get("open");
    if (!openId) return;

    // First check in assignments
    const target = assignments.find(a => String(a.assignment_id) === openId);
    if (target && !dialogOpen) {
      setActiveItem(target);
      setOutcome("");
      setNotes("");
      setCallbackDate("");
      setDialogOpen(true);
      return;
    }

    // Also check in callbacks
    const targetCb = callbacks.find(c => String(c.assignment_id) === openId);
    if (targetCb && !dialogOpen) {
      setCallbackCallItem(targetCb);
      setActiveItem({
        assignment_id: targetCb.assignment_id,
        customer_id: targetCb.customer_id,
        user_email: targetCb.user_email,
        status: targetCb.status || "Pending",
        priority: targetCb.priority || "Medium",
        reason: targetCb.reason || "Scheduled Callback",
        assigned_date: targetCb.assigned_date,
        notes: targetCb.notes,
        name: targetCb.name,
        mobile: targetCb.mobile,
        village: targetCb.village,
        entity_type: targetCb.entity_type || "customer",
      });
      setOutcome("");
      setNotes("");
      setCallbackDate("");
      setDialogOpen(true);
    }
  }, [searchParams, assignments, callbacks, dialogOpen]);

  // Quick Call Search Debounce
  useEffect(() => {
    if (qcSearch.trim().length === 0) {
      setQcResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setQcSearching(true);
      try {
        let res;
        if (role === "sales_manager") {
          res = await distributorAPI.search(qcSearch);
        } else {
          res = await customerAPI.search(qcSearch);
        }
        setQcResults(res?.data || []);
      } catch (err) {
        console.error("QC Search error:", err);
      } finally {
        setQcSearching(false);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [qcSearch, role]);



  // ── Handlers ────────────────────────────────────────────
  const openCalculator = async () => {
    setCalcOpen(true);
    if (mantris.length === 0) {
      setCalcLoading(true);
      try {
        const data = await distributorAPI.getForCalculator();
        setMantris(data || []);
      } catch (err) {
        setToast({ msg: "Failed to load mantris", sev: "error" });
      } finally {
        setCalcLoading(false);
      }
    }
  };

  const openHistoryDialog = (a: Assignment) => {
    setHistoryItem(a);
    setHistoryOpen(true);
    setCustomerSummary(null);
    setSummaryLoading(true);
    customerAPI.getSummary(a.customer_id)
      .then(setCustomerSummary)
      .catch(() => console.error("Summary load fail"))
      .finally(() => setSummaryLoading(false));
  };

  const handleCallButton = async (e: React.MouseEvent, a: Assignment) => {
    e.stopPropagation();
    if (a.mobile) window.open(`tel:${a.mobile}`, "_self");
    if (isTelecaller && user?.email) {
      startTrackedCall(user.email, {
        assignmentId: a.assignment_id,
        entityId: a.customer_id,
        entityType: a.entity_type,
        customerName: displayName(a),
        mobile: a.mobile,
      });
    }
    
    // Start backend timer
    try {
      await automationAPI.startCallTimer(a.assignment_id);
    } catch (err) {
      console.error("Failed to start timer", err);
    }

    // The dialog history is now automatically fetched by a useEffect when dialogOpen becomes true

    setTimeout(() => {
      setActiveItem(a);
      setCallbackCallItem(null);
      setOrderCallItem(null);
      setOutcome("");
      dispatchWizard({ type: "RESET" });
      setDialogOpen(true);
    }, 400);
  };

  // Open call dialog for a follow-up item (it IS a regular assignment, just flagged as Scheduled Callback)
  const handleFollowupCallButton = async (e: React.MouseEvent, item: any) => {
    e.stopPropagation();
    if (item.mobile) window.open(`tel:${item.mobile}`, "_self");
    if (isTelecaller && user?.email) {
      startTrackedCall(user.email, {
        assignmentId: item.assignment_id,
        entityId: item.customer_id,
        entityType: item.entity_type,
        customerName: displayName(item),
        mobile: item.mobile,
      });
    }
    try {
      await automationAPI.startCallTimer(item.assignment_id);
    } catch (err) {
      console.error("Failed to start call timer", err);
    }
    setTimeout(() => {
      setActiveItem(item as Assignment);
      setCallbackCallItem(item);
      setOrderCallItem(null);
      setOutcome("");
      dispatchWizard({ type: "RESET" });
      setDialogOpen(true);
    }, 400);
  };

  // Open call dialog for an order confirmation item
  const handleOrderConfirmationCallButton = (e: React.MouseEvent, order: any) => {
    e.stopPropagation();
    if (order.customer_mobile) window.open(`tel:${order.customer_mobile}`, "_self");
    const entityType = order.customer_type?.toLowerCase() === "mantri" ? "distributor" : "customer";
    if (isTelecaller && user?.email) {
      startTrackedCall(user.email, {
        entityId: order.customer_id,
        entityType,
        customerName: order.customer_name,
        mobile: order.customer_mobile,
      });
    }
    if (order.customer_id) {
      automationAPI.startCallTimer({ entity_id: order.customer_id, entity_type: entityType }).catch(() => {});
    }
    setTimeout(() => {
      setOrderCallItem(order);
      setCallbackCallItem(null);
      setActiveItem(null);
      setOutcome("");
      dispatchWizard({ type: "RESET" });
      setDialogOpen(true);
    }, 400);
  };

  // Submit outcome for order confirmation calls (log adhoc then optionally reload)
  const submitOrderCallOutcome = async () => {
    if (!orderCallItem || !outcome) return;
    if (outcome === "callback" && !callbackDate) {
      setToast({ msg: "Please select a date for the follow-up.", sev: "error" });
      return;
    }
    try {
      setSubmitting(true);
      const entityType = orderCallItem.customer_type?.toLowerCase() === "mantri" ? "distributor" : "customer";
      const orderCallNotes = appendUnlockedOverrunNote(notes || "");
      const res = await automationAPI.logAdhocCall({
        entity_id: orderCallItem.customer_id,
        entity_type: entityType,
        call_outcome: outcome,
        notes: orderCallNotes,
        callback_date: outcome === "callback" ? (callbackDate ? `${callbackDate}+05:30` : undefined) : undefined,
      });
      finalizeCallLockOnSubmit(res, {
        entityId: orderCallItem.customer_id,
        entityType,
        customerName: orderCallItem.customer_name,
        mobile: orderCallItem.customer_mobile,
      });
      setToast({ msg: "Call logged successfully", sev: "success" });
      setDialogOpen(false);
      setOrderCallItem(null);
      loadConfirmationOrders();
      fetchSummary();
    } catch (e: any) {
      setToast({ msg: e?.response?.data?.detail || "Failed to log call", sev: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  const submitOutcome = async () => {
    let finalOutcome = outcome;
    let finalNotes = notes || "";

    // Determine if the user explicitly clicked "Take Order" before resolving wizard state.
    // outcome is set to "take_order" by the Take Order button before this function is called.
    const isTakeOrder = outcome === "take_order";

    if (callConn) {
      if (callConn === "connected") {
        if (callReach === "reached") {
          // If Take Order was explicitly chosen, override finalOutcome now.
          const qNotes = formatQuestionnaireNotes(wizardState.questionnaire);
          const qSuffix = qNotes ? ` | ${qNotes}` : "";
          if (isTakeOrder) {
            finalOutcome = "take_order";
            finalNotes = `[Customer Reached - Interested - Take Order] Intro F.S. Calcival: ${interestedIntro ? 'Yes' : 'No'} | Details: ${interestedDetails}${qSuffix} | ${finalNotes}`;
          } else if (callInterest === "interested") {
            finalOutcome = "connected";
            finalNotes = `[Customer Reached - Interested] Intro F.S. Calcival: ${interestedIntro ? 'Yes' : 'No'} | Details: ${interestedDetails}${qSuffix} | ${finalNotes}`;
          } else if (callInterest === "not_interested") {
            finalOutcome = "connected";
            let reasonText = callReason;
            if (callReason === "Quality Concern" && qualityFollowUpDate) {
               reasonText += ` (Follow up: ${qualityFollowUpDate.replace("T", " ")})`;
            }
            if (callReason === "Decision Maker") {
               reasonText += ` - Name: ${dmName}, Phone: +91${dmPhone}`;
               if (dmScheduleToggle && dmScheduleDate) {
                  reasonText += ` (Follow up: ${dmScheduleDate.replace("T", " ")})`;
               }
            }
            if (callReason === "Other") {
               if (otherScheduleToggle && otherScheduleDate) {
                  reasonText += ` (Follow up: ${otherScheduleDate.replace("T", " ")})`;
               }
            }
            finalNotes = `[Customer Reached - Not Interested] Reason: ${reasonText} ${callReason !== "Decision Maker" && callSubReason ? `- ${callSubReason}` : ""}${qSuffix} | ${finalNotes}`;
          } else return;
        } else if (callReach === "not_reached") {
          finalOutcome = "not_reachable";
          finalNotes = `[Customer Not Reached - ${callReason}] | ${finalNotes}`;
        } else return;
      } else if (callConn === "not_connected") {
        if (callRetry === "retry") {
          finalOutcome = "callback";
          finalNotes = `[Call Not Connected - Retry] | ${finalNotes}`;
        } else if (callRetry === "close") {
          finalOutcome = "not_reachable";
          finalNotes = `[Call Not Connected - Close] | ${finalNotes}`;
        } else return;
      }
    }

    if (!finalOutcome) return;

    if (!isQuickCall && !activeItem && !orderCallItem) return;

    const followUpDateToSubmit = (enableFollowUp && callbackDate)
      ? (callbackDate.includes("+") ? callbackDate : `${callbackDate}+05:30`)
      : (finalOutcome === "callback" && callbackDate)
        ? (callbackDate.includes("+") ? callbackDate : `${callbackDate}+05:30`)
        : (callReason === "Quality Concern" && qualityFollowUpDate)
          ? `${qualityFollowUpDate}+05:30`
          : (callReason === "Decision Maker" && dmScheduleToggle && dmScheduleDate)
            ? `${dmScheduleDate}+05:30`
            : (callReason === "Other" && otherScheduleToggle && otherScheduleDate)
              ? `${otherScheduleDate}+05:30`
              : undefined;

    if (enableFollowUp && !callbackDate) {
      setToast({ msg: "Please select a date and time for the follow-up.", sev: "error" });
      setSubmitting(false);
      return;
    }

    if (finalOutcome === "callback" && !callbackDate) {
      setToast({ msg: "Please select a date for the follow-up.", sev: "error" });
      setSubmitting(false);
      return;
    }

    if (followUpDateToSubmit && callbackDate) {
      finalNotes += ` | [Follow-up: ${callbackDate.replace("T", " ")}]`;
    }

    if (finalOutcome === "take_order") {
      return handleTakeOrder();
    }
    try {
      setSubmitting(true);
      const surveyJson = cleanQuestionnaireData(wizardState.questionnaire) || undefined;
      finalNotes = appendUnlockedOverrunNote(finalNotes);
      if (isQuickCall) {
        // Quick call logging
        const qcItem = qcQueue[qcCurrentIndex];
        const entityType = role === "sales_manager" ? "distributor" : "customer";
        const entityId = entityType === "customer" ? qcItem.customer_id : qcItem.entity_id;
        const res = await automationAPI.logAdhocCall({
          entity_id: entityId,
          entity_type: entityType,
          call_outcome: finalOutcome,
          notes: finalNotes,
          callback_date: followUpDateToSubmit,
          survey_data: surveyJson,
        });
        finalizeCallLockOnSubmit(res, {
          entityId,
          entityType,
          customerName: qcItem.name,
          mobile: qcItem.mobile,
        });
        setToast({ msg: "Call logged successfully", sev: "success" });
        // Next in queue
        if (qcCurrentIndex < qcQueue.length - 1) {
          const nextIdx = qcCurrentIndex + 1;
          const nextItem = qcQueue[nextIdx];
          if (nextItem) {
            const nextEntityType = role === "sales_manager" ? "distributor" : "customer";
            const nextEntityId = nextEntityType === "customer" ? nextItem.customer_id : nextItem.entity_id;
            if (isTelecaller && user?.email) {
              startTrackedCall(user.email, {
                entityId: nextEntityId,
                entityType: nextEntityType,
                customerName: nextItem.name,
                mobile: nextItem.mobile,
              });
            }
            if (nextEntityId) {
              automationAPI.startCallTimer({ entity_id: nextEntityId, entity_type: nextEntityType }).catch(() => {});
            }
          }
          setQcCurrentIndex(nextIdx);
          setOutcome("");
          dispatchWizard({ type: "RESET" });
          setSubmitting(false);
          return;
        } else {
          // Finished queue
          setQcDialogOpen(false);
          setQcQueue([]);
          setQcSelectedIds(new Set());
          setQcSearch("");
          load(pagination.page);
        }
      } else {
        const res = await automationAPI.updateCallStatus(
          activeItem!.assignment_id, 
          finalOutcome, 
          finalNotes, 
          followUpDateToSubmit,
          surveyJson
        );
        finalizeCallLockOnSubmit(res, {
          assignmentId: activeItem!.assignment_id,
          entityId: activeItem!.customer_id,
          entityType: activeItem!.entity_type,
          customerName: displayName(activeItem!),
          mobile: activeItem!.mobile,
        });
        setToast({ msg: "Call logged successfully", sev: "success" });
        setDialogOpen(false);
        setCallbackCallItem(null);
        // If this was a followup call, reload the followups list too
        if (callbackCallItem) {
          loadCallbacks();
        }
        load(pagination.page);
        fetchSummary();
      }
    } catch (e: any) {
      setToast({ msg: e?.response?.data?.detail || "Failed", sev: "error" });
    } finally { setSubmitting(false); }
  };

  const toggleQcSelection = (item: any) => {
    const id = role === "sales_manager" ? item.entity_id : item.customer_id;
    setQcSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startQuickCallQueue = () => {
    if (qcSelectedIds.size === 0) return;
    const selectedItems = qcResults.filter(r => qcSelectedIds.has(role === "sales_manager" ? r.entity_id : r.customer_id));
    if (selectedItems.length === 0) return;
    const firstItem = selectedItems[0];
    const firstEntityType = role === "sales_manager" ? "distributor" : "customer";
    const firstEntityId = firstEntityType === "customer" ? firstItem?.customer_id : firstItem?.entity_id;
    if (isTelecaller && user?.email) {
      startTrackedCall(user.email, {
        entityId: firstEntityId,
        entityType: firstEntityType,
        customerName: firstItem?.name,
        mobile: firstItem?.mobile,
      });
    }
    if (firstEntityId) {
      automationAPI.startCallTimer({ entity_id: firstEntityId, entity_type: firstEntityType }).catch(() => {});
    }
    setQcQueue(selectedItems);
    setQcCurrentIndex(0);
    setOutcome("");
    dispatchWizard({ type: "RESET" });
    setQcDialogOpen(true);
  };

  // Take Order Dialog
  const [orderDialogOpen, setOrderDialogOpen] = useState(false);
  const [orderProducts, setOrderProducts] = useState<any[]>([]);
  const [orderItems, setOrderItems] = useState<{ product_id: number; product_name: string; quantity: number; rate: number; amount: number }[]>([]);
  const [orderNotes, setOrderNotes] = useState("");
  const [orderLoading, setOrderLoading] = useState(false);
  const [productsList, setProductsList] = useState<any[]>([]);

  const handleTakeOrder = async () => {
    const isQuickCall = qcQueue.length > 0 && qcDialogOpen;
    const targetItem = isQuickCall ? qcQueue[qcCurrentIndex] : activeItem;
    if (!targetItem) return;

    if (isQuickCall) {
      setActiveItem(targetItem);
    }

    try {
      setSubmitting(true);
      const qNotes = formatQuestionnaireNotes(wizardState.questionnaire);
      const callLogNotes = appendUnlockedOverrunNote([
        notes || "Initiating Order",
        interestedIntro ? "Intro F.S. Calcival: Yes" : "",
        interestedDetails ? `Details: ${interestedDetails}` : "",
        qNotes,
      ].filter(Boolean).join(" | "));

      const surveyJson = cleanQuestionnaireData(wizardState.questionnaire) || undefined;
      const followUpDateToSubmit = (enableFollowUp && callbackDate)
        ? (callbackDate.includes("+") ? callbackDate : `${callbackDate}+05:30`)
        : undefined;

      if (targetItem.assignment_id) {
        const res = await automationAPI.updateCallStatus(targetItem.assignment_id, "connected", callLogNotes, followUpDateToSubmit, surveyJson);
        finalizeCallLockOnSubmit(res, {
          assignmentId: targetItem.assignment_id,
          entityId: targetItem.customer_id,
          entityType: targetItem.entity_type,
          customerName: displayName(targetItem),
          mobile: targetItem.mobile,
        });
      } else {
        const entityType = role === "sales_manager" ? "distributor" : "customer";
        const entityId = entityType === "customer" ? targetItem.customer_id : targetItem.entity_id;
        const res = await automationAPI.logAdhocCall({
          entity_id: entityId,
          entity_type: entityType,
          call_outcome: "take_order",
          notes: callLogNotes,
          callback_date: followUpDateToSubmit,
          survey_data: surveyJson,
        });
        finalizeCallLockOnSubmit(res, {
          entityId,
          entityType,
          customerName: displayName(targetItem),
          mobile: targetItem.mobile,
        });
      }
      setDialogOpen(false);
      setQcDialogOpen(false);

      if (productsList.length === 0) {
        try {
          const prods = await productAPI.getAll();
          setProductsList(Array.isArray(prods) ? prods : (prods?.data || []));
        } catch (e) {
          setToast({ msg: "Failed to load products", sev: "error" });
          setSubmitting(false);
          return;
        }
      }

      const targetRegion = targetItem?.state || "Gujarat";
      const targetCategory = role === "sales_manager" ? "Mantri" : (targetItem?.customer_type || "Sabhasad");

      setOrderItems([{ product_id: 0, product_name: "", quantity: 1, rate: 0, amount: 0 }]);
      setOrderNotes("");
      setOrderDate("");
      setOrderDialogOpen(true);
    } catch (e: any) {
      setToast({ msg: e?.response?.data?.detail || "Failed to log call before taking order.", sev: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  const submitTelecallerOrder = async () => {
    if (!activeItem) return;
    const validItems = orderItems.filter(i => i.product_id && i.quantity > 0 && i.rate > 0);
    if (validItems.length === 0) {
      setToast({ msg: "Please add at least one valid product", sev: "error" });
      return;
    }
    if (!orderDate) {
      setToast({ msg: "Please select an Order Confirmation Date", sev: "error" });
      return;
    }
    const selectedDate = new Date(orderDate);
    const minDate = new Date(Date.now() - 30 * 60 * 1000);
    if (selectedDate < minDate) {
      setToast({ msg: "Confirmation date cannot be older than 30 minutes", sev: "error" });
      return;
    }
    const finalConfirmationDate = `${orderDate.substring(0, 16)}+05:30`;

    try {
      setOrderLoading(true);
      const orderData = {
        customer_type: role === "sales_manager" ? "Mantri" : "Sabhasad",
        customer_id: activeItem.customer_id,
        customer_name: activeItem.name || "Unknown",
        customer_mobile: activeItem.mobile || "",
        customer_village: activeItem.village || "",
        products: validItems.map(i => ({
          product_id: i.product_id,
          product_name: i.product_name,
          quantity: i.quantity,
          rate: i.rate,
          amount: i.amount,
        })),
        notes: orderNotes ? `${orderNotes} [Order Confirmation Call]` : "[Order Confirmation Call]",
        confirmation_date: finalConfirmationDate,
      };
      await telecallerOrderAPI.create(orderData);

      // The assignment was already marked "connected" by handleTakeOrder.
      // Append the "[Order Placed]" note to the call log via ad-hoc call (idempotent),
      // which writes a fresh call_logs entry without re-touching the now-completed assignment.
      try {
        await automationAPI.logAdhocCall({
          entity_id: activeItem.customer_id,
          entity_type: "distributor",
          call_outcome: "connected",
          notes: orderNotes ? `${orderNotes} [Order Placed]` : "[Order Placed]",
        });
      } catch (logErr: any) {
        // Non-fatal: order was created successfully; failure to log an extra note shouldn't block
        console.warn("Ad-hoc log for placed order failed (non-fatal):", logErr?.message);
      }

      setToast({ msg: "Order submitted for approval!", sev: "success" });
      setOrderDialogOpen(false);
      load(pagination.page);
      fetchSummary();
    } catch (e: any) {
      setToast({ msg: e?.response?.data?.detail || "Failed to submit order", sev: "error" });
    } finally {
      setOrderLoading(false);
    }
  };



  // ── Styles ──────────────────────────────────────────────
  const surface = isDark ? "#1e1e2e" : "#ffffff";
  const surfaceMuted = isDark ? "#262637" : "#f8fafc";
  const border = isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";

  return (
    <Box sx={{ width: "100%", maxWidth: "none", mx: 0 }}>
      {/* ── Header ── */}
      <Box sx={{ mb: 3 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
          <Box>
            <Typography variant="h5" sx={{ fontWeight: 800, letterSpacing: -0.5 }}>
              {t("callingList.title", "Calling List")}
            </Typography>
            <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.25 }}>
              {new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", year: "numeric" })}
            </Typography>
          </Box>
          <Stack direction="row" spacing={1}>
            <Button
              variant={showPerformance ? "contained" : "outlined"}
              size="small"
              onClick={() => setShowPerformance(!showPerformance)}
              startIcon={<TrendingUpIcon />}
              sx={{
                borderRadius: 2,
                fontWeight: 700,
                textTransform: "none",
                color: showPerformance ? "#fff" : "#16a34a",
                bgcolor: showPerformance ? "#16a34a" : alpha("#16a34a", 0.05),
                border: `2px solid ${alpha("#16a34a", 0.3)}`,
                px: 2,
                "&:hover": {
                  bgcolor: showPerformance ? "#15803d" : alpha("#16a34a", 0.1),
                  border: `2px solid #16a34a`,
                },
              }}
            >
              {showPerformance ? "Hide Performance" : "My Performance"}
            </Button>
            <Tooltip title="Estimation Calculator">
              <Button
                variant="outlined"
                onClick={openCalculator}
                startIcon={<CalculateIcon />}
                sx={{
                  borderRadius: 2,
                  fontWeight: 700,
                  textTransform: "none",
                  color: "#2563eb",
                  border: `2px solid ${alpha("#2563eb", 0.3)}`,
                  bgcolor: alpha("#2563eb", 0.05),
                  px: 2,
                  "&:hover": {
                    border: `2px solid #2563eb`,
                    bgcolor: alpha("#2563eb", 0.1),
                  }
                }}
              >
                Calculator
              </Button>
            </Tooltip>
            <Tooltip title="How to use this page">
              <IconButton size="medium" onClick={() => setHelpOpen(true)} sx={{ border: `1px solid ${border}`, borderRadius: 2, color: "#2563eb" }}>
                <HelpIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <IconButton size="medium" onClick={() => load(1)} disabled={loading} sx={{ border: `1px solid ${border}`, borderRadius: 2 }}>
              <RefreshIcon fontSize="small" />
            </IconButton>
          </Stack>
        </Stack>


      </Box>

      {/* ── My Performance & Working Hours Drawer ── */}
      <Collapse in={showPerformance} unmountOnExit sx={{ mb: 2.5 }}>
        <MyPerformanceWidget />
      </Collapse>

      {/* ── Stats ── */}
      <Stack direction="row" spacing={2} sx={{ mb: 2.5 }}>
        {([
          { label: t("callingList.total", "Total"), value: (summary.to_call || 0) + (summary.called || 0), color: "#2563eb", icon: <AssignmentIcon sx={{ fontSize: 18 }} /> },
          { label: t("callingList.pending", "Pending"), value: summary.to_call ?? 0, color: "#ea580c", icon: <PhoneIcon sx={{ fontSize: 18 }} /> },
          { label: t("callingList.completed", "Completed"), value: summary.called ?? 0, color: "#16a34a", icon: <CheckIcon sx={{ fontSize: 18 }} /> },
        ] as const).map(s => (
          <Paper
            key={s.label}
            sx={{
              flex: 1,
              p: 2,
              borderRadius: 2.5,
              border: `1px solid ${border}`,
              bgcolor: surface,
              display: "flex",
              alignItems: "center",
              gap: 1.5,
            }}
          >
            <Box sx={{ width: 34, height: 34, borderRadius: 2, bgcolor: alpha(s.color, 0.1), color: s.color, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {s.icon}
            </Box>
            <Box>
              <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500, lineHeight: 1 }}>{s.label}</Typography>
              <Typography variant="h6" translate="no" className="notranslate" sx={{ fontWeight: 800, lineHeight: 1.2 }}>{s.value}</Typography>
            </Box>
          </Paper>
        ))}
      </Stack>

      {/* ── Quick Call Search ── */}
      <Paper sx={{ mb: 2.5, p: 2, borderRadius: 3, border: `1px solid ${border}`, bgcolor: surface }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5, color: "text.secondary" }}>
          Quick Call Search
        </Typography>
        <Stack direction="row" spacing={2} alignItems="flex-start">
          <TextField
            fullWidth
            size="small"
            placeholder={`Search ${role === "sales_manager" ? "distributors" : "customers"} by name, mobile, or village...`}
            value={qcSearch}
            onChange={e => setQcSearch(e.target.value)}
            InputProps={{
              startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment>,
              endAdornment: qcSearching ? <InputAdornment position="end"><CircularProgress size={16} /></InputAdornment> : null,
              sx: { borderRadius: 2 }
            }}
          />
        </Stack>

        {qcSearch.trim().length > 0 && qcResults.length > 0 && (
          <Box sx={{ mt: 2, border: `1px solid ${border}`, borderRadius: 2, overflow: "hidden" }}>
            <Box sx={{ maxHeight: 200, overflowY: "auto" }}>
              {qcResults.map(res => {
                const id = role === "sales_manager" ? res.entity_id : res.customer_id;
                const isSelected = qcSelectedIds.has(id);
                return (
                  <Box
                    key={id}
                    onClick={() => toggleQcSelection(res)}
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      p: 1,
                      borderBottom: `1px solid ${border}`,
                      cursor: "pointer",
                      bgcolor: isSelected ? alpha("#2563eb", 0.05) : "transparent",
                      "&:hover": { bgcolor: alpha("#2563eb", 0.08) }
                    }}
                  >
                    <Checkbox checked={isSelected} size="small" />
                    <Box sx={{ ml: 1 }}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>{res.name}</Typography>
                      <Typography variant="caption" sx={{ color: "text.secondary" }}>
                        {res.mobile} {res.village ? `· ${res.village}` : ""}
                      </Typography>
                    </Box>
                  </Box>
                );
              })}
            </Box>
            {qcSelectedIds.size > 0 && (
              <Box sx={{ p: 1.5, bgcolor: surfaceMuted, borderTop: `1px solid ${border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {qcSelectedIds.size} selected
                </Typography>
                <Button
                  variant="contained"
                  size="small"
                  onClick={startQuickCallQueue}
                  sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700 }}
                >
                  Save & Log Calls
                </Button>
              </Box>
            )}
          </Box>
        )}
        {qcSearch.trim().length > 0 && !qcSearching && qcResults.length === 0 && (
          <Typography variant="body2" sx={{ color: "text.secondary", mt: 1, px: 1 }}>
            No results found.
          </Typography>
        )}
      </Paper>

      {/* ── Tabs + List ── */}
      <Paper sx={{ borderRadius: 3, border: `1px solid ${border}`, bgcolor: surface, overflow: "hidden", width: "100%" }}>
        <Tabs
          value={tab}
          onChange={(_, v) => setTab(v)}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          sx={{
            px: 2,
            pt: 1,
            "& .MuiTab-root": { textTransform: "none", fontWeight: 600, fontSize: 14, minHeight: 44 },
            "& .MuiTabs-indicator": { height: 3, borderRadius: 2 },
          }}
        >
          <Tab
            label={
              <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                <span>{t("callingList.toCall", "To Call")}</span>
                <Box component="span" sx={{ opacity: 0.5, userSelect: "none" }}>·</Box>
                <Box
                  component="span"
                  translate="no"
                  className="notranslate"
                  sx={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    px: 0.85,
                    py: 0.15,
                    borderRadius: "10px",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    bgcolor: tab === 0
                      ? (isDark ? "rgba(37, 99, 235, 0.35)" : "rgba(37, 99, 235, 0.12)")
                      : (isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)"),
                    color: tab === 0
                      ? (isDark ? "#93c5fd" : "#2563eb")
                      : "text.secondary",
                    minWidth: 20,
                    lineHeight: 1.3,
                  }}
                >
                  {summary.to_call ?? 0}
                </Box>
              </Box>
            }
          />
          <Tab
            label={
              <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                <span>{t("callingList.called", "Called")}</span>
                <Box component="span" sx={{ opacity: 0.5, userSelect: "none" }}>·</Box>
                <Box
                  component="span"
                  translate="no"
                  className="notranslate"
                  sx={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    px: 0.85,
                    py: 0.15,
                    borderRadius: "10px",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    bgcolor: tab === 1
                      ? (isDark ? "rgba(37, 99, 235, 0.35)" : "rgba(37, 99, 235, 0.12)")
                      : (isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)"),
                    color: tab === 1
                      ? (isDark ? "#93c5fd" : "#2563eb")
                      : "text.secondary",
                    minWidth: 20,
                    lineHeight: 1.3,
                  }}
                >
                  {summary.called ?? 0}
                </Box>
              </Box>
            }
          />
          <Tab
            label={
              <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                <span>{t("callingList.followUps", "Follow-ups")}</span>
                <Box component="span" sx={{ opacity: 0.5, userSelect: "none" }}>·</Box>
                <Box
                  component="span"
                  translate="no"
                  className="notranslate"
                  sx={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    px: 0.85,
                    py: 0.15,
                    borderRadius: "10px",
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    bgcolor: tab === 2
                      ? (isDark ? "rgba(37, 99, 235, 0.35)" : "rgba(37, 99, 235, 0.12)")
                      : (isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)"),
                    color: tab === 2
                      ? (isDark ? "#93c5fd" : "#2563eb")
                      : "text.secondary",
                    minWidth: 20,
                    lineHeight: 1.3,
                  }}
                >
                  {summary.callbacks ?? (callbacks?.length || 0)}
                </Box>
              </Box>
            }
          />
          {role === "telecaller" && (
            <Tab
              label={
                <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                  <span>{t("callingList.orderConfirmations", "Order Confirmations")}</span>
                  <Box component="span" sx={{ opacity: 0.5, userSelect: "none" }}>·</Box>
                  <Box
                    component="span"
                    translate="no"
                    className="notranslate"
                    sx={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      px: 0.85,
                      py: 0.15,
                      borderRadius: "10px",
                      fontSize: "0.75rem",
                      fontWeight: 700,
                      bgcolor: tab === 3
                        ? (isDark ? "rgba(37, 99, 235, 0.35)" : "rgba(37, 99, 235, 0.12)")
                        : (isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)"),
                      color: tab === 3
                        ? (isDark ? "#93c5fd" : "#2563eb")
                        : "text.secondary",
                      minWidth: 20,
                      lineHeight: 1.3,
                    }}
                  >
                    {summary.confirmation_calls ?? (confirmationOrders?.length || 0)}
                  </Box>
                </Box>
              }
            />
          )}
        </Tabs>

        <Box sx={{ p: 2, width: "100%", overflowX: "auto" }}>

          {/* ── Tab 2: Followbacks ── */}
          {tab === 2 && (
            <Stack spacing={1} sx={{ minWidth: 0 }}>
              <Box sx={{ p: 2, pb: 0, display: "flex", gap: 2, alignItems: "center", justifyContent: "flex-end" }}>
                <TextField
                  type="date"
                  size="small"
                  label="Filter by Date"
                  value={followbackDateFilter}
                  onChange={(e) => setFollowbackDateFilter(e.target.value)}
                  InputLabelProps={{ shrink: true }}
                />
                {followbackDateFilter && (
                  <Button variant="outlined" size="small" onClick={() => setFollowbackDateFilter("")}>
                    Clear
                  </Button>
                )}
                <Button variant="contained" color="secondary" size="small" startIcon={<DownloadIcon />} onClick={() => handleDownloadCSV(callbacks, "Schedule_List")}>
                  CSV
                </Button>
              </Box>

              {/* Due Today Banner */}
              {(() => {
                const todayStr = new Date().toISOString().slice(0, 10);
                const dueTodayCount = callbacks.filter(c => (c.assigned_date || "").slice(0, 10) === todayStr).length;
                if (dueTodayCount === 0) return null;
                return (
                  <Alert
                    severity="warning"
                    icon={<NotificationsIcon sx={{ color: "#ea580c" }} />}
                    sx={{ mb: 1.5, borderRadius: 2, fontWeight: 600, border: "1px solid rgba(234,88,12,0.3)", bgcolor: alpha("#ea580c", 0.08) }}
                  >
                    🔔 You have <strong>{dueTodayCount} follow-up call{dueTodayCount > 1 ? "s" : ""} scheduled for today</strong>! Please call them at their scheduled time.
                  </Alert>
                );
              })()}

              {callbacks.length === 0 ? (
                <Box sx={{ textAlign: "center", py: 8 }}>
                  <Typography variant="h6" sx={{ color: "text.disabled", fontWeight: 600 }}>No Scheduled Followbacks</Typography>
                  <Typography variant="body2" sx={{ color: "text.disabled", mt: 0.5 }}>
                    Followbacks you schedule will appear here.
                  </Typography>
                </Box>
              ) : (
                callbacks.map(item => (
                  <Box
                    key={item.assignment_id}
                    onClick={() => openHistoryDialog(item)}
                    sx={{
                      p: 2,
                      borderRadius: 2,
                      cursor: "pointer",
                      border: `1px solid ${border}`,
                      borderLeft: `4px solid #ea580c`,
                      bgcolor: isDark ? alpha("#ea580c", 0.05) : alpha("#ea580c", 0.02),
                      display: "flex",
                      alignItems: "center",
                      gap: 2,
                      "&:hover": { borderColor: alpha("#ea580c", 0.3) },
                    }}
                  >
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" sx={{ mb: 0.5 }}>
                        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{displayName(item)}</Typography>
                        {(() => {
                          const todayStr = new Date().toISOString().slice(0, 10);
                          const rawDate = item.assigned_date || "";
                          const datePart = rawDate.slice(0, 10);
                          const isToday = datePart === todayStr;
                          const isOverdue = datePart < todayStr && !!datePart;
                          if (isToday) {
                            return (
                              <Chip
                                size="small"
                                icon={<NotificationsIcon sx={{ fontSize: "14px !important", color: "#fff !important" }} />}
                                label="DUE TODAY"
                                sx={{ bgcolor: "#ea580c", color: "#fff", fontWeight: 700, fontSize: 11 }}
                              />
                            );
                          }
                          if (isOverdue) {
                            return (
                              <Chip
                                size="small"
                                label="OVERDUE"
                                color="error"
                                variant="outlined"
                                sx={{ fontWeight: 700, fontSize: 11 }}
                              />
                            );
                          }
                          return (
                            <Chip
                              size="small"
                              label="UPCOMING"
                              color="primary"
                              variant="outlined"
                              sx={{ fontWeight: 600, fontSize: 11 }}
                            />
                          );
                        })()}
                      </Stack>
                      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 0.25 }}>
                        {item.mobile && <Typography variant="caption" sx={{ color: "text.secondary" }}><PhoneIcon sx={{ fontSize: 12, verticalAlign: "middle" }} /> {item.mobile}</Typography>}
                        {item.village && <Typography variant="caption" sx={{ color: "text.secondary" }}><PlaceIcon sx={{ fontSize: 12, verticalAlign: "middle" }} /> {item.village}</Typography>}
                      </Stack>
                      {item.assigned_date && (() => {
                        // Parse IST-stored datetime — append +05:30 so browser doesn't treat it as UTC
                        const rawDate = item.assigned_date;
                        const istDate = rawDate.includes("+") || rawDate.endsWith("Z")
                          ? new Date(rawDate)
                          : new Date(rawDate + "+05:30");
                          
                        let dateOnly = isNaN(istDate.getTime()) ? rawDate : istDate.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
                        
                        const timeMatch = (item.notes || "").match(/^\[Time:\s*(\d{1,2}:\d{2})\]/);
                        let timeStr = "";
                        if (timeMatch) {
                           const [hh, mm] = timeMatch[1].split(":");
                           const h = parseInt(hh, 10);
                           const ampm = h >= 12 ? 'pm' : 'am';
                           const h12 = h % 12 || 12;
                           timeStr = `, ${h12}:${mm} ${ampm}`;
                        }
                        
                        return (
                          <Typography variant="caption" sx={{ color: "#ea580c", fontWeight: 600, display: "block", mt: 0.5 }}>
                            📅 Follow-up scheduled: {dateOnly}{timeStr}
                          </Typography>
                        );
                      })()}
                      {item.notes && (() => {
                        // Strip the [Time: HH:MM] prefix that the backend embeds in notes — it's already shown above
                        const cleaned = item.notes.replace(/^\[Time:\s*\d{1,2}:\d{2}\]\s*/, "").trim();
                        return cleaned ? (
                          <Typography variant="caption" translate="no" className="notranslate" sx={{ color: "text.disabled", fontStyle: "italic", mt: 0.5, display: "block" }}>
                            {cleaned}
                          </Typography>
                        ) : null;
                      })()}
                    </Box>
                    <Tooltip title="Call &amp; Log Outcome">
                      <span>
                        <Button
                          variant="contained"
                          size="small"
                          disabled={!item.mobile}
                          onClick={(e) => handleFollowupCallButton(e, item)}
                          startIcon={<PhoneIcon sx={{ fontSize: 16 }} />}
                          sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, fontSize: 12, px: 2, boxShadow: "none", bgcolor: "#16a34a", "&:hover": { bgcolor: "#15803d", boxShadow: "none" } }}
                        >
                          Call
                        </Button>
                      </span>
                    </Tooltip>
                  </Box>
                ))
              )}
            </Stack>
          )}

          {/* ── Tab 3: Order Confirmations (telecaller only) ── */}
          {tab === 3 && role === "telecaller" && (
            <Box>
              <Box sx={{ mb: 2, display: "flex", justifyContent: "flex-end", gap: 1 }}>
                <TextField
                  type="date"
                  size="small"
                  label="Filter by Date"
                  value={confirmationDateFilter}
                  onChange={(e) => setConfirmationDateFilter(e.target.value)}
                  InputLabelProps={{ shrink: true }}
                />
                {confirmationDateFilter && (
                  <Button variant="outlined" size="small" onClick={() => setConfirmationDateFilter("")}>
                    Clear
                  </Button>
                )}
                <Button 
                  variant="contained" 
                  size="small" 
                  startIcon={<DownloadIcon />} 
                  onClick={async () => {
                    try {
                      const res = await telecallerOrderAPI.exportConfirmationsExcel(confirmationDateFilter || undefined);
                      const url = window.URL.createObjectURL(new Blob([res.data]));
                      const link = document.createElement('a');
                      link.href = url;
                      link.setAttribute('download', `telecaller_orders_${confirmationDateFilter || "all"}.xlsx`);
                      document.body.appendChild(link);
                      link.click();
                      link.parentNode?.removeChild(link);
                    } catch (e: any) {
                      setToast({ msg: "Failed to download Excel", sev: "error" });
                    }
                  }}
                  sx={{ borderRadius: 2, textTransform: "none", fontWeight: 600, ml: 1 }}
                >
                  Excel
                </Button>
              </Box>
              {tab3Loading && confirmationOrders.length === 0 ? (
                <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}><CircularProgress size={28} /></Box>
              ) : confirmationOrders.length === 0 ? (
                <Box sx={{ textAlign: "center", py: 8 }}>
                  <Typography variant="h6" sx={{ color: "text.disabled", fontWeight: 600 }}>No Order Confirmations Found</Typography>
                  <Typography variant="body2" sx={{ color: "text.disabled", mt: 0.5 }}>
                    There are no pending order confirmations matching your selected date. Clear the date filter to see all.
                  </Typography>
                </Box>
              ) : (
                <Stack spacing={2}>
                  {confirmationOrders.map(order => {
                    const products = parseOrderProducts(order);
                    return (
                    <Paper key={order.order_id} sx={{ p: 2, borderRadius: 2, border: `1px solid ${border}` }}>
                      <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ xs: "flex-start", sm: "center" }} spacing={2}>
                        <Box>
                          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{order.customer_name}</Typography>
                          <Typography variant="caption" sx={{ color: "text.secondary" }}>{order.customer_mobile} · {order.customer_village}</Typography>
                          <Box sx={{ mt: 1 }}>
                            {products.map((p: any, i: number) => (
                              <Typography key={i} variant="caption" display="block" sx={{ color: "text.primary" }}>
                                • {p.product_name || p.name || "Unknown"} - {p.quantity} x ₹{p.rate} = ₹{p.amount}
                              </Typography>
                            ))}
                          </Box>
                          {order.confirmation_date && (
                            <Typography variant="caption" sx={{ color: "text.secondary", mt: 1, display: "block" }}>
                              Time: {(() => {
                                try { return new Date(order.confirmation_date).toLocaleTimeString("en-IN", { hour: '2-digit', minute: '2-digit' }); }
                                catch { return order.confirmation_date; }
                              })()}
                            </Typography>
                          )}
                        </Box>
                        <Stack direction="row" spacing={1}>
                          <Button
                            variant="outlined"
                            size="small"
                            disabled={!order.customer_mobile || processingOrder === order.order_id}
                            onClick={(e) => handleOrderConfirmationCallButton(e, order)}
                            startIcon={<PhoneIcon sx={{ fontSize: 16 }} />}
                            sx={{ borderRadius: 2, textTransform: "none", fontWeight: 600, fontSize: 12 }}
                          >
                            Call
                          </Button>
                          <Button
                            variant="outlined"
                            color="error"
                            size="small"
                            disabled={processingOrder === order.order_id}
                            onClick={() => handleRejectOrder(order.order_id)}
                            sx={{ borderRadius: 2, textTransform: "none", fontWeight: 600 }}
                          >
                            {processingOrder === order.order_id ? <CircularProgress size={16} color="inherit" /> : "Reject"}
                          </Button>
                          <Button
                            variant="contained"
                            color="success"
                            size="small"
                            disabled={processingOrder === order.order_id}
                            onClick={() => openApprovalDialog(order)}
                            sx={{ borderRadius: 2, textTransform: "none", fontWeight: 600, boxShadow: "none" }}
                          >
                            {processingOrder === order.order_id ? <CircularProgress size={16} color="inherit" /> : "Approve"}
                          </Button>
                        </Stack>
                      </Stack>
                    </Paper>
                    );
                  })}
                </Stack>
              )}
            </Box>
          )}

          {/* ── Tab 0 & 1: To Call / Called (with pagination) ── */}
          {(tab === 0 || tab === 1) && (
            <>
              {tab === 0 && (
                <Box sx={{ p: 2, pb: 0, display: "flex", gap: 2, alignItems: "center", justifyContent: "flex-end" }}>
                  <Button variant="contained" color="secondary" size="small" startIcon={<DownloadIcon />} onClick={downloadToCallCSV}>
                    CSV
                  </Button>
                </Box>
              )}
              {tab === 1 && (
                <Box sx={{ p: 2, pb: 0, display: "flex", gap: 2, alignItems: "center", justifyContent: "flex-end" }}>
                  <TextField
                    type="date"
                    size="small"
                    label="From Date"
                    value={calledFromDate}
                    onChange={(e) => {
                      setCalledFromDate(e.target.value);
                      setPagination(p => ({ ...p, page: 1 }));
                    }}
                    InputLabelProps={{ shrink: true }}
                  />
                  <TextField
                    type="date"
                    size="small"
                    label="To Date"
                    value={calledToDate}
                    onChange={(e) => {
                      setCalledToDate(e.target.value);
                      setPagination(p => ({ ...p, page: 1 }));
                    }}
                    InputLabelProps={{ shrink: true }}
                  />
                  {(calledFromDate || calledToDate) && (
                    <Button variant="outlined" size="small" onClick={() => {
                      setCalledFromDate("");
                      setCalledToDate("");
                      setPagination(p => ({ ...p, page: 1 }));
                    }}>
                      Clear
                    </Button>
                  )}
                  <Button variant="contained" color="secondary" size="small" startIcon={<DownloadIcon />} onClick={downloadCalledCSV}>
                    CSV
                  </Button>
                </Box>
              )}
              {loading ? (
                <Box sx={{ display: "flex", justifyContent: "center", py: 8 }}><CircularProgress size={28} /></Box>
              ) : error ? (
                <Alert severity="error" sx={{ borderRadius: 2 }}>{error}</Alert>
              ) : assignments.length === 0 ? (
                <Box sx={{ textAlign: "center", py: 8 }}>
                  <Typography variant="h6" sx={{ color: "text.disabled", fontWeight: 600 }}>
                    {tab === 0 ? t("callingList.noPendingCalls", "No pending calls") : t("callingList.noCompletedCalls", "No completed calls yet")}
                  </Typography>
                  <Typography variant="body2" sx={{ color: "text.disabled", mt: 0.5 }}>
                    {tab === 0 ? t("callingList.distributionInfo", "Distribution may not have happened yet, or all calls are complete.") : t("callingList.startCalling", "Start calling from the To Call tab.")}
                  </Typography>
                </Box>
              ) : (
                <Stack spacing={1} sx={{ minWidth: 0 }}>
                  {assignments.map((item, idx) => {
                    const chip = STATUS_CHIP[item.status] || STATUS_CHIP.Pending;
                    const dotColor = PRIORITY_DOT[item.priority] || "#eab308";
                    const pLabel = (item.priority_label || "LOW").toUpperCase();
                    const pColor = PRIORITY_COLORS[pLabel] || PRIORITY_COLORS.LOW;
                    const isDragOver = dragOverIndex === idx;
                    const isDragging = isDraggingCard && dragIndexRef.current === idx;
                    return (
                      <Box
                        key={item.assignment_id}
                        draggable
                        onDragStart={(e) => handleDragStart(e, idx)}
                        onDragEnter={(e) => handleDragEnter(e, idx)}
                        onDragOver={handleDragOver}
                        onDrop={(e) => handleDrop(e, idx)}
                        onDragEnd={handleDragEnd}
                        onClick={() => openHistoryDialog(item)}
                        sx={{
                          p: 2,
                          borderRadius: 2,
                          cursor: "grab",
                          border: isDragging
                            ? `2px solid #2563eb`
                            : isDragOver
                            ? `2px dashed #2563eb`
                            : `1px solid ${border}`,
                          borderLeft: isDragging || isDragOver
                            ? `4px solid #2563eb`
                            : `4px solid ${pColor.border}`,
                          bgcolor: isDragging
                            ? (isDark ? alpha("#2563eb", 0.4) : "#dbeafe")
                            : isDragOver
                            ? (isDark ? alpha("#2563eb", 0.3) : "#bfdbfe")
                            : isDark ? pColor.bgDark : pColor.bg,
                          display: "flex",
                          alignItems: "center",
                          gap: 2,
                          opacity: isDragging ? 0.8 : 1,
                          transform: isDragOver ? "scale(1.02)" : "scale(1)",
                          transition: "all 0.2s ease-in-out",
                          "&:hover": { borderColor: alpha("#2563eb", 0.3), boxShadow: `0 0 0 1px ${alpha("#2563eb", 0.08)}` },
                          "&:active": { cursor: "grabbing" },
                        }}
                      >
                        {/* Drag Handle */}
                        <Box
                          sx={{
                            color: "text.disabled",
                            display: "flex",
                            alignItems: "center",
                            flexShrink: 0,
                            opacity: 0.4,
                            "&:hover": { opacity: 1, color: "text.secondary" },
                            cursor: "grab",
                            transition: "opacity 0.15s",
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <DragIndicatorIcon sx={{ fontSize: 18 }} />
                        </Box>
                        {/* Priority dot */}
                        <Tooltip title={`${pLabel} Priority`}>
                          <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: pColor.border, flexShrink: 0 }} />
                        </Tooltip>

                        {/* Info */}
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Stack direction="row" spacing={1} alignItems="center">
                            <Typography variant="subtitle2" sx={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {displayName(item)}
                            </Typography>
                            {/* Priority Badge */}
                            {pLabel !== "NONE" && (
                              <Chip
                                size="small"
                                label={pLabel}
                                sx={{
                                  height: 20,
                                  fontSize: 10,
                                  fontWeight: 700,
                                  letterSpacing: 0.5,
                                  bgcolor: alpha(pColor.border, 0.12),
                                  color: pColor.fg,
                                  border: `1px solid ${alpha(pColor.border, 0.3)}`,
                                }}
                              />
                            )}
                          </Stack>
                          <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 0.25 }}>
                            {item.mobile && (
                              <Typography variant="caption" sx={{ color: "text.secondary", display: "flex", alignItems: "center", gap: 0.3 }}>
                                <PhoneIcon sx={{ fontSize: 12 }} /> {item.mobile}
                              </Typography>
                            )}
                            {item.village && (
                              <Typography variant="caption" sx={{ color: "text.secondary", display: "flex", alignItems: "center", gap: 0.3 }}>
                                <PlaceIcon sx={{ fontSize: 12 }} /> {item.village}
                              </Typography>
                            )}
                          </Stack>
                          {item.status !== "Pending" && item.notes && !(tab === 1 && item.last_call) && (
                            <Typography variant="caption" translate="no" className="notranslate" sx={{ color: "text.disabled", fontStyle: "italic", mt: 0.5, display: "block" }}>
                              {item.notes}
                            </Typography>
                          )}
                          {item.last_call && (
                            <Box sx={{ mt: 1, p: 1, borderRadius: 1.5, bgcolor: surfaceMuted, border: `1px solid ${border}` }}>
                              <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, display: "block", mb: 0.25 }}>
                                Last Call: {new Date(item.last_call.created_at).toLocaleDateString("en-IN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                              </Typography>
                              <Stack direction="row" spacing={1} alignItems="center">
                                <Chip
                                  size="small"
                                  label={item.last_call.call_outcome.replace(/_/g, " ").toUpperCase()}
                                  sx={{ height: 18, fontSize: "0.65rem", fontWeight: 700 }}
                                />
                              </Stack>
                              {item.last_call.notes && (
                                <Typography variant="caption" translate="no" className="notranslate" sx={{ color: "text.disabled", fontStyle: "italic", display: "block", mt: 0.5 }}>
                                  {item.last_call.notes}
                                </Typography>
                              )}
                            </Box>
                          )}
                          {!item.last_call && tab === 1 && (item.updated_at || item.assigned_date) && (
                            <Box sx={{ mt: 1, p: 1, borderRadius: 1.5, bgcolor: surfaceMuted, border: `1px solid ${border}` }}>
                              <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, display: "block" }}>
                                Completed At: {new Date((item.updated_at || item.assigned_date)!).toLocaleDateString("en-IN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                              </Typography>
                            </Box>
                          )}
                        </Box>

                        {/* Status / Action */}
                        <Stack spacing={1} alignItems="flex-end">
                          {item.status !== "Pending" && (
                            <Chip size="small" label={item.status} sx={{ bgcolor: chip.bg, color: chip.fg, fontWeight: 600, fontSize: 11, height: 24 }} />
                          )}
                          <Tooltip title={item.mobile ? `Call ${item.mobile}` : "No number"}>
                            <span>
                              <Button
                                variant="contained"
                                size="small"
                                disabled={!item.mobile}
                                onClick={(e) => handleCallButton(e, item)}
                                startIcon={<PhoneIcon sx={{ fontSize: 16 }} />}
                                sx={{
                                  borderRadius: 2,
                                  textTransform: "none",
                                  fontWeight: 700,
                                  fontSize: 12,
                                  px: 2,
                                  boxShadow: "none",
                                  bgcolor: item.status !== "Pending" ? "#3b82f6" : "#16a34a", // Blue for called, green for pending
                                  "&:hover": { bgcolor: item.status !== "Pending" ? "#2563eb" : "#15803d", boxShadow: "none" },
                                }}
                              >
                                Call
                              </Button>
                            </span>
                          </Tooltip>
                        </Stack>
                      </Box>
                    );
                  })}
                </Stack>
              )}
              <TablePagination
                component="div"
                count={pagination.total}
                page={pagination.page - 1}
                rowsPerPage={pagination.limit}
                onPageChange={(_, p) => load(p + 1)}
                rowsPerPageOptions={[20]}
                sx={{ borderTop: `1px solid ${border}`, mt: 1 }}
              />
            </>
          )}
        </Box>
      </Paper>



      {/* ── Customer History Dialog ── */}
      <Dialog open={historyOpen} onClose={() => setHistoryOpen(false)} maxWidth="xs" fullWidth fullScreen={isMobile} PaperProps={{ sx: { borderRadius: isMobile ? 0 : 4, overflow: "hidden" } }}>
        {/* Gradient Header */}
        <Box sx={{ background: "linear-gradient(135deg, #1e3a5f 0%, #2563eb 100%)", color: "#fff", px: 3, pt: 3, pb: 2.5, position: "relative" }}>
          <IconButton onClick={() => setHistoryOpen(false)} sx={{ position: "absolute", top: 8, right: 8, color: "rgba(255,255,255,.7)", "&:hover": { color: "#fff" } }}>
            <CloseIcon fontSize="small" />
          </IconButton>
          <Stack direction="row" spacing={2} alignItems="center">
            <Avatar sx={{ width: 48, height: 48, bgcolor: "rgba(255,255,255,.15)", fontSize: 20, fontWeight: 700 }}>
              {(historyItem?.name || "?")[0].toUpperCase()}
            </Avatar>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.2 }}>{displayName(historyItem || {})}</Typography>
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 0.5 }}>
                {historyItem?.mobile && (
                  <Typography variant="caption" sx={{ opacity: .85, display: "flex", alignItems: "center", gap: 0.3 }}>
                    <PhoneIcon sx={{ fontSize: 13 }} /> {historyItem.mobile}
                  </Typography>
                )}
                {historyItem?.village && (
                  <Typography variant="caption" sx={{ opacity: .85, display: "flex", alignItems: "center", gap: 0.3 }}>
                    <LocationIcon sx={{ fontSize: 13 }} /> {historyItem.village}
                  </Typography>
                )}
              </Stack>
            </Box>
          </Stack>
        </Box>
        <DialogContent sx={{ pt: 2.5, pb: 3 }}>
          {summaryLoading ? (
            <Stack spacing={2} alignItems="center" sx={{ py: 4 }}>
              <CircularProgress size={28} />
              <Typography variant="body2" color="text.secondary">Loading customer history...</Typography>
            </Stack>
          ) : customerSummary ? (
            <Stack spacing={2.5}>
              {/* ── Stat Cards ── */}
              <Grid container spacing={1.5}>
                <Grid item xs={6}>
                  <Box sx={{ p: 1.5, borderRadius: 2.5, bgcolor: alpha("#2563eb", 0.06), border: `1px solid ${alpha("#2563eb", 0.12)}` }}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                      <CalendarIcon sx={{ fontSize: 16, color: "#2563eb" }} />
                      <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500 }}>Sabhasad Since</Typography>
                    </Stack>
                    <Typography variant="body1" sx={{ fontWeight: 700 }}>
                      {customerSummary.joined_date ? new Date(customerSummary.joined_date).toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : "—"}
                    </Typography>
                  </Box>
                </Grid>
                <Grid item xs={6}>
                  <Box sx={{ p: 1.5, borderRadius: 2.5, bgcolor: alpha("#7c3aed", 0.06), border: `1px solid ${alpha("#7c3aed", 0.12)}` }}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                      <ReceiptIcon sx={{ fontSize: 16, color: "#7c3aed" }} />
                      <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500 }}>Total Orders</Typography>
                    </Stack>
                    <Typography variant="body1" sx={{ fontWeight: 700 }}>
                      {customerSummary.sales_count}
                      <Typography component="span" variant="caption" sx={{ ml: 0.5, color: "text.secondary" }}>
                        (₹{(customerSummary.total_sales || 0).toLocaleString("en-IN")})
                      </Typography>
                    </Typography>
                  </Box>
                </Grid>
                <Grid item xs={6}>
                  <Box sx={{ p: 1.5, borderRadius: 2.5, bgcolor: alpha("#16a34a", 0.06), border: `1px solid ${alpha("#16a34a", 0.12)}` }}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                      <WalletIcon sx={{ fontSize: 16, color: "#16a34a" }} />
                      <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500 }}>Paid</Typography>
                    </Stack>
                    <Typography variant="body1" sx={{ fontWeight: 700, color: "#16a34a" }}>₹{(customerSummary.total_paid || 0).toLocaleString("en-IN")}</Typography>
                  </Box>
                </Grid>
                <Grid item xs={6}>
                  <Box sx={{ p: 1.5, borderRadius: 2.5, bgcolor: alpha("#dc2626", 0.06), border: `1px solid ${alpha("#dc2626", 0.12)}` }}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                      <TrendingUpIcon sx={{ fontSize: 16, color: "#dc2626" }} />
                      <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500 }}>Pending</Typography>
                    </Stack>
                    <Typography variant="body1" sx={{ fontWeight: 700, color: "#dc2626" }}>₹{(customerSummary.total_pending || 0).toLocaleString("en-IN")}</Typography>
                  </Box>
                </Grid>
              </Grid>

              {/* ── Payment Progress Bar ── */}
              {customerSummary.total_sales > 0 && (() => {
                const paidPct = Math.round((customerSummary.total_paid / customerSummary.total_sales) * 100);
                return (
                  <Box>
                    <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
                      <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary" }}>Payment Progress</Typography>
                      <Typography variant="caption" sx={{ fontWeight: 700, color: paidPct >= 100 ? "#16a34a" : "#ea580c" }}>{paidPct}%</Typography>
                    </Stack>
                    <MuiLinearProgress
                      variant="determinate"
                      value={Math.min(paidPct, 100)}
                      sx={{
                        height: 8,
                        borderRadius: 4,
                        bgcolor: alpha("#e5e7eb", 0.5),
                        "& .MuiLinearProgress-bar": {
                          borderRadius: 4,
                          background: paidPct >= 100 ? "linear-gradient(90deg, #16a34a, #22c55e)" : "linear-gradient(90deg, #2563eb, #60a5fa)",
                        },
                      }}
                    />
                  </Box>
                );
              })()}

              {/* ── Call History ── */}
              {customerSummary.call_logs && customerSummary.call_logs.length > 0 && (
                <Box sx={{ mt: 3 }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 700, color: "text.secondary", mb: 1.5, textTransform: "uppercase", letterSpacing: 0.5, fontSize: "0.7rem" }}>
                    Call History
                  </Typography>
                  <Stack spacing={1.5}>
                    {customerSummary.call_logs.map((log: any, idx: number) => {
                      const outcomeIcon = CALL_OUTCOMES.find(o => o.value === log.call_outcome);
                      const displayLabel = outcomeIcon ? outcomeIcon.label : (log.call_outcome || "").replace(/_/g, " ").toUpperCase();
                      const displayColor = outcomeIcon ? outcomeIcon.color : "#6b7280";
                      const logDate = new Date(log.created_at);
                      
                      return (
                        <Box key={idx} sx={{ p: 1.5, borderRadius: 2, bgcolor: surfaceMuted, border: `1px solid ${border}` }}>
                          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" sx={{ mb: 0.5 }}>
                            <Chip
                              size="small"
                              label={displayLabel}
                              sx={{ height: 20, fontSize: "0.65rem", fontWeight: 700, bgcolor: alpha(displayColor, 0.1), color: displayColor, border: `1px solid ${alpha(displayColor, 0.2)}` }}
                            />
                            <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600 }}>
                              {logDate.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}, {logDate.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                            </Typography>
                          </Stack>
                          {log.notes && (
                            <Typography variant="body2" translate="no" className="notranslate" sx={{ color: "text.secondary", mt: 0.5, fontStyle: "italic" }}>
                              {log.notes}
                            </Typography>
                          )}
                          <Typography variant="caption" sx={{ color: "text.disabled", display: "block", mt: 0.5, fontSize: "0.65rem" }}>
                            By {log.user_email}
                          </Typography>
                        </Box>
                      );
                    })}
                  </Stack>
                </Box>
              )}
            </Stack>
          ) : (
            <Box sx={{ textAlign: "center", py: 4 }}>
              <Typography variant="body2" color="text.secondary">No history available for this Sabhasad.</Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={() => setHistoryOpen(false)} sx={{ borderRadius: 2, textTransform: "none" }}>Close</Button>
        </DialogActions>
      </Dialog>

      {/* ── Post-Call Dialog ── */}
      <Dialog open={dialogOpen || qcDialogOpen} onClose={() => { if (!submitting) { setDialogOpen(false); setQcDialogOpen(false); setOrderCallItem(null); setCallbackCallItem(null); } }} maxWidth={callReach === "reached" && (callInterest === "interested" || callInterest === "not_interested") ? "sm" : "xs"} fullWidth fullScreen={isMobile} PaperProps={{ sx: { borderRadius: isMobile ? 0 : 3, p: 0.5 } }}>
        <DialogTitle sx={{ fontWeight: 800, fontSize: 18, pb: 0, display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <Box>
            {isQuickCall ? `Log Call Outcome (${qcCurrentIndex + 1} of ${qcQueue.length})` : "Log Call Outcome"}
            {(activeItem || isQuickCall || orderCallItem) && (() => {
              const item = orderCallItem
                ? { name: orderCallItem.customer_name, mobile: orderCallItem.customer_mobile, village: orderCallItem.customer_village }
                : isQuickCall ? qcQueue[qcCurrentIndex] : activeItem;
              return (
                <Typography variant="body2" sx={{ color: "text.secondary", fontWeight: 400 }}>
                  {displayName(item || {})} · {item?.mobile} {item?.village ? `· ${item?.village}` : ""}
                </Typography>
              );
            })()}
          </Box>
        </DialogTitle>
        <DialogContent sx={{ pt: 2 }}>

          {/* ── Previous Call History ── */}
          {(dialogHistoryLoading || (dialogHistory?.call_logs && dialogHistory.call_logs.length > 0)) && (
            <Box sx={{ mb: 2.5, p: 1.5, borderRadius: 2, bgcolor: alpha(theme.palette.primary.main, 0.04), border: `1px solid ${alpha(theme.palette.primary.main, 0.15)}` }}>
              <Typography variant="caption" sx={{ fontWeight: 700, color: "primary.main", textTransform: "uppercase", letterSpacing: 0.5, display: "block", mb: 1 }}>
                Previous Call History
              </Typography>
              {dialogHistoryLoading ? (
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, py: 0.5 }}>
                  <CircularProgress size={14} />
                  <Typography variant="caption" color="text.secondary">Loading history…</Typography>
                </Box>
              ) : (
                <Stack spacing={1} sx={{ maxHeight: 200, overflowY: "auto" }}>
                  {dialogHistory.call_logs.map((log: any, idx: number) => {
                    const outcomeMatch = CALL_OUTCOMES.find(o => o.value === log.call_outcome);
                    const logColor = outcomeMatch?.color ?? "#6b7280";
                    const logLabel = outcomeMatch?.label ?? log.call_outcome?.replace(/_/g, " ")?.toUpperCase();
                    const logDate = new Date(log.created_at);
                    return (
                      <Box key={idx} sx={{ p: 1, borderRadius: 1.5, bgcolor: isDark ? "rgba(255,255,255,0.04)" : "#fff", border: `1px solid ${border}` }}>
                        <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
                          <Chip size="small" label={logLabel} sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: alpha(logColor, 0.1), color: logColor, border: `1px solid ${alpha(logColor, 0.25)}` }} />
                          <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, fontSize: "0.68rem" }}>
                            {logDate.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} · {logDate.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                          </Typography>
                        </Stack>
                        {log.notes && (
                          <Typography variant="caption" translate="no" className="notranslate" sx={{ color: "text.secondary", fontStyle: "italic", display: "block" }}>
                            "{log.notes}"
                          </Typography>
                        )}
                      </Box>
                    );
                  })}
                  {/* Most recent order if any */}
                  {dialogHistory.recent_order && (
                    <Box sx={{ p: 1, borderRadius: 1.5, bgcolor: alpha("#16a34a", 0.06), border: `1px solid ${alpha("#16a34a", 0.25)}` }}>
                      <Stack direction="row" justifyContent="space-between" alignItems="center">
                        <Chip size="small" label="Last Order" sx={{ height: 18, fontSize: "0.62rem", fontWeight: 700, bgcolor: alpha("#16a34a", 0.1), color: "#16a34a" }} />
                        <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, fontSize: "0.68rem" }}>
                          ₹{(dialogHistory.recent_order.total_amount || 0).toLocaleString("en-IN")}
                        </Typography>
                      </Stack>
                    </Box>
                  )}
                </Stack>
              )}
            </Box>
          )}

          {/* Main Connection Toggle */}
          <Stack direction="row" spacing={1} sx={{ mb: 2.5 }}>
            <Button
              fullWidth
              variant={callConn === "connected" ? "contained" : "outlined"}
              onClick={() => { setCallConn("connected"); setCallReach(""); setCallInterest(""); setCallReason(""); setCallRetry(""); }}
              sx={{ borderRadius: 2, textTransform: "none", py: 1 }}
            >
              Call Connected
            </Button>
            <Button
              fullWidth
              variant={callConn === "not_connected" ? "contained" : "outlined"}
              onClick={() => { setCallConn("not_connected"); setCallReach(""); setCallInterest(""); setCallReason(""); setCallRetry(""); }}
              sx={{ borderRadius: 2, textTransform: "none", py: 1 }}
            >
              Not Connected
            </Button>
          </Stack>

          {/* Connected Details */}
          {callConn === "connected" && (
            <Box sx={{ p: 1.5, mb: 2.5, bgcolor: alpha(theme.palette.primary.main, 0.04), borderRadius: 2, border: `1px solid ${border}` }}>
              <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, display: "block", mb: 1 }}>
                Status
              </Typography>
              <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
                <Button
                  fullWidth
                  variant={callReach === "reached" ? "contained" : "outlined"}
                  color="success"
                  onClick={() => { setCallReach("reached"); setCallInterest(""); setCallReason(""); }}
                  sx={{ borderRadius: 2, textTransform: "none" }}
                >
                  Customer Reached
                </Button>
                <Button
                  fullWidth
                  variant={callReach === "not_reached" ? "contained" : "outlined"}
                  color="error"
                  onClick={() => { setCallReach("not_reached"); setCallReason(""); setCallInterest(""); }}
                  sx={{ borderRadius: 2, textTransform: "none" }}
                >
                  Customer Not Reached
                </Button>
              </Stack>

              {callReach === "reached" && (
                <Box>
                  <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, display: "block", mb: 1 }}>
                    Interest Level
                  </Typography>
                  <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
                    <Button
                      fullWidth
                      variant={callInterest === "interested" ? "contained" : "outlined"}
                      onClick={() => { setCallInterest("interested"); setCallReason(""); }}
                      sx={{ borderRadius: 2, textTransform: "none" }}
                    >
                      Interested
                    </Button>
                    <Button
                      fullWidth
                      variant={callInterest === "not_interested" ? "contained" : "outlined"}
                      color="warning"
                      onClick={() => { setCallInterest("not_interested"); setCallReason(""); }}
                      sx={{ borderRadius: 2, textTransform: "none" }}
                    >
                      Not Interested
                    </Button>
                  </Stack>

                  {callInterest === "interested" && (
                    <Box sx={{ mb: 1, p: 1.5, bgcolor: surface, borderRadius: 2 }}>
                      <FormControlLabel
                        control={<Checkbox size="small" checked={interestedIntro} onChange={e => setInterestedIntro(e.target.checked)} />}
                        label={<Typography variant="body2">Introduced F.S. Calcival</Typography>}
                        sx={{ mb: 1 }}
                      />
                      <VoiceTextField
                        label="Collect customer details"
                        size="small"
                        multiline
                        rows={2}
                        fullWidth
                        value={interestedDetails}
                        onChange={e => setInterestedDetails(e.target.value)}
                        placeholder="Customer details or speak (Alt+V / mic)..."
                        sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                      />
                    </Box>
                  )}

                  {callInterest === "not_interested" && (
                    <Box sx={{ mb: 1 }}>
                      <FormControl fullWidth size="small" sx={{ mb: 2 }}>
                        <InputLabel>Reason</InputLabel>
                        <Select
                          value={callReason}
                          label="Reason"
                          onChange={(e) => { setCallReason(e.target.value); setCallSubReason(""); setQualityFollowUpDate(""); }}
                          sx={{ borderRadius: 2, bgcolor: surface }}
                        >
                          <MenuItem value="Expensive">Expensive</MenuItem>
                          <MenuItem value="Decision Maker">Decision Maker</MenuItem>
                          <MenuItem value="Trust Issue">Trust Issue</MenuItem>
                          <MenuItem value="Not a Pashupalak">Not a Pashupalak / Wrong Person</MenuItem>
                          <MenuItem value="Invalid Number">Invalid Number</MenuItem>
                          <MenuItem value="Using Other Brand">Using Other Brand</MenuItem>
                          <MenuItem value="Quality Concern">Quality Concern</MenuItem>
                          <MenuItem value="Other">Other</MenuItem>
                        </Select>
                      </FormControl>

                      {["Expensive", "Trust Issue", "Using Other Brand", "Other"].includes(callReason) && (
                        <VoiceTextField
                          label={
                            callReason === "Using Other Brand" ? "Brand name & result?" :
                            callReason === "Expensive" ? "YES / NO" :
                            callReason === "Trust Issue" ? "Product / delivery / quality issue?" :
                            "Specific Details"
                          }
                          size="small"
                          fullWidth
                          value={callSubReason}
                          onChange={e => setCallSubReason(e.target.value)}
                          placeholder="Details or speak (Alt+V / mic)..."
                          sx={{ mb: 2, "& .MuiOutlinedInput-root": { borderRadius: 2, bgcolor: surface } }}
                        />
                      )}

                      {callReason === "Other" && (
                        <Box sx={{ mb: 2 }}>
                          <Button
                            variant={otherScheduleToggle ? "contained" : "outlined"}
                            size="small"
                            onClick={() => setOtherScheduleToggle(!otherScheduleToggle)}
                            sx={{ borderRadius: 2, textTransform: "none", mb: otherScheduleToggle ? 1.5 : 0 }}
                          >
                            {otherScheduleToggle ? "Cancel Schedule" : "Schedule Call"}
                          </Button>
                          {otherScheduleToggle && (
                            <TextField
                              type="datetime-local"
                              label="Schedule Date & Time"
                              size="small"
                              fullWidth
                              value={otherScheduleDate}
                              onChange={e => setOtherScheduleDate(e.target.value)}
                              InputLabelProps={{ shrink: true }}
                              inputProps={{ min: new Date().toISOString().slice(0, 16) }}
                              sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2, bgcolor: surface } }}
                            />
                          )}
                        </Box>
                      )}

                      {callReason === "Decision Maker" && (
                        <Box sx={{ mb: 2 }}>
                          <TextField
                            label="Decision Maker Name"
                            size="small"
                            fullWidth
                            value={dmName}
                            onChange={e => setDmName(e.target.value)}
                            sx={{ mb: 1.5, "& .MuiOutlinedInput-root": { borderRadius: 2, bgcolor: surface } }}
                          />
                          <TextField
                            label="Phone Number"
                            size="small"
                            fullWidth
                            value={dmPhone}
                            onChange={e => {
                              const val = e.target.value.replace(/\D/g, "").slice(0, 10);
                              setDmPhone(val);
                            }}
                            InputProps={{
                              startAdornment: <InputAdornment position="start">+91</InputAdornment>,
                            }}
                            sx={{ mb: 1.5, "& .MuiOutlinedInput-root": { borderRadius: 2, bgcolor: surface } }}
                          />
                          <Button
                            variant={dmScheduleToggle ? "contained" : "outlined"}
                            size="small"
                            onClick={() => setDmScheduleToggle(!dmScheduleToggle)}
                            sx={{ borderRadius: 2, textTransform: "none", mb: dmScheduleToggle ? 1.5 : 0 }}
                          >
                            {dmScheduleToggle ? "Cancel Schedule" : "Schedule Call"}
                          </Button>
                          {dmScheduleToggle && (
                            <TextField
                              type="datetime-local"
                              label="Schedule Date & Time"
                              size="small"
                              fullWidth
                              value={dmScheduleDate}
                              onChange={e => setDmScheduleDate(e.target.value)}
                              InputLabelProps={{ shrink: true }}
                              inputProps={{ min: new Date().toISOString().slice(0, 16) }}
                              sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2, bgcolor: surface } }}
                            />
                          )}
                        </Box>
                      )}

                      {callReason === "Quality Concern" && (
                        <TextField
                          type="date"
                          label="Follow Up Date"
                          size="small"
                          fullWidth
                          value={qualityFollowUpDate}
                          onChange={e => setQualityFollowUpDate(e.target.value)}
                          InputLabelProps={{ shrink: true }}
                          sx={{ mb: 2, "& .MuiOutlinedInput-root": { borderRadius: 2, bgcolor: surface } }}
                        />
                      )}
                    </Box>
                  )}

                  {(callInterest === "interested" || callInterest === "not_interested") && (
                    <TelecallerQuestionnaire
                      data={wizardState.questionnaire}
                      onChange={setQuestionnaire}
                    />
                  )}
                </Box>
              )}

              {callReach === "not_reached" && (
                <Box sx={{ mb: 1 }}>
                  <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, display: "block", mb: 1 }}>
                    Reason
                  </Typography>
                  <FormControl fullWidth size="small">
                    <InputLabel>Select Reason</InputLabel>
                    <Select
                      value={callReason}
                      label="Select Reason"
                      onChange={(e) => setCallReason(e.target.value)}
                      sx={{ borderRadius: 2, bgcolor: surface }}
                    >
                      <MenuItem value="Busy">Busy</MenuItem>
                      <MenuItem value="No Answer">No Answer</MenuItem>
                      <MenuItem value="Switched Off">Switched Off</MenuItem>
                      <MenuItem value="Call Rejected">Call Rejected</MenuItem>
                    </Select>
                  </FormControl>
                </Box>
              )}
            </Box>
          )}

          {/* Not Connected Details */}
          {callConn === "not_connected" && (
            <Box sx={{ p: 1.5, mb: 2.5, bgcolor: alpha(theme.palette.warning.main, 0.04), borderRadius: 2, border: `1px solid ${border}` }}>
              <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 600, display: "block", mb: 1 }}>
                Action
              </Typography>
              <Stack direction="row" spacing={1} sx={{ mb: 1 }}>
                <Button
                  fullWidth
                  variant={callRetry === "retry" ? "contained" : "outlined"}
                  color="warning"
                  onClick={() => { setCallRetry("retry"); setEnableFollowUp(true); setCallbackDate(""); }}
                  sx={{ borderRadius: 2, textTransform: "none" }}
                >
                  Retry / Callback
                </Button>
                <Button
                  fullWidth
                  variant={callRetry === "close" ? "contained" : "outlined"}
                  color="error"
                  onClick={() => { setCallRetry("close"); setEnableFollowUp(false); }}
                  sx={{ borderRadius: 2, textTransform: "none" }}
                >
                  Close Status
                </Button>
              </Stack>
            </Box>
          )}

          <VoiceTextField
            label="Notes (optional)"
            multiline
            rows={3}
            fullWidth
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Write call notes or speak (Press Alt+V or click mic)..."
            sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
          />

          {/* ── Universal Follow-Up Section (Available on EVERY response) ── */}
          <Paper
            variant="outlined"
            sx={{
              p: 2,
              mt: 2,
              mb: 1,
              borderRadius: 2.5,
              borderColor: (enableFollowUp || callRetry === "retry" || outcome === "callback") ? "primary.main" : border,
              bgcolor: (enableFollowUp || callRetry === "retry" || outcome === "callback")
                ? alpha(theme.palette.primary.main, isDark ? 0.08 : 0.03)
                : (isDark ? "rgba(255,255,255,0.02)" : "#f8fafc"),
              transition: "all 0.2s ease-in-out",
            }}
          >
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Stack direction="row" alignItems="center" spacing={1.5}>
                <EventIcon color={(enableFollowUp || callRetry === "retry" || outcome === "callback") ? "primary" : "action"} sx={{ fontSize: 22 }} />
                <Box>
                  <Typography variant="subtitle2" sx={{ fontWeight: 700, color: (enableFollowUp || callRetry === "retry" || outcome === "callback") ? "primary.main" : "text.primary" }}>
                    Schedule Follow-Up Call
                  </Typography>
                  <Typography variant="caption" sx={{ color: "text.secondary" }}>
                    Set a scheduled reminder to call this customer back
                  </Typography>
                </Box>
              </Stack>
              <Switch
                checked={enableFollowUp || callRetry === "retry" || outcome === "callback"}
                onChange={(e) => {
                  const val = e.target.checked;
                  setEnableFollowUp(val);
                  if (val && !callbackDate) {
                    const tmr = new Date();
                    tmr.setDate(tmr.getDate() + 1);
                    tmr.setHours(10, 0, 0, 0);
                    setCallbackDate(formatDateTimeLocal(tmr));
                  }
                }}
                color="primary"
              />
            </Stack>

            <Collapse in={enableFollowUp || callRetry === "retry" || outcome === "callback"}>
              <Box sx={{ mt: 2, pt: 1.5, borderTop: `1px dashed ${border}` }}>
                <Typography variant="caption" sx={{ fontWeight: 700, color: "text.secondary", display: "block", mb: 1 }}>
                  Quick Schedule Presets:
                </Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
                  <Chip
                    label="+2 Hours"
                    size="small"
                    clickable
                    color="primary"
                    variant="outlined"
                    onClick={() => {
                      const d = new Date();
                      d.setHours(d.getHours() + 2);
                      setCallbackDate(formatDateTimeLocal(d));
                    }}
                    sx={{ borderRadius: 1.5, fontWeight: 600 }}
                  />
                  <Chip
                    label="Tomorrow 10 AM"
                    size="small"
                    clickable
                    color="primary"
                    variant="outlined"
                    onClick={() => {
                      const d = new Date();
                      d.setDate(d.getDate() + 1);
                      d.setHours(10, 0, 0, 0);
                      setCallbackDate(formatDateTimeLocal(d));
                    }}
                    sx={{ borderRadius: 1.5, fontWeight: 600 }}
                  />
                  <Chip
                    label="In 3 Days 10 AM"
                    size="small"
                    clickable
                    color="primary"
                    variant="outlined"
                    onClick={() => {
                      const d = new Date();
                      d.setDate(d.getDate() + 3);
                      d.setHours(10, 0, 0, 0);
                      setCallbackDate(formatDateTimeLocal(d));
                    }}
                    sx={{ borderRadius: 1.5, fontWeight: 600 }}
                  />
                  <Chip
                    label="Next Week 10 AM"
                    size="small"
                    clickable
                    color="primary"
                    variant="outlined"
                    onClick={() => {
                      const d = new Date();
                      d.setDate(d.getDate() + 7);
                      d.setHours(10, 0, 0, 0);
                      setCallbackDate(formatDateTimeLocal(d));
                    }}
                    sx={{ borderRadius: 1.5, fontWeight: 600 }}
                  />
                </Stack>

                <TextField
                  type="datetime-local"
                  label="Follow-Up Date & Time *"
                  fullWidth
                  size="small"
                  required
                  value={callbackDate}
                  onChange={e => setCallbackDate(e.target.value)}
                  InputLabelProps={{ shrink: true }}
                  inputProps={{ min: formatDateTimeLocal(new Date()) }}
                  sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                />
              </Box>
            </Collapse>
          </Paper>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, justifyContent: "space-between" }}>
          <Stack direction="row" spacing={1}>
            <Button onClick={() => { 
              if (isTelecaller && user?.email) {
                const cur = getTrackedCall(user.email);
                if (cur && !isCallOverrunLocked(cur)) {
                  clearTrackedCall(user.email);
                }
              }
              setDialogOpen(false); 
              setQcDialogOpen(false); 
              setOrderCallItem(null); 
              setCallbackCallItem(null); 
              resetWizard(); 
            }} disabled={submitting} sx={{ borderRadius: 2, textTransform: "none" }}>Cancel</Button>
          </Stack>
          
          <Stack direction="row" spacing={1}>
              <Button
                variant="outlined"
                color="primary"
                startIcon={<ShoppingCartIcon />}
                onClick={() => {
                  handleTakeOrder();
                }}
                disabled={submitting}
                sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, borderColor: "#16a34a", color: "#16a34a", "&:hover": { borderColor: "#15803d", bgcolor: "rgba(22,163,74,0.06)" } }}
              >
                Take Order
              </Button>

            <Button
              variant="contained"
              onClick={submitOutcome}
              disabled={
                submitting ||
                (!callConn ||
                 (callConn === "connected" && (!callReach || (callReach === "reached" && !callInterest) || (callReach === "not_reached" && !callReason))) ||
                 (callConn === "not_connected" && !callRetry) ||
                 (callConn === "not_connected" && callRetry === "retry" && !callbackDate) ||
                 (enableFollowUp && !callbackDate)
                )
              }
              startIcon={submitting ? <CircularProgress size={14} color="inherit" /> : <CheckIcon />}
              sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, boxShadow: "none" }}
            >
              {submitting ? "Saving…" : (isQuickCall && qcCurrentIndex < qcQueue.length - 1 ? "Save & Next" : "Submit")}
            </Button>
          </Stack>
        </DialogActions>
      </Dialog>

      {/* ── Order Approval & Follow-Up Dialog (Tab 3) ── */}
      <Dialog
        open={approvalDialogOpen}
        onClose={() => { if (!processingOrder) { setApprovalDialogOpen(false); setOrderToApprove(null); } }}
        maxWidth="sm"
        fullWidth
        PaperProps={{ sx: { borderRadius: 3, p: 1 } }}
      >
        <DialogTitle sx={{ fontWeight: 800, pb: 1 }}>
          <Stack direction="row" alignItems="center" gap={1.5}>
            <CheckCircleOutlineIcon color="success" sx={{ fontSize: 28 }} />
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 800 }}>Approve Order #{orderToApprove?.order_id}</Typography>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                Confirm order and schedule customer follow-up
              </Typography>
            </Box>
          </Stack>
        </DialogTitle>
        <DialogContent dividers sx={{ py: 2.5 }}>
          {orderToApprove && (
            <Stack spacing={2.5}>
              {/* Order Info Card */}
              <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, bgcolor: isDark ? "rgba(255,255,255,0.03)" : "#f8fafc" }}>
                <Grid container spacing={1.5}>
                  <Grid item xs={12} sm={6}>
                    <Typography variant="caption" color="text.secondary">Customer</Typography>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{orderToApprove.customer_name || `Customer #${orderToApprove.customer_id}`}</Typography>
                    {orderToApprove.customer_mobile && (
                      <Typography variant="caption" sx={{ color: "text.secondary", display: "block" }}>
                        📞 {orderToApprove.customer_mobile}
                      </Typography>
                    )}
                  </Grid>
                  <Grid item xs={12} sm={6}>
                    <Typography variant="caption" color="text.secondary">Location</Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {[orderToApprove.customer_village || orderToApprove.village, orderToApprove.customer_taluka, orderToApprove.customer_district].filter(Boolean).join(", ") || "-"}
                    </Typography>
                  </Grid>
                  <Grid item xs={12}>
                    <Divider sx={{ my: 1 }} />
                    <Stack direction="row" justifyContent="space-between" alignItems="center">
                      <Typography variant="caption" color="text.secondary">
                        Items: {orderToApprove.items?.length || 0} product(s)
                      </Typography>
                      <Typography variant="subtitle1" sx={{ fontWeight: 800, color: "success.main" }}>
                        Total: ₹{Number(orderToApprove.total_amount || 0).toLocaleString("en-IN")}
                      </Typography>
                    </Stack>
                  </Grid>
                </Grid>
              </Paper>

              {/* Follow-up scheduling section */}
              <Paper
                variant="outlined"
                sx={{
                  p: 2,
                  borderRadius: 2,
                  borderColor: orderFollowUpEnabled ? "primary.main" : border,
                  bgcolor: orderFollowUpEnabled ? alpha(theme.palette.primary.main, isDark ? 0.08 : 0.03) : "transparent",
                  transition: "all 0.2s ease",
                }}
              >
                <Stack direction="row" alignItems="center" justifyContent="space-between">
                  <Stack direction="row" alignItems="center" spacing={1.5}>
                    <EventIcon color={orderFollowUpEnabled ? "primary" : "action"} />
                    <Box>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700, color: orderFollowUpEnabled ? "primary.main" : "text.primary" }}>
                        Schedule Customer Follow-Up
                      </Typography>
                      <Typography variant="caption" sx={{ color: "text.secondary" }}>
                        Post-order reminder for delivery check, feedback, or reorder
                      </Typography>
                    </Box>
                  </Stack>
                  <Switch
                    checked={orderFollowUpEnabled}
                    onChange={(e) => setOrderFollowUpEnabled(e.target.checked)}
                    color="primary"
                  />
                </Stack>

                <Collapse in={orderFollowUpEnabled}>
                  <Box sx={{ mt: 2, pt: 1.5, borderTop: `1px dashed ${border}` }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, color: "text.secondary", display: "block", mb: 1 }}>
                      Lifecycle Follow-Up Presets:
                    </Typography>
                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 2 }}>
                      <Chip
                        label="📦 Delivery Check (3 Days)"
                        size="small"
                        clickable
                        color="primary"
                        variant="outlined"
                        onClick={() => {
                          const d = new Date();
                          d.setDate(d.getDate() + 3);
                          d.setHours(11, 0, 0, 0);
                          setOrderFollowUpDate(formatDateTimeLocal(d));
                          setOrderFollowUpNotes("Check product delivery and condition");
                        }}
                        sx={{ borderRadius: 1.5, fontWeight: 600 }}
                      />
                      <Chip
                        label="🥛 Usage & Milk Yield (10 Days)"
                        size="small"
                        clickable
                        color="primary"
                        variant="outlined"
                        onClick={() => {
                          const d = new Date();
                          d.setDate(d.getDate() + 10);
                          d.setHours(11, 0, 0, 0);
                          setOrderFollowUpDate(formatDateTimeLocal(d));
                          setOrderFollowUpNotes("Check dosage adherence and milk yield improvement");
                        }}
                        sx={{ borderRadius: 1.5, fontWeight: 600 }}
                      />
                      <Chip
                        label="🔄 Repeat Order / Refill (25 Days)"
                        size="small"
                        clickable
                        color="primary"
                        variant="outlined"
                        onClick={() => {
                          const d = new Date();
                          d.setDate(d.getDate() + 25);
                          d.setHours(11, 0, 0, 0);
                          setOrderFollowUpDate(formatDateTimeLocal(d));
                          setOrderFollowUpNotes("Check remaining stock and take repeat order");
                        }}
                        sx={{ borderRadius: 1.5, fontWeight: 600 }}
                      />
                      <Chip
                        label="✏️ Custom"
                        size="small"
                        clickable
                        variant="outlined"
                        onClick={() => {
                          const d = new Date();
                          d.setDate(d.getDate() + 5);
                          d.setHours(11, 0, 0, 0);
                          setOrderFollowUpDate(formatDateTimeLocal(d));
                        }}
                        sx={{ borderRadius: 1.5, fontWeight: 600 }}
                      />
                    </Stack>

                    <Stack spacing={2}>
                      <TextField
                        type="datetime-local"
                        label="Follow-Up Date & Time *"
                        fullWidth
                        size="small"
                        required
                        value={orderFollowUpDate}
                        onChange={(e) => setOrderFollowUpDate(e.target.value)}
                        InputLabelProps={{ shrink: true }}
                        inputProps={{ min: formatDateTimeLocal(new Date()) }}
                        sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                      />
                      <TextField
                        label="Follow-Up Purpose / Notes"
                        fullWidth
                        size="small"
                        value={orderFollowUpNotes}
                        onChange={(e) => setOrderFollowUpNotes(e.target.value)}
                        placeholder="e.g. Delivery check, check milk increase, repeat order..."
                        sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
                      />
                    </Stack>
                  </Box>
                </Collapse>
              </Paper>
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, justifyContent: "space-between" }}>
          <Button
            onClick={() => { setApprovalDialogOpen(false); setOrderToApprove(null); }}
            disabled={processingOrder !== null}
            sx={{ borderRadius: 2, textTransform: "none" }}
          >
            Cancel
          </Button>
          <Stack direction="row" spacing={1.5}>
            <Button
              variant="outlined"
              color="primary"
              disabled={processingOrder !== null}
              onClick={() => handleApproveOrder(orderToApprove.order_id, undefined)}
              sx={{ borderRadius: 2, textTransform: "none", fontWeight: 600 }}
            >
              Approve Only
            </Button>
            <Button
              variant="contained"
              color="success"
              disabled={processingOrder !== null || (orderFollowUpEnabled && !orderFollowUpDate)}
              onClick={() => handleApproveOrder(orderToApprove.order_id, orderFollowUpEnabled ? {
                callback_date: orderFollowUpDate.includes("+") ? orderFollowUpDate : `${orderFollowUpDate}+05:30`,
                callback_notes: orderFollowUpNotes || "Post-order follow-up",
              } : undefined)}
              startIcon={processingOrder ? <CircularProgress size={16} color="inherit" /> : <CheckIcon />}
              sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, boxShadow: "none" }}
            >
              {processingOrder ? "Approving…" : (orderFollowUpEnabled ? "Approve & Schedule Follow-Up" : "Approve")}
            </Button>
          </Stack>
        </DialogActions>
      </Dialog>

      {/* ── Estimation Calculator Dialog ── */}
      <Dialog open={calcOpen} onClose={() => setCalcOpen(false)} maxWidth="sm" fullWidth fullScreen={isMobile} PaperProps={{ sx: { borderRadius: isMobile ? 0 : 3 } }}>
        <DialogTitle sx={{ fontWeight: 800, pb: 1 }}>
          <Stack direction="row" alignItems="center" gap={1}>
            <CalculateIcon color="primary" />
            Estimation Calculator
          </Stack>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>

          </Typography>

          {calcLoading ? (
            <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}><CircularProgress /></Box>
          ) : (
            <Stack spacing={3}>
              <FormControl fullWidth>
                <Autocomplete
                  options={mantris}
                  getOptionLabel={(m) => `${m.mantri_name || m.name || ""} ${m.village ? `(${m.village})` : ""}`}
                  value={mantris.find(m => m.distributor_id === Number(selectedMantriId)) || null}
                  onChange={(e, newValue) => {
                    setSelectedMantriId(newValue ? String(newValue.distributor_id) : "");
                  }}
                  renderInput={(params) => (
                    <TextField {...params} label="Select Mantri / Distributor" sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }} />
                  )}
                />
              </FormControl>

              {(() => {
                const selectedMantri = mantris.find(m => m.distributor_id === Number(selectedMantriId));
                if (!selectedMantri) return null;

                const sabhasadCount = selectedMantri.contact_in_group || 0;
                const totalLiter = sabhasadCount * (approxLiter || 0);

                return (
                  <Paper sx={{ p: 2.5, borderRadius: 2, bgcolor: alpha(theme.palette.primary.main, 0.04), border: `1px solid ${alpha(theme.palette.primary.main, 0.1)}` }}>
                    <Grid container spacing={2} alignItems="center">
                      <Grid item xs={12} sm={4}>
                        <Typography variant="caption" color="text.secondary">Sabhasads in Group</Typography>
                        <Typography variant="h6" fontWeight={700}>{sabhasadCount}</Typography>
                      </Grid>
                      <Grid item xs={12} sm={4}>
                        <TextField
                          label="Approx Liter/Sabhasad"
                          type="number"
                          size="small"
                          fullWidth
                          value={approxLiter}
                          onChange={(e) => setApproxLiter(Number(e.target.value))}
                          inputProps={{ min: 0, step: 0.5 }}
                        />
                      </Grid>
                      <Grid item xs={12} sm={4}>
                        <Box sx={{ p: 1.5, borderRadius: 2, bgcolor: "#2563eb", color: "#fff", textAlign: "center" }}>
                          <Typography variant="caption" sx={{ opacity: 0.8, display: "block" }}>Estimated Total</Typography>
                          <Typography variant="h6" fontWeight={800}>{totalLiter} L</Typography>
                        </Box>
                      </Grid>
                    </Grid>
                  </Paper>
                );
              })()}
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={() => setCalcOpen(false)} sx={{ borderRadius: 2, textTransform: "none" }}>Close</Button>
        </DialogActions>
      </Dialog>

      {/* ── Take Order Dialog ── */}
      <Dialog open={orderDialogOpen} onClose={() => !orderLoading && setOrderDialogOpen(false)} maxWidth="sm" fullWidth fullScreen={isMobile} PaperProps={{ sx: { borderRadius: isMobile ? 0 : 3 } }}>
        <DialogTitle sx={{ fontWeight: 800, pb: 1 }}>
          Take Order
          {activeItem && (
            <Typography variant="body2" sx={{ color: "text.secondary", fontWeight: 400 }}>
              {activeItem.name} · {activeItem.mobile} · {activeItem.village} · Tier: {role === "sales_manager" ? "Mantri" : (activeItem.customer_type || "Sabhasad")}
            </Typography>
          )}
        </DialogTitle>
        <DialogContent sx={{ pt: 2 }}>
          <Stack spacing={2}>

            {orderItems.map((item, idx) => (
              <Paper key={idx} sx={{ p: 2, borderRadius: 2, border: `1px solid ${border}` }}>
                <Grid container spacing={1.5} alignItems="center">
                  <Grid item xs={12} sm={5}>
                    <FormControl fullWidth size="small">
                      <InputLabel>Product</InputLabel>
                      <Select
                        value={item.product_id}
                        label="Product"
                        onChange={(e) => {
                          const pid = Number(e.target.value);
                          const prod = productsList.find((p: any) => p.product_id === pid);
                          const targetRegion = activeItem?.state || "Gujarat";
                          const targetCategory = role === "sales_manager" ? "Mantri" : (activeItem?.customer_type || "Sabhasad");
                          const rate = getProductRate(prod, targetRegion, targetCategory);
                          const newItems = [...orderItems];
                          newItems[idx] = { ...newItems[idx], product_id: pid, product_name: prod?.product_name || "", rate, amount: newItems[idx].quantity * rate };
                          setOrderItems(newItems);
                        }}
                      >
                        {productsList.map((p: any) => (
                          <MenuItem key={p.product_id} value={p.product_id}>
                            {p.product_name} {p.capacity_ltr ? `(${p.capacity_ltr}L)` : ""}
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  </Grid>
                  <Grid item xs={4} sm={2}>
                    <TextField
                      label="Qty"
                      type="number"
                      size="small"
                      fullWidth
                      value={item.quantity}
                      onChange={(e) => {
                        const qty = Number(e.target.value) || 0;
                        const newItems = [...orderItems];
                        newItems[idx] = { ...newItems[idx], quantity: qty, amount: qty * newItems[idx].rate };
                        setOrderItems(newItems);
                      }}
                      inputProps={{ min: 1 }}
                    />
                  </Grid>
                  <Grid item xs={3} sm={2}>
                    <TextField
                      label="Rate"
                      type="number"
                      size="small"
                      fullWidth
                      value={item.rate}
                      onChange={(e) => {
                        const rate = Number(e.target.value) || 0;
                        const newItems = [...orderItems];
                        newItems[idx] = { ...newItems[idx], rate, amount: newItems[idx].quantity * rate };
                        setOrderItems(newItems);
                      }}
                    />
                  </Grid>
                  <Grid item xs={3} sm={2}>
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>
                      ₹{item.amount.toLocaleString("en-IN")}
                    </Typography>
                  </Grid>
                  <Grid item xs={1} sm={1}>
                    {orderItems.length > 1 && (
                      <IconButton size="small" onClick={() => setOrderItems(orderItems.filter((_, i) => i !== idx))}>
                        <CloseIcon fontSize="small" />
                      </IconButton>
                    )}
                  </Grid>
                </Grid>
              </Paper>
            ))}
            <Button
              variant="outlined"
              onClick={() => setOrderItems([...orderItems, { product_id: 0, product_name: "", quantity: 1, rate: 0, amount: 0 }])}
              size="small"
              sx={{ borderRadius: 2, textTransform: "none" }}
            >
              + Add Product
            </Button>
            <Box sx={{ textAlign: "right", fontWeight: 700, fontSize: 16, mt: 1 }}>
              Total: ₹{orderItems.reduce((s, i) => s + i.amount, 0).toLocaleString("en-IN")}
            </Box>
                        <TextField
              label="Order Confirmation Date (IST)"
              type="datetime-local"
              fullWidth
              required
              value={orderDate}
              onChange={(e) => setOrderDate(e.target.value)}
              InputLabelProps={{ shrink: true }}
              sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
            />
            <VoiceTextField
              label="Notes (optional)"
              multiline
              rows={2}
              fullWidth
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
              placeholder="Any specific delivery instructions, notes or speak (Alt+V / mic)..."
              sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5, justifyContent: "space-between" }}>
          <Button onClick={() => setOrderDialogOpen(false)} disabled={orderLoading} sx={{ borderRadius: 2, textTransform: "none" }}>Cancel</Button>
          <Button
            variant="contained"
            onClick={submitTelecallerOrder}
            disabled={orderLoading}
            startIcon={orderLoading ? <CircularProgress size={14} color="inherit" /> : <ShoppingCartIcon />}
            sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, boxShadow: "none", bgcolor: "#16a34a", "&:hover": { bgcolor: "#15803d" } }}
          >
            {orderLoading ? "Submitting…" : "Submit Order"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Toast */}
      <Snackbar open={!!toast} autoHideDuration={4000} onClose={() => setToast(null)} anchorOrigin={{ vertical: "bottom", horizontal: "center" }}>
        <Alert severity={toast?.sev || "info"} onClose={() => setToast(null)} sx={{ borderRadius: 2, fontWeight: 500 }}>{toast?.msg}</Alert>
      </Snackbar>

      {/* Help Dialog */}
      <Dialog open={helpOpen} onClose={() => setHelpOpen(false)} maxWidth="sm" fullWidth PaperProps={{ sx: { borderRadius: 3 } }}>
        <DialogTitle sx={{ fontWeight: 800, pb: 1, display: "flex", alignItems: "center", gap: 1 }}>
          <HelpIcon color="primary" />
          How to Use Calling List
          <IconButton onClick={() => setHelpOpen(false)} sx={{ ml: "auto" }} size="small"><CloseIcon fontSize="small" /></IconButton>
        </DialogTitle>
        <DialogContent sx={{ pt: 0 }}>
          <Stack spacing={2}>
            {[
              { title: "Priority Colours", desc: "Each card has a left border colour. GREEN (Urgent/High) = call first, YELLOW (Medium) = normal, RED (Low) = call last." },
              { title: "Making a Call", desc: "Tap the green Call button. Your phone will open automatically. After the call, an outcome dialog appears." },
              { title: "Logging Call Outcome", desc: "Choose: Connected, Not Reachable, Call Back Later, Wrong Number, or Take Order. Add notes and tap Submit." },
              { title: "Followback Scheduling", desc: "If you pick \"Followback\", select a date the system schedules a reminder for that day." },
              { title: "Take Order", desc: "Selecting \"Take Order\" logs the call and takes you to the New Sale screen pre-filled with this contact's details." },
              { title: "Estimation Calculator", desc: "Use the Calculator button to estimate total product need for a Mantri pick a Mantri and set approx. liters per Sabhasad." },
              { title: "Customer History", desc: "Tap anywhere on a card (not the Call button) to see that contact's full purchase history, paid/pending amounts." },
            ].map(item => (
              <Box key={item.title} sx={{ display: "flex", gap: 1.5 }}>
                <Box>
                  <Typography variant="body2" fontWeight={700}>{item.title}</Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.6 }}>{item.desc}</Typography>
                </Box>
              </Box>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setHelpOpen(false)} variant="contained" sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, boxShadow: "none" }}>Got it!</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
