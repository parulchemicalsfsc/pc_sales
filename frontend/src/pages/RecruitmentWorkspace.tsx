import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Grid,
  Chip,
  Button,
  IconButton,
  TextField,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
  Select,
  FormControl,
  InputLabel,
  InputAdornment,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Drawer,
  Divider,
  Alert,
  Tooltip,
  Snackbar,
  CircularProgress,
  useTheme,
  useMediaQuery,
  Paper,
  Tabs,
  Tab,
} from "@mui/material";
import {
  DataGrid,
  GridColDef,
  GridPaginationModel,
  GridRenderCellParams,
} from "@mui/x-data-grid";
import {
  Search as SearchIcon,
  Refresh as RefreshIcon,
  Add as AddIcon,
  Close as CloseIcon,
  Phone as PhoneIcon,
  Email as EmailIcon,
  LocationOn as LocationOnIcon,
  Work as WorkIcon,
  CalendarToday as CalendarIcon,
  OpenInNew as OpenInNewIcon,
  Visibility as VisibilityIcon,
  History as HistoryIcon,
  AssignmentInd as CandidateIcon,
  FilterList as FilterIcon,
  Clear as ClearIcon,
  Schedule as ScheduleIcon,
  CheckCircle as CheckCircleIcon,
  ThumbDown as RejectedIcon,
  PauseCircle as HoldIcon,
  Link as LinkIcon,
  Edit as EditIcon,
  Settings as SettingsIcon,
  DeleteOutline as DeleteIcon,
  WarningAmber as WarningIcon,
  SwapHoriz as StatusChangeIcon,
  ChatBubbleOutline as CommentIcon,
  PersonOutline as PersonOutlineIcon,
  ContactPhone as ContactPhoneIcon,
  WorkOutline as WorkOutlineIcon,
  School as SchoolIcon,
  Payments as PaymentsIcon,
  FactCheck as FactCheckIcon,
  EventNote as EventNoteIcon,
  ArrowForward as ArrowForwardIcon,
  Description as DescriptionIcon,
  AccessTime as AccessTimeIcon,
  MoreVert as MoreVertIcon,
  HelpOutline as HelpIcon,
} from "@mui/icons-material";
import { useAuth } from "../contexts/AuthContext";
import { PERMISSIONS } from "../config/permissions";
import PermissionGate from "../components/PermissionGate";
import { TableSkeleton } from "../components/Skeletons";
import { useTranslation } from "../hooks/useTranslation";
import CandidateFormDialog from "../components/CandidateFormDialog";
import RecruitmentSettingsDialog, {
  CategoryChangeEvent,
  QualificationChangeEvent,
} from "../components/RecruitmentSettingsDialog";
import RecruitmentHelpDialog from "../components/RecruitmentHelpDialog";
import StatusHistoryDrawer from "../components/StatusHistoryDrawer";
import StatusChangeDialog from "../components/StatusChangeDialog";
import {
  recruitmentService,
  RecruitmentLead,
  RecruitmentCategory,
  RecruitmentQualification,
  RecruitmentActivity,
  RecruitmentStatus,
  RecruitmentStatusHistoryEntry,
  ALLOWED_RECRUITMENT_STATUSES,
  STATUS_COLORS,
} from "../services/recruitmentService";

const MONTH_OPTIONS = [
  { value: "01", label: "January" },
  { value: "02", label: "February" },
  { value: "03", label: "March" },
  { value: "04", label: "April" },
  { value: "05", label: "May" },
  { value: "06", label: "June" },
  { value: "07", label: "July" },
  { value: "08", label: "August" },
  { value: "09", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
];

const getCurrentIstYear = (): number => {
  const istStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return Number(istStr.slice(0, 4)) || new Date().getFullYear();
};

const formatCreatedDate = (iso?: string | null): string => {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  return dt
    .toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    })
    .replace("Sept", "Sep");
};

const formatIstDateTime = (iso?: string | null): string => {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  return dt
    .toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      timeZone: "Asia/Kolkata",
    })
    .replace("Sept", "Sep");
};

const getCandidateInitials = (name?: string | null): string => {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

interface ProfileSectionProps {
  icon: React.ReactNode;
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}

function ProfileSection({ icon, title, action, children }: ProfileSectionProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  return (
    <Paper
      variant="outlined"
      sx={{
        borderRadius: 2.5,
        overflow: "hidden",
        bgcolor: "background.paper",
        borderColor: isDark ? "rgba(255, 255, 255, 0.12)" : "#CBD5E1",
        mb: 3,
      }}
    >
      <Box
        sx={{
          px: { xs: 2.25, sm: 3 },
          py: 1.75,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1.5,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: isDark ? "rgba(255, 255, 255, 0.04)" : "#F1F5F9",
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
          <Box sx={{ color: "primary.main", display: "flex", alignItems: "center" }}>
            {icon}
          </Box>
          <Typography
            variant="h6"
            sx={{
              fontWeight: 700,
              fontSize: "1.125rem",
              lineHeight: 1.3,
              letterSpacing: "-0.01em",
              color: isDark ? "#F1F5F9" : "#0F172A",
            }}
          >
            {title}
          </Typography>
        </Box>
        {action}
      </Box>
      <Box sx={{ p: { xs: 2.25, sm: 3 } }}>{children}</Box>
    </Paper>
  );
}

interface ProfileFieldProps {
  label: string;
  value?: React.ReactNode;
  xs?: number;
  sm?: number;
  strong?: boolean;
}

function ProfileField({ label, value, xs = 12, sm = 6, strong = false }: ProfileFieldProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  const isEmpty =
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "");

  return (
    <Grid item xs={xs} sm={sm}>
      <Typography
        component="div"
        sx={{
          fontSize: "0.84375rem",
          fontWeight: 500,
          lineHeight: 1.4,
          color: isDark ? "#CBD5E1" : "#475569",
          mb: 0.65,
        }}
      >
        {label}
      </Typography>
      {isEmpty ? (
        <Typography
          sx={{
            fontSize: "0.96875rem",
            color: isDark ? "#94A3B8" : "#64748B",
            fontWeight: 400,
          }}
        >
          —
        </Typography>
      ) : typeof value === "string" || typeof value === "number" ? (
        <Typography
          sx={{
            fontSize: "0.96875rem",
            fontWeight: strong ? 600 : 500,
            color: isDark ? "#F8FAFC" : "#0F172A",
            lineHeight: 1.55,
            wordBreak: "break-word",
          }}
        >
          {value}
        </Typography>
      ) : (
        value
      )}
    </Grid>
  );
}

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel(props: TabPanelProps) {
  const { children, value, index, ...other } = props;
  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`recruitment-tabpanel-${index}`}
      aria-labelledby={`recruitment-tab-${index}`}
      {...other}
    >
      {value === index && <Box sx={{ pt: 2.5 }}>{children}</Box>}
    </div>
  );
}

export default function RecruitmentWorkspace() {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const { t } = useTranslation();
  const { permissions, permissionsLoaded, loading: authLoading } = useAuth();

  // Strictly permission-based check (avoids role-name shortcuts or localStorage fallback)
  const canManageCategories =
    permissionsLoaded && permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_CATEGORIES);
  const canManageQualifications =
    permissionsLoaded &&
    permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_QUALIFICATIONS);
  const canOpenSettings = canManageCategories || canManageQualifications;
  const canManageRecruitment =
    permissionsLoaded && permissions.has(PERMISSIONS.MANAGE_RECRUITMENT);

  // ── State: Data & Pagination ───────────────────────────────────────────────
  const [leads, setLeads] = useState<RecruitmentLead[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<RecruitmentCategory[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState<boolean>(true);
  const [categoriesError, setCategoriesError] = useState<string | null>(null);
  const [qualifications, setQualifications] = useState<RecruitmentQualification[]>([]);
  const [qualificationsLoading, setQualificationsLoading] = useState<boolean>(true);
  const [qualificationsError, setQualificationsError] = useState<string | null>(null);

  const [paginationModel, setPaginationModel] = useState<GridPaginationModel>({
    page: 0,
    pageSize: 25,
  });

  // ── State: Filters & Debounce ──────────────────────────────────────────────
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [followUpFilter, setFollowUpFilter] = useState<string>("");
  const [monthFilter, setMonthFilter] = useState<string>("all");
  const currentIstYear = getCurrentIstYear();
  const [yearFilter, setYearFilter] = useState<number>(currentIstYear);
  const yearOptions = [
    currentIstYear + 1,
    currentIstYear,
    currentIstYear - 1,
    currentIstYear - 2,
    currentIstYear - 3,
  ];

  // Request race condition and unmount prevention
  const latestRequestIdRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      latestRequestIdRef.current++;
    };
  }, []);

  // Debounce search term to prevent rapid API requests on keystrokes
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm);
      setPaginationModel((p) => ({ ...p, page: 0 }));
    }, 400);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  // ── State: Details Drawer ──────────────────────────────────────────────────
  const [selectedLead, setSelectedLead] = useState<RecruitmentLead | null>(null);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<number>(0);
  const [activities, setActivities] = useState<RecruitmentActivity[]>([]);
  const [activitiesLoading, setActivitiesLoading] = useState<boolean>(false);

  // ── State: Multi-Step Candidate Form Dialog (Phase 4.2) ───────────────────
  const [candidateFormOpen, setCandidateFormOpen] = useState<boolean>(false);
  const [editingCandidate, setEditingCandidate] = useState<RecruitmentLead | null>(null);

  // ── State: Recruitment Settings Dialog ────────────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  // ── State: In-App Help / Quick User Guide Dialog ───────────────────────────
  const [helpOpen, setHelpOpen] = useState<boolean>(false);

  // ── State: Permanent Candidate Deletion Dialog ─────────────────────────────
  const [deleteTarget, setDeleteTarget] = useState<RecruitmentLead | null>(null);
  const [deletingCandidate, setDeletingCandidate] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // ── State: Status History Drawer & Status Change Dialog ────────────────────
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState<boolean>(false);
  const [historyLead, setHistoryLead] = useState<RecruitmentLead | null>(null);
  const [historyRefreshSignal, setHistoryRefreshSignal] = useState<number>(0);
  const [statusChangeTarget, setStatusChangeTarget] = useState<{
    lead: RecruitmentLead;
    newStatus: RecruitmentStatus;
  } | null>(null);

  // ── State: Row Three-Dot Actions Menu ──────────────────────────────────────
  const [actionMenuAnchorEl, setActionMenuAnchorEl] = useState<HTMLElement | null>(null);
  const [actionMenuLead, setActionMenuLead] = useState<RecruitmentLead | null>(null);

  const handleOpenActionMenu = (
    event: React.MouseEvent<HTMLElement>,
    lead: RecruitmentLead
  ) => {
    event.stopPropagation();
    setActionMenuAnchorEl(event.currentTarget);
    setActionMenuLead(lead);
  };

  const handleCloseActionMenu = () => {
    setActionMenuAnchorEl(null);
    setActionMenuLead(null);
  };

  // ── Synchronized Sticky Compact Horizontal Scrollbar (DataGrid) ────────────
  // Performance design: keep scroll/drag completely off React state. Dimensions are
  // cached in scrollMetricsRef (updated by ResizeObserver/resize only) and thumb
  // position is updated directly on the DOM via scrollThumbRef (translate3d).
  const gridWrapperRef = useRef<HTMLDivElement | null>(null);
  const scrollTrackRef = useRef<HTMLDivElement | null>(null);
  const scrollThumbRef = useRef<HTMLDivElement | null>(null);
  const scrollMetricsRef = useRef<{
    scrollWidth: number;
    clientWidth: number;
    trackWidth: number;
    maxGridScroll: number;
    thumbWidth: number;
    maxThumbX: number;
  }>({
    scrollWidth: 0,
    clientWidth: 0,
    trackWidth: 0,
    maxGridScroll: 0,
    thumbWidth: 64,
    maxThumbX: 0,
  });
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startScrollLeft: number;
    maxGridScroll: number;
    maxThumbX: number;
    scroller: HTMLElement;
  } | null>(null);
  const [hasHorizontalOverflow, setHasHorizontalOverflow] = useState<boolean>(false);

  const getGridScroller = useCallback((): HTMLElement | null => {
    return (
      gridWrapperRef.current?.querySelector<HTMLElement>(
        ".MuiDataGrid-virtualScroller"
      ) ?? null
    );
  }, []);

  const applyThumbPosition = useCallback((scrollLeft: number) => {
    const thumb = scrollThumbRef.current;
    const track = scrollTrackRef.current;
    const m = scrollMetricsRef.current;
    if (!thumb || m.maxGridScroll <= 0 || m.maxThumbX <= 0) return;

    const progress = Math.min(1, Math.max(0, scrollLeft / m.maxGridScroll));
    const thumbX = progress * m.maxThumbX;
    thumb.style.transform = `translate3d(${thumbX}px, 0, 0)`;
    if (track) {
      track.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
    }
  }, []);

  const refreshScrollMetrics = useCallback(() => {
    const scroller = getGridScroller();
    const track = scrollTrackRef.current;
    const thumb = scrollThumbRef.current;

    if (!scroller) {
      scrollMetricsRef.current = {
        scrollWidth: 0,
        clientWidth: 0,
        trackWidth: 0,
        maxGridScroll: 0,
        thumbWidth: 64,
        maxThumbX: 0,
      };
      setHasHorizontalOverflow((prev) => (prev ? false : prev));
      return;
    }

    const sw = scroller.scrollWidth;
    const cw = scroller.clientWidth;
    const hasOverflow = sw > cw + 1;
    const maxGridScroll = Math.max(0, sw - cw);
    const trackWidth = track ? track.clientWidth : 0;
    const thumbWidth =
      trackWidth > 0 && sw > 0
        ? Math.max(56, Math.min(trackWidth, Math.round(trackWidth * (cw / sw))))
        : 64;
    const maxThumbX = Math.max(0, trackWidth - thumbWidth);

    scrollMetricsRef.current = {
      scrollWidth: sw,
      clientWidth: cw,
      trackWidth,
      maxGridScroll,
      thumbWidth,
      maxThumbX,
    };

    if (thumb && thumbWidth > 0) {
      thumb.style.width = `${thumbWidth}px`;
    }
    applyThumbPosition(scroller.scrollLeft);
    setHasHorizontalOverflow((prev) => (prev === hasOverflow ? prev : hasOverflow));
  }, [applyThumbPosition, getGridScroller]);

  useEffect(() => {
    const wrapper = gridWrapperRef.current;
    if (!wrapper) return;

    let measureRafId = 0;
    let scrollRafId = 0;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let boundScroller: HTMLElement | null = null;
    let boundContent: HTMLElement | null = null;

    const scheduleMeasure = () => {
      if (measureRafId) cancelAnimationFrame(measureRafId);
      measureRafId = requestAnimationFrame(() => {
        measureRafId = 0;
        refreshScrollMetrics();
      });
    };

    const handleGridScroll = () => {
      // Skip redundant RAF scheduling while thumb drag directly syncs DOM
      if (dragStateRef.current) return;
      if (scrollRafId) return;
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = 0;
        if (boundScroller) {
          applyThumbPosition(boundScroller.scrollLeft);
        }
      });
    };

    const bindScroller = (forceMeasure = false) => {
      const nextScroller = getGridScroller();
      const nextContent = wrapper.querySelector<HTMLElement>(
        ".MuiDataGrid-virtualScrollerContent, .MuiDataGrid-virtualScrollerRenderZone"
      );

      let changed = false;
      if (nextScroller !== boundScroller) {
        if (boundScroller) {
          boundScroller.removeEventListener("scroll", handleGridScroll);
          if (resizeObserver) resizeObserver.unobserve(boundScroller);
        }
        boundScroller = nextScroller;
        if (boundScroller) {
          boundScroller.addEventListener("scroll", handleGridScroll, { passive: true });
          if (resizeObserver) resizeObserver.observe(boundScroller);
        }
        changed = true;
      }

      if (nextContent !== boundContent) {
        if (boundContent && resizeObserver) {
          resizeObserver.unobserve(boundContent);
        }
        boundContent = nextContent;
        if (boundContent && resizeObserver) {
          resizeObserver.observe(boundContent);
        }
        changed = true;
      }

      if (changed || forceMeasure) {
        scheduleMeasure();
      }
    };

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(wrapper);
      if (scrollTrackRef.current) {
        resizeObserver.observe(scrollTrackRef.current);
      }
    }

    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        // Fast-path: ignore virtualization DOM churn while scroller stays mounted
        if (boundScroller && boundScroller.isConnected) return;
        bindScroller(true);
      });
      mutationObserver.observe(wrapper, { childList: true, subtree: true });
    }

    bindScroller(true);
    window.addEventListener("resize", scheduleMeasure, { passive: true });
    const settleTimer = window.setTimeout(() => bindScroller(true), 150);

    return () => {
      if (measureRafId) cancelAnimationFrame(measureRafId);
      if (scrollRafId) cancelAnimationFrame(scrollRafId);
      window.clearTimeout(settleTimer);
      window.removeEventListener("resize", scheduleMeasure);
      if (boundScroller) {
        boundScroller.removeEventListener("scroll", handleGridScroll);
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      if (mutationObserver) {
        mutationObserver.disconnect();
      }
    };
  }, [
    applyThumbPosition,
    getGridScroller,
    refreshScrollMetrics,
    leads,
    loading,
    paginationModel,
    statusFilter,
    categoryFilter,
    followUpFilter,
    monthFilter,
    yearFilter,
    debouncedSearch,
    canManageRecruitment,
  ]);

  // Measure track width once the sticky bar becomes visible
  useEffect(() => {
    if (!hasHorizontalOverflow) return;
    const track = scrollTrackRef.current;
    if (!track) return;
    const raf = requestAnimationFrame(refreshScrollMetrics);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(refreshScrollMetrics);
      ro.observe(track);
    }
    return () => {
      cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
    };
  }, [hasHorizontalOverflow, refreshScrollMetrics]);

  const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const scroller = getGridScroller();
    if (!scroller) return;

    // Ensure cached metrics are fresh once at drag start (never during move)
    const m = scrollMetricsRef.current;
    if (m.maxGridScroll <= 0 || m.maxThumbX <= 0) {
      refreshScrollMetrics();
    }
    const fresh = scrollMetricsRef.current;
    if (fresh.maxGridScroll <= 0 || fresh.maxThumbX <= 0) return;

    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startScrollLeft: scroller.scrollLeft,
      maxGridScroll: fresh.maxGridScroll,
      maxThumbX: fresh.maxThumbX,
      scroller,
    };
    e.currentTarget.setAttribute("data-dragging", "true");
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const deltaX = e.clientX - drag.startClientX;
    const nextScrollLeft = Math.min(
      drag.maxGridScroll,
      Math.max(
        0,
        drag.startScrollLeft + (deltaX / drag.maxThumbX) * drag.maxGridScroll
      )
    );
    // Direct DOM write on both grid scroller and thumb — zero React re-renders
    drag.scroller.scrollLeft = nextScrollLeft;
    applyThumbPosition(nextScrollLeft);
  };

  const handleThumbPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    e.currentTarget.removeAttribute("data-dragging");
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const scroller = getGridScroller();
    const track = scrollTrackRef.current;
    if (!scroller || !track) return;

    const m = scrollMetricsRef.current;
    if (m.maxGridScroll <= 0 || m.maxThumbX <= 0) return;

    const rect = track.getBoundingClientRect();
    const desiredThumbX = Math.min(
      m.maxThumbX,
      Math.max(0, e.clientX - rect.left - m.thumbWidth / 2)
    );
    const nextScrollLeft = (desiredThumbX / m.maxThumbX) * m.maxGridScroll;
    scroller.scrollLeft = nextScrollLeft;
    applyThumbPosition(nextScrollLeft);
  };

  const handleScrollbarKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const scroller = getGridScroller();
    if (!scroller) return;
    const maxScroll = scrollMetricsRef.current.maxGridScroll;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = Math.min(maxScroll, scroller.scrollLeft + 140);
      scroller.scrollLeft = next;
      applyThumbPosition(next);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const next = Math.max(0, scroller.scrollLeft - 140);
      scroller.scrollLeft = next;
      applyThumbPosition(next);
    }
  };

  // ── State: Feedback Snackbars ──────────────────────────────────────────────
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: "success" | "error" | "info";
  }>({
    open: false,
    message: "",
    severity: "info",
  });

  // ── Load Categories ────────────────────────────────────────────────────────
  const loadCategories = useCallback(async () => {
    if (authLoading) return;
    setCategoriesLoading(true);
    setCategoriesError(null);
    try {
      const data = await recruitmentService.getCategories();
      if (isMountedRef.current) {
        setCategories(data || []);
        setCategoriesError(null);
      }
    } catch (err: any) {
      console.error("Failed to load recruitment categories:", err);
      if (isMountedRef.current) {
        setCategoriesError(
          err?.response?.data?.detail || "Failed to load recruitment categories."
        );
      }
    } finally {
      if (isMountedRef.current) {
        setCategoriesLoading(false);
      }
    }
  }, [authLoading]);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  // ── Load Active Qualifications ─────────────────────────────────────────────
  const loadQualifications = useCallback(async () => {
    if (authLoading) return;
    setQualificationsLoading(true);
    setQualificationsError(null);
    try {
      const data = await recruitmentService.getQualifications();
      if (isMountedRef.current) {
        setQualifications(data || []);
        setQualificationsError(null);
      }
    } catch (err: any) {
      console.error("Failed to load recruitment qualifications:", err);
      if (isMountedRef.current) {
        setQualificationsError(
          err?.response?.data?.detail || "Failed to load qualification options."
        );
      }
    } finally {
      if (isMountedRef.current) {
        setQualificationsLoading(false);
      }
    }
  }, [authLoading]);

  useEffect(() => {
    loadQualifications();
  }, [loadQualifications]);

  // ── Load Leads ─────────────────────────────────────────────────────────────
  const fetchLeads = useCallback(async () => {
    if (authLoading) return;
    const reqId = ++latestRequestIdRef.current;
    try {
      setLoading(true);
      setError(null);
      const offset = paginationModel.page * paginationModel.pageSize;
      const resp = await recruitmentService.getLeads({
        search: debouncedSearch,
        status: statusFilter,
        category_id: categoryFilter ? Number(categoryFilter) : undefined,
        follow_up: (followUpFilter as any) || undefined,
        month: monthFilter && monthFilter !== "all" ? `${yearFilter}-${monthFilter}` : undefined,
        limit: paginationModel.pageSize,
        offset,
      });
      // Prevent stale requests or unmounted component from overwriting state
      if (reqId === latestRequestIdRef.current && isMountedRef.current) {
        setLeads(resp.leads || []);
        setTotalCount(resp.total || 0);
        setError(null);
      }
    } catch (err: any) {
      if (reqId === latestRequestIdRef.current && isMountedRef.current) {
        console.error("Error fetching candidate leads:", err);
        const status = err?.response?.status;
        if (status === 401) {
          setError(
            err?.response?.data?.detail || "Authentication required. Your session may have expired. Please log in again."
          );
        } else {
          setError(
            err?.response?.data?.detail || "Failed to load candidate leads. Please try again."
          );
        }
      }
    } finally {
      if (reqId === latestRequestIdRef.current && isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [
    authLoading,
    paginationModel.page,
    paginationModel.pageSize,
    debouncedSearch,
    statusFilter,
    categoryFilter,
    followUpFilter,
    monthFilter,
    yearFilter,
  ]);

  useEffect(() => {
    if (!authLoading) {
      fetchLeads();
    }
  }, [fetchLeads, authLoading]);

  // ── Load Activities for Details Drawer ─────────────────────────────────────
  const loadActivities = useCallback(async (leadId: number) => {
    try {
      setActivitiesLoading(true);
      const resp = await recruitmentService.getActivities(leadId, "desc");
      if (isMountedRef.current) {
        setActivities(resp.activities || []);
      }
    } catch (err) {
      console.error("Error loading candidate activities:", err);
    } finally {
      if (isMountedRef.current) {
        setActivitiesLoading(false);
      }
    }
  }, []);

  const handleOpenDetails = (lead: RecruitmentLead) => {
    setSelectedLead(lead);
    setDrawerTab(0);
    setDrawerOpen(true);
    loadActivities(lead.lead_id);
  };

  const handleCloseDrawer = () => {
    setDrawerOpen(false);
    setSelectedLead(null);
    setActivities([]);
  };

  // ── Multi-Step Form Handlers (Phase 4.2) ───────────────────────────────────
  const handleOpenCreateDialog = () => {
    setEditingCandidate(null);
    setCandidateFormOpen(true);
  };

  const handleOpenEditDialog = (lead: RecruitmentLead) => {
    setEditingCandidate(lead);
    setCandidateFormOpen(true);
  };

  const handleCloseCandidateForm = () => {
    setCandidateFormOpen(false);
    setEditingCandidate(null);
  };

  const handleCandidateFormSuccess = (savedLead: RecruitmentLead, isEdit: boolean) => {
    setSnackbar({
      open: true,
      message: isEdit
        ? `Candidate ${savedLead.candidate_name} (${savedLead.lead_code}) updated successfully!`
        : `Candidate ${savedLead.candidate_name} (${savedLead.lead_code}) registered successfully!`,
      severity: "success",
    });
    setCandidateFormOpen(false);
    setEditingCandidate(null);
    fetchLeads();
    if (selectedLead && selectedLead.lead_id === savedLead.lead_id) {
      setSelectedLead(savedLead);
      loadActivities(savedLead.lead_id);
    }
  };

  const handleCategoriesChanged = useCallback(
    (event: CategoryChangeEvent) => {
      loadCategories();
      if (event.action === "rename") {
        // Backend atomically updates linked candidate category_name; refresh list to reflect it
        fetchLeads();
        setSelectedLead((prev) =>
          prev && prev.category_id === event.categoryId
            ? { ...prev, category_name: event.categoryName }
            : prev
        );
      } else if (event.action === "delete") {
        if (categoryFilter && Number(categoryFilter) === event.categoryId) {
          setCategoryFilter("");
          setPaginationModel((p) => ({ ...p, page: 0 }));
        }
      }
    },
    [loadCategories, fetchLeads, categoryFilter]
  );

  const handleQualificationsChanged = useCallback(
    (event: QualificationChangeEvent) => {
      loadQualifications();
      if (event.action === "rename") {
        fetchLeads();
        setSelectedLead((prev) => {
          if (!prev || !prev.highest_qualification || !event.oldName) return prev;
          return prev.highest_qualification.trim().toLowerCase() ===
            event.oldName.trim().toLowerCase()
            ? { ...prev, highest_qualification: event.qualificationName }
            : prev;
        });
      }
    },
    [loadQualifications, fetchLeads]
  );

  const handleCategoryNotify = useCallback(
    (message: string, severity: "success" | "error" | "info") => {
      setSnackbar({ open: true, message, severity });
    },
    []
  );

  // ── Permanent Candidate Deletion Handlers ──────────────────────────────────
  const handleOpenDeleteDialog = (lead: RecruitmentLead) => {
    setDeleteError(null);
    setDeleteTarget(lead);
  };

  const handleCloseDeleteDialog = () => {
    if (deletingCandidate) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const handleConfirmDeleteCandidate = async () => {
    if (!deleteTarget || deletingCandidate) return;
    setDeletingCandidate(true);
    setDeleteError(null);

    try {
      const resp = await recruitmentService.deleteLead(deleteTarget.lead_id);
      if (!isMountedRef.current) return;

      const deletedId = deleteTarget.lead_id;
      const deletedName = resp.candidate_name || deleteTarget.candidate_name;
      const deletedCode = resp.lead_code || deleteTarget.lead_code;

      setDeleteTarget(null);
      setDeleteError(null);

      // Close details drawer if the deleted candidate was open
      if (selectedLead && selectedLead.lead_id === deletedId) {
        setDrawerOpen(false);
        setSelectedLead(null);
        setActivities([]);
      }

      setSnackbar({
        open: true,
        message: `Candidate ${deletedName} (${deletedCode}) permanently deleted.`,
        severity: "success",
      });

      // Step back a page if we removed the last row on a non-first page
      if (leads.length === 1 && paginationModel.page > 0) {
        setPaginationModel((p) => ({ ...p, page: p.page - 1 }));
      } else {
        fetchLeads();
      }
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const detail = err?.response?.data?.detail;
      const msg =
        typeof detail === "string" && detail.trim()
          ? detail
          : err?.message || "Failed to delete candidate. Please try again.";
      setDeleteError(msg);
    } finally {
      if (isMountedRef.current) {
        setDeletingCandidate(false);
      }
    }
  };

  const handleOpenHistoryDrawer = (lead: RecruitmentLead) => {
    setHistoryLead(lead);
    setHistoryDrawerOpen(true);
  };

  const handleCloseHistoryDrawer = () => {
    setHistoryDrawerOpen(false);
    setHistoryLead(null);
  };

  const handleStatusChangeSuccess = (updatedLead: RecruitmentLead, changed: boolean) => {
    setSnackbar({
      open: true,
      message: changed
        ? `Status for ${updatedLead.candidate_name} updated to ${updatedLead.status}.`
        : `Status for ${updatedLead.candidate_name} is already ${updatedLead.status}.`,
      severity: changed ? "success" : "info",
    });
    fetchLeads();
    if (selectedLead && selectedLead.lead_id === updatedLead.lead_id) {
      setSelectedLead(updatedLead);
      loadActivities(updatedLead.lead_id);
    }
    if (historyLead && historyLead.lead_id === updatedLead.lead_id) {
      setHistoryLead(updatedLead);
      setHistoryRefreshSignal((s) => s + 1);
    }
  };

  const handleClearFilters = () => {
    setSearchTerm("");
    setDebouncedSearch("");
    setStatusFilter("");
    setCategoryFilter("");
    setFollowUpFilter("");
    setMonthFilter("all");
    setYearFilter(currentIstYear);
    setPaginationModel((prev) => ({ ...prev, page: 0 }));
  };

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
      statusFilter ||
      categoryFilter ||
      followUpFilter ||
      monthFilter !== "all"
  );

  // ── DataGrid Columns ───────────────────────────────────────────────────────
  const columns: GridColDef<RecruitmentLead>[] = [
    {
      field: "actions",
      headerName: "Actions",
      width: 76,
      minWidth: 72,
      sortable: false,
      filterable: false,
      disableColumnMenu: true,
      align: "center",
      headerAlign: "center",
      renderCell: (params: GridRenderCellParams<RecruitmentLead>) => {
        const isOpen =
          Boolean(actionMenuAnchorEl) && actionMenuLead?.lead_id === params.row.lead_id;
        return (
          <Tooltip title="Open candidate actions: View, Comment History, and Delete">
            <IconButton
              size="small"
              aria-label={`Actions for ${params.row.candidate_name}`}
              aria-controls={isOpen ? "recruitment-row-actions-menu" : undefined}
              aria-haspopup="menu"
              aria-expanded={isOpen ? "true" : undefined}
              onClick={(e) => handleOpenActionMenu(e, params.row)}
              sx={{
                color: theme.palette.mode === "dark" ? "#E2E8F0" : "#334155",
                "&:hover": {
                  bgcolor:
                    theme.palette.mode === "dark"
                      ? "rgba(255, 255, 255, 0.1)"
                      : "rgba(15, 23, 42, 0.06)",
                },
              }}
            >
              <MoreVertIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        );
      },
    },
    {
      field: "lead_code",
      headerName: "Candidate Code",
      width: 130,
      minWidth: 120,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string>) => (
        <Chip
          label={params.value}
          size="small"
          color="primary"
          variant="outlined"
          sx={{ fontWeight: 600, fontSize: "0.75rem" }}
        />
      ),
    },
    {
      field: "candidate_name",
      headerName: "Candidate Name",
      flex: 1.2,
      minWidth: 190,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string>) => (
        <Box sx={{ overflow: "hidden", minWidth: 0, width: "100%" }}>
          <Typography variant="body2" noWrap sx={{ fontWeight: 600, color: "text.primary" }}>
            {params.value}
          </Typography>
          {(params.row.current_designation || params.row.current_company) && (
            <Typography variant="caption" color="text.secondary" noWrap display="block">
              {[params.row.current_designation, params.row.current_company]
                .filter(Boolean)
                .join(" at ")}
            </Typography>
          )}
        </Box>
      ),
    },
    {
      field: "category_name",
      headerName: "Category",
      width: 155,
      minWidth: 135,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string>) => (
        <Chip
          label={params.value || "Uncategorized"}
          size="small"
          sx={{
            maxWidth: "100%",
            bgcolor: theme.palette.mode === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)",
            fontWeight: 500,
            fontSize: "0.75rem",
          }}
        />
      ),
    },
    {
      field: "phone",
      headerName: "Contact",
      width: 135,
      minWidth: 125,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string>) => (
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
          <PhoneIcon sx={{ fontSize: 15, color: "text.secondary", flexShrink: 0 }} />
          <Typography variant="body2" noWrap>{params.value}</Typography>
        </Box>
      ),
    },
    {
      field: "status",
      headerName: "Status",
      width: canManageRecruitment ? 185 : 155,
      minWidth: canManageRecruitment ? 175 : 145,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, RecruitmentStatus>) => {
        const status = params.value || "Lead Generated";
        const color = STATUS_COLORS[status] || "default";
        if (!canManageRecruitment) {
          return (
            <Chip
              label={status}
              color={color}
              size="small"
              sx={{ fontWeight: 600, fontSize: "0.75rem" }}
            />
          );
        }
        return (
          <Tooltip
            title="Select a new status (requires a mandatory comment)"
            placement="top"
            enterDelay={400}
          >
            <Box sx={{ width: "100%", maxWidth: 170 }}>
              <Select
                size="small"
                value={status}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  e.stopPropagation();
                  const nextStatus = e.target.value as RecruitmentStatus;
                  if (nextStatus !== status) {
                    setStatusChangeTarget({ lead: params.row, newStatus: nextStatus });
                  }
                }}
                renderValue={(selected) => (
                  <Chip
                    label={selected}
                    color={STATUS_COLORS[selected as RecruitmentStatus] || "default"}
                    size="small"
                    sx={{ fontWeight: 600, fontSize: "0.72rem", pointerEvents: "none" }}
                  />
                )}
                sx={{
                  width: "100%",
                  "& .MuiSelect-select": { py: 0.4, pl: 0.5 },
                  "& .MuiOutlinedInput-notchedOutline": { borderColor: "transparent" },
                  "&:hover .MuiOutlinedInput-notchedOutline": { borderColor: "divider" },
                }}
              >
                {ALLOWED_RECRUITMENT_STATUSES.map((st) => (
                  <MenuItem key={st} value={st}>
                    <Chip
                      label={st}
                      color={STATUS_COLORS[st] || "default"}
                      size="small"
                      sx={{ fontWeight: 600, fontSize: "0.72rem" }}
                    />
                  </MenuItem>
                ))}
              </Select>
            </Box>
          </Tooltip>
        );
      },
    },
    {
      field: "total_experience_years",
      headerName: "Experience",
      width: 105,
      minWidth: 95,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, number>) => (
        <Typography variant="body2">
          {params.value !== undefined && params.value !== null ? `${params.value} yrs` : "—"}
        </Typography>
      ),
    },
    {
      field: "follow_up_date",
      headerName: "Follow-up",
      width: 130,
      minWidth: 120,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string | null>) => {
        if (!params.value) return <Typography variant="caption" color="text.secondary">—</Typography>;
        const todayStr = new Date().toISOString().slice(0, 10);
        const isOverdue = params.value < todayStr;
        const isToday = params.value === todayStr;

        return (
          <Chip
            icon={<CalendarIcon sx={{ fontSize: "14px !important" }} />}
            label={params.value}
            size="small"
            color={isOverdue ? "error" : isToday ? "warning" : "default"}
            variant={isOverdue || isToday ? "filled" : "outlined"}
            sx={{ fontSize: "0.72rem" }}
          />
        );
      },
    },
    {
      field: "created_at",
      headerName: "Created At",
      width: 120,
      minWidth: 110,
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string | null>) => (
        <Typography variant="body2" color="text.secondary" noWrap>
          {formatCreatedDate(params.value)}
        </Typography>
      ),
    },
    {
      field: "resume_url",
      headerName: "Resume",
      width: 84,
      minWidth: 76,
      align: "center",
      headerAlign: "center",
      renderCell: (params: GridRenderCellParams<RecruitmentLead, string | null>) => {
        if (!params.value) return <Typography variant="caption" color="text.secondary">—</Typography>;
        return (
          <Tooltip title="Open Google Drive Resume">
            <IconButton
              size="small"
              color="primary"
              component="a"
              href={params.value}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              <OpenInNewIcon sx={{ fontSize: 18 }} />
            </IconButton>
          </Tooltip>
        );
      },
    },
    {
      field: "latest_comment",
      headerName: "Latest Comment",
      flex: 1.5,
      minWidth: 310,
      sortable: false,
      renderHeader: () => (
        <Tooltip
          title="Most recent Status Change or General Comment recorded for this candidate"
          arrow
        >
          <Box
            sx={{
              display: "inline-flex",
              alignItems: "center",
              gap: 0.6,
              fontWeight: 700,
            }}
          >
            <span>Latest Comment</span>
            <HelpIcon sx={{ fontSize: 16, color: "text.secondary" }} />
          </Box>
        </Tooltip>
      ),
      renderCell: (
        params: GridRenderCellParams<RecruitmentLead, RecruitmentStatusHistoryEntry | null | undefined>
      ) => {
        const entry = params.value;
        if (!entry || !entry.comment) {
          return (
            <Typography
              sx={{
                fontSize: "0.9rem",
                color: "text.secondary",
                alignSelf: "flex-start",
              }}
            >
              —
            </Typography>
          );
        }

        const isStatusChange = entry.entry_type === "status_change";
        const isDark = theme.palette.mode === "dark";
        const badgeLabel = isStatusChange ? "Status Change" : "General Comment";
        const badgeColor = isStatusChange
          ? isDark
            ? "#93C5FD"
            : "#1D4ED8"
          : isDark
          ? "#CBD5E1"
          : "#334155";
        const badgeBg = isStatusChange
          ? isDark
            ? "rgba(59, 130, 246, 0.2)"
            : "rgba(37, 99, 235, 0.1)"
          : isDark
          ? "rgba(148, 163, 184, 0.16)"
          : "#E2E8F0";

        return (
          <Box
            sx={{
              width: "100%",
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              justifyContent: "flex-start",
              gap: 0.65,
            }}
          >
            <Box
              sx={{
                display: "inline-flex",
                alignItems: "center",
                gap: 0.45,
                px: 0.9,
                py: 0.2,
                borderRadius: 1,
                fontSize: "0.72rem",
                fontWeight: 600,
                lineHeight: 1.35,
                bgcolor: badgeBg,
                color: badgeColor,
                flexShrink: 0,
              }}
            >
              {isStatusChange ? (
                <StatusChangeIcon sx={{ fontSize: 13 }} />
              ) : (
                <CommentIcon sx={{ fontSize: 12 }} />
              )}
              {badgeLabel}
            </Box>
            <Typography
              sx={{
                width: "100%",
                fontSize: "0.9rem",
                fontWeight: 500,
                color: isDark ? "#F8FAFC" : "#0F172A",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                overflowWrap: "anywhere",
                lineHeight: 1.55,
              }}
            >
              {entry.comment}
            </Typography>
          </Box>
        );
      },
    },
  ];

  return (
    <Box
      sx={{
        width: "100%",
        minWidth: 0,
        maxWidth: 1600,
        mx: "auto",
        boxSizing: "border-box",
      }}
    >
      {/* ── Page Header ──────────────────────────────────────────────────────── */}
      <Box
        sx={{
          display: "flex",
          flexDirection: { xs: "column", md: "row" },
          justifyContent: "space-between",
          alignItems: { xs: "flex-start", md: "center" },
          flexWrap: "wrap",
          gap: 2,
          mb: 3,
          minWidth: 0,
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Box
              sx={{
                width: 42,
                height: 42,
                flexShrink: 0,
                borderRadius: 2,
                bgcolor: "primary.main",
                color: "white",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                boxShadow: "0 4px 12px rgba(37, 99, 235, 0.25)",
              }}
            >
              <CandidateIcon />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="h5" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
                {t("recruitment.title", "Recruitment Workspace")}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {t("recruitment.subtitle", "Candidate talent pipeline, applications, and status tracker")}
              </Typography>
            </Box>
          </Box>
        </Box>

        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 1.25,
            width: { xs: "100%", md: "auto" },
          }}
        >
          <Tooltip title="Refresh Candidate List">
            <IconButton
              onClick={fetchLeads}
              disabled={loading}
              sx={{
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 2,
              }}
            >
              <RefreshIcon sx={{ animation: loading ? "spin 1s linear infinite" : undefined }} />
            </IconButton>
          </Tooltip>

          <Tooltip title="Open Recruitment Help & Quick User Guide">
            <IconButton
              onClick={() => setHelpOpen(true)}
              aria-label="Open Recruitment Help Guide"
              sx={{
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 2,
                color: "primary.main",
              }}
            >
              <HelpIcon />
            </IconButton>
          </Tooltip>

          {/* Recruitment Settings Action - Strictly gated by settings permissions */}
          {canOpenSettings && (
            <Tooltip title="Manage configurable options used in the Recruitment module.">
              <Button
                variant="outlined"
                color="primary"
                startIcon={<SettingsIcon />}
                onClick={() => setSettingsOpen(true)}
                sx={{
                  textTransform: "none",
                  fontWeight: 600,
                  borderRadius: 2,
                  px: 2,
                }}
              >
                {t("recruitment.settings", "Recruitment Settings")}
              </Button>
            </Tooltip>
          )}

          {/* Create Candidate Action - Restricted to manage_recruitment */}
          <PermissionGate permission={PERMISSIONS.MANAGE_RECRUITMENT}>
            <Button
              variant="contained"
              color="primary"
              startIcon={<AddIcon />}
              onClick={handleOpenCreateDialog}
              sx={{
                textTransform: "none",
                fontWeight: 600,
                borderRadius: 2,
                px: 2.5,
                boxShadow: "0 4px 14px rgba(37, 99, 235, 0.35)",
              }}
            >
              {t("recruitment.addCandidate", "Add Candidate")}
            </Button>
          </PermissionGate>
        </Box>
      </Box>

      {/* ── Error Banner ─────────────────────────────────────────────────────── */}
      {error && (
        <Alert
          severity="error"
          sx={{ mb: 2.5, borderRadius: 2 }}
          action={
            error.toLowerCase().includes("authentication") ||
            error.toLowerCase().includes("log in") ||
            error.toLowerCase().includes("session") ? (
              <Button color="inherit" size="small" onClick={() => (window.location.href = "/login")}>
                Log In
              </Button>
            ) : (
              <Button color="inherit" size="small" onClick={fetchLeads}>
                Retry
              </Button>
            )
          }
        >
          {error}
        </Alert>
      )}

      {/* ── Filter Card ──────────────────────────────────────────────────────── */}
      <Card
        sx={{
          mb: 3,
          width: "100%",
          minWidth: 0,
          maxWidth: "100%",
          borderRadius: 2.5,
          border: "1px solid",
          borderColor: "divider",
          boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
        }}
      >
        <CardContent sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Grid container spacing={2} alignItems="center">
            {/* Search Input */}
            <Grid item xs={12} sm={6} md={4}>
              <TextField
                fullWidth
                size="small"
                placeholder={t("recruitment.searchPlaceholder", "Search by name, phone, email, code...")}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon sx={{ color: "text.secondary", fontSize: 20 }} />
                    </InputAdornment>
                  ),
                }}
              />
            </Grid>

            {/* Status Filter */}
            <Grid item xs={12} sm={6} md={2.5}>
              <FormControl fullWidth size="small">
                <InputLabel>{t("common.status", "Status")}</InputLabel>
                <Select
                  value={statusFilter}
                  label={t("common.status", "Status")}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPaginationModel((p) => ({ ...p, page: 0 }));
                  }}
                >
                  <MenuItem value="">{t("common.allStatuses", "All Statuses")}</MenuItem>
                  {ALLOWED_RECRUITMENT_STATUSES.map((st) => (
                    <MenuItem key={st} value={st}>
                      {st}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>

            {/* Category Filter */}
            <Grid item xs={12} sm={6} md={3}>
              <FormControl fullWidth size="small">
                <InputLabel>{t("recruitment.category", "Category")}</InputLabel>
                <Select
                  value={categoryFilter}
                  label={t("recruitment.category", "Category")}
                  onChange={(e) => {
                    setCategoryFilter(e.target.value);
                    setPaginationModel((p) => ({ ...p, page: 0 }));
                  }}
                >
                  <MenuItem value="">{t("common.allCategories", "All Categories")}</MenuItem>
                  {categories.map((cat) => (
                    <MenuItem key={cat.category_id} value={cat.category_id}>
                      {cat.category_name || cat.name}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>

            {/* Follow-up State Filter */}
            <Grid item xs={12} sm={6} md={2.5}>
              <FormControl fullWidth size="small">
                <InputLabel>{t("recruitment.followUp", "Follow-up")}</InputLabel>
                <Select
                  value={followUpFilter}
                  label={t("recruitment.followUp", "Follow-up")}
                  onChange={(e) => {
                    setFollowUpFilter(e.target.value);
                    setPaginationModel((p) => ({ ...p, page: 0 }));
                  }}
                >
                  <MenuItem value="">All Follow-up States</MenuItem>
                  <MenuItem value="today">Scheduled Today</MenuItem>
                  <MenuItem value="overdue">Overdue</MenuItem>
                  <MenuItem value="upcoming">Upcoming</MenuItem>
                  <MenuItem value="has_follow_up">Any Scheduled Follow-up</MenuItem>
                </Select>
              </FormControl>
            </Grid>

            {/* Month Filter (created_at, IST) */}
            <Grid item xs={12} sm={6} md={2.5}>
              <FormControl fullWidth size="small">
                <InputLabel id="recruitment-month-filter-label">
                  {t("recruitment.month", "Month")}
                </InputLabel>
                <Select
                  labelId="recruitment-month-filter-label"
                  value={monthFilter}
                  label={t("recruitment.month", "Month")}
                  onChange={(e) => {
                    const next = e.target.value;
                    setMonthFilter(next || "all");
                    setPaginationModel((p) => ({ ...p, page: 0 }));
                  }}
                >
                  <MenuItem value="all">{t("recruitment.allMonths", "All Months")}</MenuItem>
                  {MONTH_OPTIONS.map((m) => (
                    <MenuItem key={m.value} value={m.value}>
                      {m.label}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>

            {/* Year Filter */}
            <Grid item xs={12} sm={6} md={1.5}>
              <FormControl fullWidth size="small" disabled={monthFilter === "all"}>
                <InputLabel id="recruitment-year-filter-label">
                  {t("recruitment.year", "Year")}
                </InputLabel>
                <Select
                  labelId="recruitment-year-filter-label"
                  value={yearFilter}
                  label={t("recruitment.year", "Year")}
                  onChange={(e) => {
                    setYearFilter(Number(e.target.value));
                    setPaginationModel((p) => ({ ...p, page: 0 }));
                  }}
                >
                  {yearOptions.map((yr) => (
                    <MenuItem key={yr} value={yr}>
                      {yr}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>

            {/* Clear Button */}
            {hasActiveFilters && (
              <Grid item xs={12} md={8} sx={{ display: "flex", justifyContent: "flex-end" }}>
                <Tooltip title="Clear All Filters">
                  <Button
                    size="small"
                    variant="text"
                    color="inherit"
                    startIcon={<ClearIcon />}
                    onClick={handleClearFilters}
                    sx={{ textTransform: "none", fontSize: "0.8rem" }}
                  >
                    Clear
                  </Button>
                </Tooltip>
              </Grid>
            )}
          </Grid>
        </CardContent>
      </Card>

      {/* ── Candidates DataGrid Card ─────────────────────────────────────────── */}
      <Card
        sx={{
          width: "100%",
          minWidth: 0,
          maxWidth: "100%",
          borderRadius: 2.5,
          border: "1px solid",
          borderColor: "divider",
          overflow: "visible",
          boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
          position: "relative",
        }}
      >
        <Box
          ref={gridWrapperRef}
          sx={{
            height: { xs: "calc(100vh - 210px)", md: "min(680px, calc(100vh - 230px))" },
            minHeight: 380,
            width: "100%",
            minWidth: 0,
            maxWidth: "100%",
            overflowX: "clip",
            borderRadius: 2.5,
          }}
        >
          {loading && leads.length === 0 ? (
            <TableSkeleton rows={8} columns={6} />
          ) : (
            <DataGrid
              rows={leads}
              columns={columns}
              getRowId={(row) => row.lead_id}
              rowCount={totalCount}
              loading={loading}
              paginationMode="server"
              paginationModel={paginationModel}
              onPaginationModelChange={setPaginationModel}
              pageSizeOptions={[10, 25, 50, 100]}
              disableRowSelectionOnClick
              getRowHeight={() => "auto"}
              getEstimatedRowHeight={() => 76}
              sx={{
                border: "none",
                width: "100%",
                minWidth: 0,
                borderRadius: 2.5,
                "& .MuiDataGrid-virtualScroller": {
                  overflowX: "auto",
                  ...(hasHorizontalOverflow
                    ? {
                        "&::-webkit-scrollbar:horizontal": {
                          height: 0,
                          display: "none",
                        },
                      }
                    : {}),
                },
                "& .MuiDataGrid-cell": {
                  display: "flex",
                  alignItems: "flex-start",
                  py: 1.5,
                },
                "& .MuiDataGrid-cell[data-field='latest_comment']": {
                  whiteSpace: "normal",
                  lineHeight: 1.55,
                },
                "& .MuiDataGrid-row:hover": {
                  backgroundColor:
                    theme.palette.mode === "dark"
                      ? "rgba(255, 255, 255, 0.04)"
                      : "rgba(0, 0, 0, 0.02)",
                },
                "& .MuiDataGrid-cell:focus": {
                  outline: "none",
                },
                "& .MuiDataGrid-cell:focus-within": {
                  outline: "none",
                },
                "& .MuiDataGrid-columnHeaders": {
                  backgroundColor:
                    theme.palette.mode === "dark"
                      ? "rgba(255, 255, 255, 0.05)"
                      : "rgba(0, 0, 0, 0.02)",
                  fontWeight: 700,
                },
              }}
              localeText={{
                noRowsLabel: (
                  <Box sx={{ py: 6, textAlign: "center" }}>
                    <CandidateIcon sx={{ fontSize: 48, color: "text.disabled", mb: 1 }} />
                    <Typography variant="body1" sx={{ fontWeight: 600 }}>
                      No candidate leads found
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {hasActiveFilters
                        ? "Try clearing filters to see more results."
                        : "Click 'Add Candidate' to record the first applicant."}
                    </Typography>
                  </Box>
                ) as any,
              }}
            />
          )}
        </Box>

        {/* Compact Synchronized Sticky Horizontal Scrollbar */}
        <Box
          sx={{
            position: "sticky",
            bottom: 18,
            zIndex: 4,
            display: hasHorizontalOverflow ? "flex" : "none",
            justifyContent: "center",
            alignItems: "center",
            width: "100%",
            px: 2,
            pt: 1,
            pb: 1.75,
            pointerEvents: "none",
          }}
        >
          <Box
            sx={{
              pointerEvents: "auto",
              display: "flex",
              alignItems: "center",
              width: "clamp(200px, 38vw, 400px)",
              maxWidth: "100%",
              px: 1.5,
              py: 0.9,
              borderRadius: 999,
              border: "1px solid",
              borderColor:
                theme.palette.mode === "dark"
                  ? "rgba(148, 163, 184, 0.25)"
                  : "rgba(15, 23, 42, 0.14)",
              bgcolor:
                theme.palette.mode === "dark"
                  ? "rgba(15, 23, 42, 0.92)"
                  : "rgba(255, 255, 255, 0.94)",
              boxShadow:
                theme.palette.mode === "dark"
                  ? "0 4px 14px rgba(0, 0, 0, 0.45)"
                  : "0 4px 14px rgba(15, 23, 42, 0.12)",
              backdropFilter: "blur(8px)",
            }}
          >
            <Box
              ref={scrollTrackRef}
              role="scrollbar"
              tabIndex={0}
              aria-label="Scroll table horizontally"
              aria-orientation="horizontal"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
              onClick={handleTrackClick}
              onKeyDown={handleScrollbarKeyDown}
              sx={{
                position: "relative",
                width: "100%",
                height: 8,
                borderRadius: 999,
                cursor: "pointer",
                touchAction: "none",
                bgcolor:
                  theme.palette.mode === "dark"
                    ? "rgba(148, 163, 184, 0.22)"
                    : "rgba(15, 23, 42, 0.1)",
                "&:focus-visible": {
                  outline: "2px solid",
                  outlineColor: "primary.main",
                  outlineOffset: 3,
                },
              }}
            >
              <Box
                ref={scrollThumbRef}
                onPointerDown={handleThumbPointerDown}
                onPointerMove={handleThumbPointerMove}
                onPointerUp={handleThumbPointerUp}
                onPointerCancel={handleThumbPointerUp}
                sx={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  height: "100%",
                  width: "64px",
                  transform: "translate3d(0px, 0, 0)",
                  willChange: "transform",
                  borderRadius: 999,
                  cursor: "grab",
                  userSelect: "none",
                  touchAction: "none",
                  transition: "none",
                  bgcolor:
                    theme.palette.mode === "dark"
                      ? "rgba(148, 163, 184, 0.72)"
                      : "rgba(71, 85, 105, 0.62)",
                  "&:hover": {
                    bgcolor:
                      theme.palette.mode === "dark"
                        ? "rgba(148, 163, 184, 0.9)"
                        : theme.palette.primary.main,
                  },
                  "&[data-dragging='true']": {
                    cursor: "grabbing",
                    bgcolor: theme.palette.primary.main,
                  },
                }}
              />
            </Box>
          </Box>
        </Box>
      </Card>

      {/* ── Candidate Details Drawer ─────────────────────────────────────────── */}
      <Drawer
        anchor="right"
        open={drawerOpen}
        onClose={handleCloseDrawer}
        PaperProps={{
          sx: {
            width: { xs: "100%", sm: 680, md: 760 },
            p: 0,
            display: "flex",
            flexDirection: "column",
            bgcolor: theme.palette.mode === "dark" ? "background.default" : "#F1F5F9",
          },
        }}
      >
        {selectedLead && (() => {
          const isDark = theme.palette.mode === "dark";
          const secondaryText = isDark ? "#CBD5E1" : "#475569";
          const primaryText = isDark ? "#F8FAFC" : "#0F172A";
          const todayStr = new Date().toISOString().slice(0, 10);
          const followUpDate = selectedLead.follow_up_date || null;
          const isFollowUpOverdue = Boolean(followUpDate && followUpDate < todayStr);
          const isFollowUpToday = Boolean(followUpDate && followUpDate === todayStr);
          const cityValue = selectedLead.city || selectedLead.current_city || "";
          const skillList = selectedLead.key_skills
            ? selectedLead.key_skills
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
          const latestComment = selectedLead.latest_comment || null;
          const qr = selectedLead.questionnaire_responses || null;
          const hasQuestionnaire = Boolean(qr && Object.keys(qr).length > 0);

          return (
            <>
              {/* Drawer Header */}
              <Box
                sx={{
                  px: { xs: 2.25, sm: 3.5 },
                  py: 2.75,
                  borderBottom: "1px solid",
                  borderColor: "divider",
                  bgcolor: "background.paper",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 2,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "flex-start", gap: 2, minWidth: 0 }}>
                  <Box
                    sx={{
                      width: 54,
                      height: 54,
                      borderRadius: 2.5,
                      flexShrink: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontWeight: 700,
                      fontSize: "1.15rem",
                      letterSpacing: "0.03em",
                      bgcolor: isDark ? "rgba(59, 130, 246, 0.2)" : "#EFF6FF",
                      color: isDark ? "#93C5FD" : "#1D4ED8",
                      border: "1px solid",
                      borderColor: isDark ? "rgba(59, 130, 246, 0.35)" : "#BFDBFE",
                      mt: 0.25,
                    }}
                  >
                    {getCandidateInitials(selectedLead.candidate_name)}
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography
                      variant="h5"
                      sx={{
                        fontWeight: 700,
                        fontSize: { xs: "1.375rem", sm: "1.5rem" },
                        lineHeight: 1.25,
                        letterSpacing: "-0.015em",
                        color: primaryText,
                        mb: 0.4,
                      }}
                    >
                      {selectedLead.candidate_name}
                    </Typography>
                    {(selectedLead.current_designation || selectedLead.current_company) && (
                      <Typography
                        sx={{
                          fontSize: "0.95rem",
                          fontWeight: 500,
                          color: secondaryText,
                          mb: 1.25,
                        }}
                      >
                        {[selectedLead.current_designation, selectedLead.current_company]
                          .filter(Boolean)
                          .join(" at ")}
                      </Typography>
                    )}
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                      <Chip
                        label={selectedLead.status}
                        color={STATUS_COLORS[selectedLead.status] || "default"}
                        sx={{
                          fontWeight: 600,
                          fontSize: "0.84rem",
                          height: 30,
                          px: 0.5,
                        }}
                      />
                      <Chip
                        label={selectedLead.category_name || "Uncategorized"}
                        sx={{
                          fontSize: "0.84rem",
                          fontWeight: 600,
                          height: 30,
                          px: 0.5,
                          bgcolor: isDark ? "rgba(255, 255, 255, 0.1)" : "#E2E8F0",
                          color: primaryText,
                        }}
                      />
                      <Chip
                        label={selectedLead.lead_code}
                        variant="outlined"
                        sx={{
                          fontWeight: 600,
                          fontSize: "0.8125rem",
                          height: 30,
                          borderColor: isDark ? "rgba(255,255,255,0.22)" : "#CBD5E1",
                          color: secondaryText,
                        }}
                      />
                    </Box>
                  </Box>
                </Box>

                <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <PermissionGate permission={PERMISSIONS.MANAGE_RECRUITMENT}>
                    <Button
                      variant="outlined"
                      size="medium"
                      startIcon={<EditIcon sx={{ fontSize: 17 }} />}
                      onClick={() => handleOpenEditDialog(selectedLead)}
                      sx={{
                        textTransform: "none",
                        fontWeight: 600,
                        borderRadius: 1.5,
                        fontSize: "0.875rem",
                        px: 1.75,
                      }}
                    >
                      Edit
                    </Button>
                  </PermissionGate>
                  <Tooltip title="View Comment & Status History">
                    <IconButton
                      size="medium"
                      aria-label={`History for ${selectedLead.candidate_name}`}
                      onClick={() => handleOpenHistoryDrawer(selectedLead)}
                      sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
                    >
                      <HistoryIcon sx={{ fontSize: 20 }} />
                    </IconButton>
                  </Tooltip>
                  {canManageRecruitment && (
                    <Tooltip title="Permanently Delete Candidate">
                      <IconButton
                        size="medium"
                        color="error"
                        aria-label={`Delete ${selectedLead.candidate_name}`}
                        onClick={() => handleOpenDeleteDialog(selectedLead)}
                        sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
                      >
                        <DeleteIcon sx={{ fontSize: 20 }} />
                      </IconButton>
                    </Tooltip>
                  )}
                  <IconButton
                    onClick={handleCloseDrawer}
                    size="medium"
                    aria-label="Close candidate details"
                    sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
                  >
                    <CloseIcon sx={{ fontSize: 20 }} />
                  </IconButton>
                </Box>
              </Box>

              {/* Drawer Tabs */}
              <Box
                sx={{
                  borderBottom: 1,
                  borderColor: "divider",
                  px: { xs: 2.25, sm: 3.5 },
                  bgcolor: "background.paper",
                }}
              >
                <Tabs
                  value={drawerTab}
                  onChange={(_, newVal) => setDrawerTab(newVal)}
                  variant="standard"
                >
                  <Tab
                    label="Candidate Profile"
                    sx={{ textTransform: "none", fontWeight: 600, fontSize: "0.95rem", py: 1.75 }}
                  />
                  <Tab
                    label={`Activities (${activities.length})`}
                    sx={{ textTransform: "none", fontWeight: 600, fontSize: "0.95rem", py: 1.75 }}
                  />
                </Tabs>
              </Box>

              {/* Drawer Body */}
              <Box sx={{ px: { xs: 2.25, sm: 3.5 }, pb: 4, flex: 1, overflowY: "auto" }}>
                {/* Tab 0: Profile Overview (7 Structured Sections) */}
                <TabPanel value={drawerTab} index={0}>
                  {/* 1. Candidate Overview */}
                  <ProfileSection
                    icon={<PersonOutlineIcon />}
                    title="Candidate Overview"
                  >
                    <Grid container spacing={3}>
                      <ProfileField label="Candidate Code" value={selectedLead.lead_code} strong />
                      <ProfileField
                        label="Current Status"
                        value={
                          <Chip
                            label={selectedLead.status}
                            color={STATUS_COLORS[selectedLead.status] || "default"}
                            sx={{ fontWeight: 600, fontSize: "0.84rem", height: 30, px: 0.5 }}
                          />
                        }
                      />
                      <ProfileField
                        label="Recruitment Category"
                        value={selectedLead.category_name || "Uncategorized"}
                        strong
                      />
                      <ProfileField label="Candidate Source" value={selectedLead.source} />
                      <ProfileField
                        label="Profile Created"
                        value={formatCreatedDate(selectedLead.created_at)}
                      />
                      <ProfileField
                        label="Archive Status"
                        value={selectedLead.is_archived ? "Archived" : "Active"}
                      />
                      {latestComment && (
                        <Grid item xs={12}>
                          <Box
                            sx={{
                              mt: 0.5,
                              p: { xs: 2, sm: 2.5 },
                              borderRadius: 2,
                              border: "1px solid",
                              borderColor: isDark ? "rgba(255,255,255,0.14)" : "#CBD5E1",
                              borderLeftWidth: 4,
                              borderLeftColor:
                                latestComment.entry_type === "status_change"
                                  ? isDark
                                    ? "#60A5FA"
                                    : "#2563EB"
                                  : isDark
                                  ? "#94A3B8"
                                  : "#475569",
                              bgcolor: isDark ? "rgba(255, 255, 255, 0.035)" : "#F8FAFC",
                            }}
                          >
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                flexWrap: "wrap",
                                gap: 1,
                                mb: 1.25,
                              }}
                            >
                              <Typography
                                sx={{
                                  fontWeight: 700,
                                  color: secondaryText,
                                  fontSize: "0.8125rem",
                                  letterSpacing: "0.02em",
                                }}
                              >
                                Latest Comment ·{" "}
                                {latestComment.entry_type === "status_change"
                                  ? "Status Change"
                                  : "General Comment"}
                              </Typography>
                              <Button
                                size="small"
                                variant="outlined"
                                onClick={() => handleOpenHistoryDrawer(selectedLead)}
                                sx={{
                                  textTransform: "none",
                                  fontSize: "0.8125rem",
                                  fontWeight: 600,
                                  borderRadius: 1.5,
                                }}
                              >
                                View Full History
                              </Button>
                            </Box>
                            {latestComment.entry_type === "status_change" && latestComment.new_status && (
                              <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.25, flexWrap: "wrap" }}>
                                {latestComment.old_status && (
                                  <>
                                    <Chip
                                      label={latestComment.old_status}
                                      variant="outlined"
                                      color={STATUS_COLORS[latestComment.old_status] || "default"}
                                      sx={{ fontSize: "0.8125rem", fontWeight: 600, height: 28 }}
                                    />
                                    <ArrowForwardIcon sx={{ fontSize: 17, color: secondaryText }} />
                                  </>
                                )}
                                <Chip
                                  label={latestComment.new_status}
                                  color={STATUS_COLORS[latestComment.new_status] || "default"}
                                  sx={{ fontSize: "0.8125rem", fontWeight: 600, height: 28 }}
                                />
                              </Box>
                            )}
                            <Typography
                              sx={{
                                fontSize: "0.975rem",
                                fontWeight: 500,
                                lineHeight: 1.6,
                                color: primaryText,
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                              }}
                            >
                              {latestComment.comment}
                            </Typography>
                            <Typography
                              sx={{
                                display: "block",
                                mt: 1.25,
                                fontSize: "0.84rem",
                                color: secondaryText,
                                fontWeight: 500,
                              }}
                            >
                              By <strong>{latestComment.changed_by}</strong> ·{" "}
                              {formatIstDateTime(latestComment.changed_at)}
                            </Typography>
                          </Box>
                        </Grid>
                      )}
                    </Grid>
                  </ProfileSection>

                  {/* 2. Contact Information */}
                  <ProfileSection
                    icon={<ContactPhoneIcon />}
                    title="Contact Information"
                  >
                    <Grid container spacing={3}>
                      <ProfileField
                        label="Primary Phone"
                        value={
                          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                            <PhoneIcon sx={{ fontSize: 18, color: "primary.main" }} />
                            <Typography
                              sx={{
                                fontWeight: 600,
                                fontSize: "0.96875rem",
                                color: primaryText,
                              }}
                            >
                              {selectedLead.phone}
                            </Typography>
                          </Box>
                        }
                      />
                      <ProfileField label="Alternate Phone" value={selectedLead.alternate_phone} />
                      <ProfileField
                        label="Email Address"
                        sm={12}
                        value={
                          selectedLead.email ? (
                            <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                              <EmailIcon sx={{ fontSize: 18, color: "primary.main", flexShrink: 0 }} />
                              <Typography
                                component="a"
                                href={`mailto:${selectedLead.email}`}
                                sx={{
                                  fontSize: "0.96875rem",
                                  fontWeight: 600,
                                  color: "primary.main",
                                  textDecoration: "none",
                                  wordBreak: "break-all",
                                  "&:hover": { textDecoration: "underline" },
                                }}
                              >
                                {selectedLead.email}
                              </Typography>
                            </Box>
                          ) : null
                        }
                      />
                      <ProfileField
                        label="City"
                        value={
                          cityValue ? (
                            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                              <LocationOnIcon sx={{ fontSize: 18, color: secondaryText }} />
                              <Typography
                                sx={{
                                  fontSize: "0.96875rem",
                                  fontWeight: 600,
                                  color: primaryText,
                                }}
                              >
                                {cityValue}
                              </Typography>
                            </Box>
                          ) : null
                        }
                      />
                      <ProfileField label="State" value={selectedLead.state} strong />
                    </Grid>
                  </ProfileSection>

                  {/* 3. Professional Information */}
                  <ProfileSection
                    icon={<WorkOutlineIcon />}
                    title="Professional Information"
                  >
                    <Grid container spacing={3}>
                      <ProfileField
                        label="Current Company"
                        value={selectedLead.current_company}
                        strong
                      />
                      <ProfileField
                        label="Current Designation"
                        value={selectedLead.current_designation}
                        strong
                      />
                      <ProfileField
                        label="Key Skills"
                        sm={12}
                        value={
                          skillList.length > 1 ? (
                            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 0.25 }}>
                              {skillList.map((skill) => (
                                <Chip
                                  key={skill}
                                  label={skill}
                                  variant="outlined"
                                  sx={{
                                    fontSize: "0.84rem",
                                    fontWeight: 500,
                                    height: 30,
                                    borderColor: isDark ? "rgba(255,255,255,0.2)" : "#CBD5E1",
                                    bgcolor: isDark ? "rgba(255,255,255,0.04)" : "#F8FAFC",
                                    color: primaryText,
                                  }}
                                />
                              ))}
                            </Box>
                          ) : (
                            selectedLead.key_skills
                          )
                        }
                      />
                      <Grid item xs={12}>
                        <Typography
                          sx={{
                            fontSize: "0.84375rem",
                            fontWeight: 500,
                            color: secondaryText,
                            mb: 1,
                          }}
                        >
                          Resume Document
                        </Typography>
                        {selectedLead.resume_url ? (
                          <Box
                            sx={{
                              p: 2,
                              borderRadius: 2,
                              border: "1px solid",
                              borderColor: isDark ? "rgba(59, 130, 246, 0.35)" : "#93C5FD",
                              bgcolor: isDark ? "rgba(59, 130, 246, 0.1)" : "#EFF6FF",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              flexWrap: "wrap",
                              gap: 1.5,
                            }}
                          >
                            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
                              <DescriptionIcon sx={{ color: "primary.main", fontSize: 28, flexShrink: 0 }} />
                              <Box sx={{ minWidth: 0 }}>
                                <Typography sx={{ fontWeight: 600, fontSize: "0.96rem", color: primaryText }}>
                                  Candidate Resume (Google Drive)
                                </Typography>
                                <Typography sx={{ fontSize: "0.84rem", color: secondaryText }}>
                                  Opens securely in a new browser tab
                                </Typography>
                              </Box>
                            </Box>
                            <Button
                              variant="contained"
                              size="medium"
                              endIcon={<OpenInNewIcon sx={{ fontSize: 17 }} />}
                              component="a"
                              href={selectedLead.resume_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              sx={{
                                textTransform: "none",
                                fontWeight: 600,
                                fontSize: "0.875rem",
                                borderRadius: 1.5,
                                px: 2,
                                boxShadow: "none",
                                "&:hover": { boxShadow: "none" },
                              }}
                            >
                              Open Resume
                            </Button>
                          </Box>
                        ) : (
                          <Typography sx={{ color: isDark ? "#94A3B8" : "#64748B", fontSize: "0.96875rem" }}>
                            No resume link attached
                          </Typography>
                        )}
                      </Grid>
                    </Grid>
                  </ProfileSection>

                  {/* 4. Qualification and Experience */}
                  <ProfileSection
                    icon={<SchoolIcon />}
                    title="Qualification and Experience"
                  >
                    <Grid container spacing={3}>
                      <ProfileField
                        label="Highest Qualification"
                        value={selectedLead.highest_qualification}
                        strong
                      />
                      <ProfileField
                        label="Total Experience"
                        value={
                          selectedLead.total_experience_years !== undefined &&
                          selectedLead.total_experience_years !== null
                            ? `${selectedLead.total_experience_years} ${
                                selectedLead.total_experience_years === 1 ? "year" : "years"
                              }`
                            : null
                        }
                        strong
                      />
                    </Grid>
                  </ProfileSection>

                  {/* 5. Compensation and Notice Period */}
                  <ProfileSection
                    icon={<PaymentsIcon />}
                    title="Compensation and Notice Period"
                  >
                    <Grid container spacing={3}>
                      <ProfileField
                        label="Current CTC"
                        sm={4}
                        value={
                          selectedLead.current_ctc !== undefined && selectedLead.current_ctc !== null
                            ? `₹ ${selectedLead.current_ctc.toLocaleString("en-IN")}`
                            : null
                        }
                        strong
                      />
                      <ProfileField
                        label="Expected CTC"
                        sm={4}
                        value={
                          selectedLead.expected_ctc !== undefined && selectedLead.expected_ctc !== null
                            ? `₹ ${selectedLead.expected_ctc.toLocaleString("en-IN")}`
                            : null
                        }
                        strong
                      />
                      <ProfileField
                        label="Notice Period"
                        sm={4}
                        value={
                          selectedLead.notice_period_days !== undefined &&
                          selectedLead.notice_period_days !== null
                            ? `${selectedLead.notice_period_days} days`
                            : null
                        }
                        strong
                      />
                    </Grid>
                  </ProfileSection>

                  {/* 6. Screening / Questionnaire Responses */}
                  <ProfileSection
                    icon={<FactCheckIcon />}
                    title="Screening / Questionnaire Responses"
                  >
                    {hasQuestionnaire && qr ? (
                      <Grid container spacing={3}>
                        {qr.willing_to_relocate !== undefined && (
                          <ProfileField
                            label="Willing to Travel / Relocate"
                            value={
                              <Chip
                                label={
                                  typeof qr.willing_to_relocate === "boolean"
                                    ? qr.willing_to_relocate
                                      ? "Yes"
                                      : "No"
                                    : String(qr.willing_to_relocate)
                                }
                                color={
                                  String(qr.willing_to_relocate).toLowerCase().includes("no")
                                    ? "default"
                                    : "primary"
                                }
                                variant={
                                  String(qr.willing_to_relocate).toLowerCase().includes("no")
                                    ? "outlined"
                                    : "filled"
                                }
                                sx={{ fontWeight: 600, fontSize: "0.84rem", height: 30 }}
                              />
                            }
                          />
                        )}

                        {(qr.has_driving_license || qr.has_valid_license !== undefined) && (
                          <ProfileField
                            label="Driving License"
                            value={
                              <Chip
                                label={
                                  qr.has_driving_license ||
                                  (qr.has_valid_license ? "Yes" : "No")
                                }
                                color="primary"
                                variant="outlined"
                                sx={{ fontWeight: 600, fontSize: "0.84rem", height: 30 }}
                              />
                            }
                          />
                        )}

                        {(qr.own_two_wheeler || qr.own_vehicle !== undefined) && (
                          <ProfileField
                            label="Owns Two-Wheeler / Vehicle"
                            value={
                              <Chip
                                label={qr.own_two_wheeler || (qr.own_vehicle ? "Yes" : "No")}
                                color={
                                  String(qr.own_two_wheeler || qr.own_vehicle).toLowerCase() === "no"
                                    ? "default"
                                    : "success"
                                }
                                variant={
                                  String(qr.own_two_wheeler || qr.own_vehicle).toLowerCase() === "no"
                                    ? "outlined"
                                    : "filled"
                                }
                                sx={{ fontWeight: 600, fontSize: "0.84rem", height: 30 }}
                              />
                            }
                          />
                        )}

                        {(qr.relevant_industry_experience ||
                          qr.has_chemical_industry_experience !== undefined) && (
                          <ProfileField
                            label="Chemical / Agro-Chemical Background"
                            value={
                              qr.relevant_industry_experience ||
                              (qr.has_chemical_industry_experience ? "Yes" : "No")
                            }
                            strong
                          />
                        )}

                        {(qr.primary_territory_knowledge || qr.territory_knowledge) && (
                          <ProfileField
                            label="Primary Territory / Market Route Knowledge"
                            sm={12}
                            value={qr.primary_territory_knowledge || qr.territory_knowledge}
                          />
                        )}

                        {(qr.languages_known || qr.languages_spoken) && (
                          <ProfileField
                            label="Languages Known"
                            sm={12}
                            value={
                              Array.isArray(qr.languages_known) ? (
                                <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mt: 0.25 }}>
                                  {qr.languages_known.map((lang: string) => (
                                    <Chip
                                      key={lang}
                                      label={lang}
                                      variant="outlined"
                                      sx={{
                                        fontSize: "0.84rem",
                                        fontWeight: 500,
                                        height: 30,
                                        color: primaryText,
                                      }}
                                    />
                                  ))}
                                </Box>
                              ) : (
                                String(qr.languages_known || qr.languages_spoken)
                              )
                            }
                          />
                        )}

                        {qr.interviewer_notes && (
                          <ProfileField
                            label="Initial Screening Assessment Notes"
                            sm={12}
                            value={
                              <Paper
                                variant="outlined"
                                sx={{
                                  p: 2,
                                  mt: 0.25,
                                  borderRadius: 2,
                                  bgcolor: isDark ? "rgba(255,255,255,0.03)" : "#F8FAFC",
                                }}
                              >
                                <Typography
                                  sx={{
                                    fontSize: "0.95rem",
                                    lineHeight: 1.6,
                                    color: primaryText,
                                    whiteSpace: "pre-wrap",
                                  }}
                                >
                                  {qr.interviewer_notes}
                                </Typography>
                              </Paper>
                            }
                          />
                        )}
                      </Grid>
                    ) : (
                      <Typography sx={{ color: secondaryText, fontSize: "0.95rem" }}>
                        No screening questionnaire responses recorded.
                      </Typography>
                    )}
                  </ProfileSection>

                  {/* 7. Assignment and Follow-up Information */}
                  <ProfileSection
                    icon={<EventNoteIcon />}
                    title="Assignment and Follow-up Information"
                  >
                    <Grid container spacing={3}>
                      <ProfileField
                        label="Assigned To"
                        value={selectedLead.assigned_to || "Unassigned"}
                        strong
                      />
                      <ProfileField
                        label="Scheduled Follow-up Date"
                        value={
                          followUpDate ? (
                            <Chip
                              icon={<CalendarIcon sx={{ fontSize: "15px !important" }} />}
                              label={
                                isFollowUpOverdue
                                  ? `${followUpDate} (Overdue)`
                                  : isFollowUpToday
                                  ? `${followUpDate} (Today)`
                                  : followUpDate
                              }
                              color={
                                isFollowUpOverdue
                                  ? "error"
                                  : isFollowUpToday
                                  ? "warning"
                                  : "default"
                              }
                              variant={isFollowUpOverdue || isFollowUpToday ? "filled" : "outlined"}
                              sx={{ fontSize: "0.84rem", fontWeight: 600, height: 30 }}
                            />
                          ) : (
                            <Typography sx={{ color: secondaryText, fontSize: "0.96875rem" }}>
                              None scheduled
                            </Typography>
                          )
                        }
                      />
                      <ProfileField
                        label="Created By"
                        value={selectedLead.created_by || "System"}
                        strong
                      />
                      <ProfileField
                        label="Created At"
                        value={formatIstDateTime(selectedLead.created_at)}
                      />
                      <ProfileField
                        label="Last Updated"
                        value={formatIstDateTime(selectedLead.updated_at)}
                      />
                      {selectedLead.status_notes && (
                        <ProfileField
                          label="Status Notes"
                          sm={12}
                          value={
                            <Paper
                              variant="outlined"
                              sx={{
                                p: 2,
                                mt: 0.25,
                                borderRadius: 2,
                                bgcolor: isDark ? "rgba(255,255,255,0.03)" : "#F8FAFC",
                              }}
                            >
                              <Typography
                                sx={{
                                  fontSize: "0.95rem",
                                  lineHeight: 1.6,
                                  color: primaryText,
                                  whiteSpace: "pre-wrap",
                                }}
                              >
                                {selectedLead.status_notes}
                              </Typography>
                            </Paper>
                          }
                        />
                      )}
                    </Grid>
                  </ProfileSection>
                </TabPanel>

                {/* Tab 1: Activity Timeline */}
                <TabPanel value={drawerTab} index={1}>
                  {activitiesLoading ? (
                    <Box sx={{ py: 6, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5 }}>
                      <CircularProgress size={32} />
                      <Typography sx={{ fontSize: "0.95rem", color: secondaryText }}>
                        Loading activities...
                      </Typography>
                    </Box>
                  ) : activities.length === 0 ? (
                    <Paper
                      variant="outlined"
                      sx={{
                        py: 6,
                        px: 3,
                        textAlign: "center",
                        borderRadius: 2.5,
                        borderStyle: "dashed",
                        bgcolor: "background.paper",
                      }}
                    >
                      <HistoryIcon sx={{ fontSize: 42, color: secondaryText, mb: 1 }} />
                      <Typography sx={{ fontSize: "1.05rem", fontWeight: 600, color: primaryText }}>
                        No activity records yet
                      </Typography>
                      <Typography sx={{ fontSize: "0.92rem", color: secondaryText, mt: 0.5 }}>
                        Logged calls, reviews, and lifecycle events will appear here.
                      </Typography>
                    </Paper>
                  ) : (
                    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      {activities.map((act) => (
                        <Paper
                          key={act.activity_id}
                          variant="outlined"
                          sx={{
                            p: { xs: 2.25, sm: 2.75 },
                            borderRadius: 2.5,
                            bgcolor: "background.paper",
                            borderColor: isDark ? "rgba(255,255,255,0.12)" : "#CBD5E1",
                            borderLeftWidth: 4,
                            borderLeftColor:
                              act.activity_type === "Creation"
                                ? "success.main"
                                : act.activity_type === "Status Change"
                                ? "primary.main"
                                : "info.main",
                          }}
                        >
                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 1,
                              mb: 1.5,
                            }}
                          >
                            <Chip
                              label={act.activity_type}
                              variant="outlined"
                              sx={{ fontWeight: 600, fontSize: "0.8125rem", height: 28 }}
                            />
                            {act.status_to && (
                              <Chip
                                label={act.status_to}
                                color={STATUS_COLORS[act.status_to as RecruitmentStatus] || "default"}
                                sx={{ fontWeight: 600, fontSize: "0.8125rem", height: 28 }}
                              />
                            )}
                            <Box
                              sx={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 0.6,
                                ml: "auto",
                                color: secondaryText,
                              }}
                            >
                              <AccessTimeIcon sx={{ fontSize: 16 }} />
                              <Typography sx={{ fontSize: "0.84rem", fontWeight: 500 }}>
                                {formatIstDateTime(act.logged_at)}
                              </Typography>
                            </Box>
                          </Box>

                          <Typography
                            sx={{
                              fontWeight: 600,
                              fontSize: "0.975rem",
                              color: primaryText,
                              lineHeight: 1.55,
                            }}
                          >
                            {act.summary}
                          </Typography>

                          {act.details && (
                            <Typography
                              sx={{
                                mt: 0.75,
                                fontSize: "0.9375rem",
                                color: secondaryText,
                                lineHeight: 1.6,
                                whiteSpace: "pre-wrap",
                              }}
                            >
                              {act.details}
                            </Typography>
                          )}

                          {act.outcome && (
                            <Typography
                              sx={{ mt: 1, fontSize: "0.875rem", color: secondaryText }}
                            >
                              <strong>Outcome:</strong> {act.outcome}
                            </Typography>
                          )}

                          <Divider sx={{ my: 1.5 }} />
                          <Typography sx={{ fontSize: "0.84rem", color: secondaryText, fontWeight: 500 }}>
                            Logged by <strong>{act.logged_by}</strong>
                          </Typography>
                        </Paper>
                      ))}
                    </Box>
                  )}
                </TabPanel>
              </Box>
            </>
          );
        })()}
      </Drawer>

      {/* ── Multi-Step Candidate Form Dialog (Phase 4.2) ────────────────────────── */}
      <CandidateFormDialog
        open={candidateFormOpen}
        onClose={handleCloseCandidateForm}
        onSuccess={handleCandidateFormSuccess}
        categories={categories}
        categoriesLoading={categoriesLoading}
        categoriesError={categoriesError}
        qualifications={qualifications}
        qualificationsLoading={qualificationsLoading}
        qualificationsError={qualificationsError}
        initialData={editingCandidate}
      />

      {/* ── Recruitment Settings Dialog (Categories + Highest Qualification) ── */}
      {canOpenSettings && (
        <RecruitmentSettingsDialog
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onCategoriesChanged={handleCategoriesChanged}
          onQualificationsChanged={handleQualificationsChanged}
          onNotify={handleCategoryNotify}
        />
      )}

      {/* ── In-App Recruitment Help / Quick User Guide Dialog ───────────────── */}
      <RecruitmentHelpDialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
      />

      {/* ── Permanent Candidate Delete Confirmation Dialog ───────────────────── */}
      <Dialog
        open={Boolean(deleteTarget)}
        onClose={handleCloseDeleteDialog}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, fontWeight: 700 }}>
          <WarningIcon color="error" />
          Permanently Delete Candidate
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1.5 }}>
            Are you sure you want to delete{" "}
            <strong>{deleteTarget?.candidate_name}</strong>{" "}
            (<strong>{deleteTarget?.lead_code}</strong>)?
          </Typography>
          <Alert severity="error" sx={{ mb: deleteError ? 1.5 : 0, borderRadius: 2 }}>
            This action is <strong>permanent and cannot be undone</strong>. The candidate
            record and its associated activity history will be permanently removed.
          </Alert>
          {deleteError && (
            <Alert severity="warning" sx={{ borderRadius: 2 }}>
              {deleteError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button
            onClick={handleCloseDeleteDialog}
            color="inherit"
            disabled={deletingCandidate}
            sx={{ textTransform: "none" }}
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirmDeleteCandidate}
            variant="contained"
            color="error"
            disabled={deletingCandidate}
            startIcon={
              deletingCandidate ? (
                <CircularProgress size={14} color="inherit" />
              ) : (
                <DeleteIcon fontSize="small" />
              )
            }
            sx={{ textTransform: "none", fontWeight: 600 }}
          >
            {deletingCandidate ? "Deleting..." : "Delete Permanently"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Status Change Confirmation Dialog (Mandatory Comment) ───────────── */}
      <StatusChangeDialog
        open={Boolean(statusChangeTarget)}
        lead={statusChangeTarget?.lead ?? null}
        newStatus={statusChangeTarget?.newStatus ?? null}
        onClose={() => setStatusChangeTarget(null)}
        onSuccess={handleStatusChangeSuccess}
      />

      {/* ── Status History & Comments Side Drawer ───────────────────────────── */}
      <StatusHistoryDrawer
        open={historyDrawerOpen}
        lead={historyLead}
        onClose={handleCloseHistoryDrawer}
        onNotify={handleCategoryNotify}
        onCommentAdded={() => {
          fetchLeads();
        }}
        refreshSignal={historyRefreshSignal}
      />

      {/* ── Row Three-Dot Actions Menu (Portaled outside DataGrid) ──────────── */}
      <Menu
        id="recruitment-row-actions-menu"
        anchorEl={actionMenuAnchorEl}
        open={Boolean(actionMenuAnchorEl) && Boolean(actionMenuLead)}
        onClose={handleCloseActionMenu}
        onClick={(e) => e.stopPropagation()}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        PaperProps={{
          elevation: 4,
          sx: {
            minWidth: 210,
            borderRadius: 2,
            border: "1px solid",
            borderColor: "divider",
            py: 0.5,
          },
        }}
      >
        <MenuItem
          onClick={() => {
            const target = actionMenuLead;
            handleCloseActionMenu();
            if (target) handleOpenDetails(target);
          }}
          sx={{ p: 0 }}
        >
          <Tooltip
            title="Open the candidate's full profile and activity timeline"
            placement="right"
            enterDelay={300}
          >
            <Box sx={{ display: "flex", alignItems: "center", width: "100%", py: 1.1, px: 2 }}>
              <ListItemIcon sx={{ minWidth: 34, color: "primary.main" }}>
                <VisibilityIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="View Candidate"
                primaryTypographyProps={{ fontSize: "0.9rem", fontWeight: 500 }}
              />
            </Box>
          </Tooltip>
        </MenuItem>

        <MenuItem
          onClick={() => {
            const target = actionMenuLead;
            handleCloseActionMenu();
            if (target) handleOpenHistoryDrawer(target);
          }}
          sx={{ p: 0 }}
        >
          <Tooltip
            title="View status changes, comments, and add general comments"
            placement="right"
            enterDelay={300}
          >
            <Box sx={{ display: "flex", alignItems: "center", width: "100%", py: 1.1, px: 2 }}>
              <ListItemIcon sx={{ minWidth: 34, color: "info.main" }}>
                <HistoryIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="Comment History"
                primaryTypographyProps={{ fontSize: "0.9rem", fontWeight: 500 }}
              />
            </Box>
          </Tooltip>
        </MenuItem>

        {canManageRecruitment && (
          <Divider sx={{ my: 0.5 }} />
        )}

        {canManageRecruitment && (
          <MenuItem
            onClick={() => {
              const target = actionMenuLead;
              handleCloseActionMenu();
              if (target) handleOpenDeleteDialog(target);
            }}
            sx={{
              p: 0,
              color: "error.main",
              "&:hover": {
                bgcolor:
                  theme.palette.mode === "dark"
                    ? "rgba(248, 113, 113, 0.12)"
                    : "rgba(239, 68, 68, 0.08)",
              },
            }}
          >
            <Tooltip
              title="Permanently delete this candidate and associated history"
              placement="right"
              enterDelay={300}
            >
              <Box sx={{ display: "flex", alignItems: "center", width: "100%", py: 1.1, px: 2 }}>
                <ListItemIcon sx={{ minWidth: 34, color: "error.main" }}>
                  <DeleteIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary="Delete Candidate"
                  primaryTypographyProps={{ fontSize: "0.9rem", fontWeight: 500 }}
                />
              </Box>
            </Tooltip>
          </MenuItem>
        )}
      </Menu>

      {/* ── Notification Feedback Snackbar ───────────────────────────────────── */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar((p) => ({ ...p, open: false }))}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      >
        <Alert
          onClose={() => setSnackbar((p) => ({ ...p, open: false }))}
          severity={snackbar.severity}
          sx={{ width: "100%", borderRadius: 2 }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
