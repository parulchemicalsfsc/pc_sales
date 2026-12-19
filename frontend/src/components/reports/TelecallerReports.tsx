import { useState, useEffect, useCallback, useMemo } from "react";
import {
  Box,
  Card,
  CardContent,
  Typography,
  Grid,
  Button,
  TextField,
  MenuItem,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableFooter,
  Chip,
  useTheme,
  Divider,
  Skeleton,
  ToggleButton,
  ToggleButtonGroup,
  Autocomplete,
  Tooltip,
  LinearProgress,
  Avatar,
  Stack,
  CircularProgress,
  Snackbar,
} from "@mui/material";
import {
  Refresh as RefreshIcon,
  CalendarMonth as CalendarIcon,
  Group as PeopleIcon,
  Phone as PhoneIcon,
  AssignmentTurnedIn as OrderIcon,
  AccessTime as TimeIcon,
  CheckCircle as CheckCircleIcon,
  Leaderboard as LeaderboardIcon,
  ShoppingCart as ShoppingCartIcon,
  SearchOff as SearchOffIcon,
  PictureAsPdf as PdfIcon,
  TableChart as ExcelIcon,
  Download as DownloadIcon,
  Timeline as TimelineIcon,
  LocationOn as LocationIcon,
  Storefront as StoreIcon,
  ThumbUp as ThumbUpIcon,
  Cancel as CancelIcon,
  Assignment as AssignmentIcon,
} from "@mui/icons-material";
import { DimensionTable } from "./DimensionTable";
import { KpiCard } from "./KpiCard";
import {
  BarChart,
  Bar,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";
import { useAuth } from "../../contexts/AuthContext";
import { reportsAPI, apiClient } from "../../services/api";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const getToday = () => {
  const today = new Date().toISOString().split("T")[0];
  return { start: today, end: today };
};

const getYesterday = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const yest = d.toISOString().split("T")[0];
  return { start: yest, end: yest };
};

const getThisMonth = () => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split("T")[0];
  const end = now.toISOString().split("T")[0];
  return { start, end };
};

const getLastMonth = () => {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const last = new Date(now.getFullYear(), now.getMonth(), 0);
  return {
    start: first.toISOString().split("T")[0],
    end: last.toISOString().split("T")[0],
  };
};

const formatDuration = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

const extractNameFromEmail = (email: string) => {
  if (!email) return "Unknown";
  const part = email.split("@")[0];
  return part.split(/[\.\-_]/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
};

const getRankDisplay = (rank: number) => {
  if (rank === 1) return "🥇 1";
  if (rank === 2) return "🥈 2";
  if (rank === 3) return "🥉 3";
  return rank.toString();
};

const getProgressColor = (pct: number) => {
  if (pct >= 80) return "success";
  if (pct >= 50) return "warning";
  return "error";
};

// ─── Components ──────────────────────────────────────────────────────────────


function EmptyState({ message }: { message: string }) {
  return (
    <Box sx={{ p: 6, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", opacity: 0.7 }}>
      <SearchOffIcon sx={{ fontSize: 64, color: "text.disabled", mb: 2 }} />
      <Typography variant="body1" color="text.secondary" sx={{ fontWeight: 500 }}>
        {message}
      </Typography>
    </Box>
  );
}

// ─── Role Configuration ───────────────────────────────────────────────────────

interface RoleConfig {
  title: string;
  subtitle: string;
  userFilterLabel: string;
  userFilterPlaceholder: string;
  presentKpiLabel: string;
  userTableColumnHeader: string;
  showCallKpis: boolean;
  showCallTableColumns: boolean;
  showSecondaryCards: boolean;
  showGeography: boolean;
  showAnalytics: boolean;
  showCallOutcomesChart: boolean;
  showLongestCallsChart: boolean;
}

const ROLE_CONFIGS: Record<string, RoleConfig> = {
  all: {
    title: "Performance Reports",
    subtitle: "Analyze overall performance across all roles",
    userFilterLabel: "Filter by User",
    userFilterPlaceholder: "All Users",
    presentKpiLabel: "Users Present",
    userTableColumnHeader: "User",
    showCallKpis: true,
    showCallTableColumns: true,
    showSecondaryCards: true,
    showGeography: true,
    showAnalytics: true,
    showCallOutcomesChart: true,
    showLongestCallsChart: true,
  },
  telecaller: {
    title: "Telecaller Performance",
    subtitle: "Analyze call logs, attendance, and generated orders",
    userFilterLabel: "Filter by Telecaller",
    userFilterPlaceholder: "All Telecallers",
    presentKpiLabel: "Telecallers Present",
    userTableColumnHeader: "Telecaller",
    showCallKpis: true,
    showCallTableColumns: true,
    showSecondaryCards: true,
    showGeography: true,
    showAnalytics: true,
    showCallOutcomesChart: true,
    showLongestCallsChart: true,
  },
  sales_manager: {
    title: "Sales Manager Performance",
    subtitle: "Analyze sales manager activities, attendance, and generated orders",
    userFilterLabel: "Filter by Sales Manager",
    userFilterPlaceholder: "All Sales Managers",
    presentKpiLabel: "Sales Managers Present",
    userTableColumnHeader: "Sales Manager",
    showCallKpis: true,
    showCallTableColumns: true,
    showSecondaryCards: false,
    showGeography: false,
    showAnalytics: true,
    showCallOutcomesChart: true,
    showLongestCallsChart: true,
  },
};

// ─── Main Dashboard ──────────────────────────────────────────────────────────

interface TelecallerReportsProps {
  fixedEmail?: string;
}

export default function TelecallerReports({ fixedEmail }: TelecallerReportsProps = {}) {
  const { user, role } = useAuth();
  const theme = useTheme();
  const isTelecallerUser = (role || "").toLowerCase().replace(/\s+/g, "_").includes("telecaller");
  const hideScreenTime = Boolean(fixedEmail) && isTelecallerUser;

  const thisMonth = getThisMonth();
  const [filters, setFilters] = useState({
    role: "all",
    preset: "this_month",
    start_date: thisMonth.start,
    end_date: thisMonth.end,
    telecaller_email: fixedEmail || (null as string | null),
    order_status: "all",
    district: "all",
    village: "all",
    view_by: "daily" as "daily" | "weekly" | "monthly",
  });

  const [locationsHierarchy, setLocationsHierarchy] = useState<any>({});

  useEffect(() => {
    apiClient.get("/api/automation/locations").then(res => {
      setLocationsHierarchy(res.data || {});
    }).catch(err => {
      console.error("Failed to load locations hierarchy:", err);
    });
  }, []);

  const masterDistricts = useMemo(() => {
    const districts = new Set<string>();
    for (const state of Object.keys(locationsHierarchy)) {
      const distMap = locationsHierarchy[state] || {};
      for (const d of Object.keys(distMap)) {
        districts.add(d);
      }
    }
    return Array.from(districts).sort();
  }, [locationsHierarchy]);

  const masterVillages = useMemo(() => {
    const villages = new Set<string>();
    for (const state of Object.keys(locationsHierarchy)) {
      const distMap = locationsHierarchy[state] || {};
      for (const [d, talukaMap] of Object.entries(distMap)) {
        if (filters.district !== "all" && d !== filters.district) continue;
        const tMap = (talukaMap as any) || {};
        for (const taluka of Object.keys(tMap)) {
          const vills = tMap[taluka] || [];
          vills.forEach((v: string) => villages.add(v));
        }
      }
    }
    return Array.from(villages).sort();
  }, [locationsHierarchy, filters.district]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);
  const [chartsData, setChartsData] = useState<any>(null);

  // Derive unique telecallers from performance data if possible, or leave empty
  const telecallerOptions = data?.performance?.map((p: any) => p.email) || [];

  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    if (fixedEmail && filters.telecaller_email !== fixedEmail) {
      setFilters((f) => ({ ...f, telecaller_email: fixedEmail }));
    }
  }, [fixedEmail]);

  const handleDownload = async (reportType: string, format: "pdf" | "excel") => {
    const downloadId = `${reportType}-${format}`;
    setDownloading(downloadId);
    setDownloadError(null);
    try {
      const targetEmail = fixedEmail || filters.telecaller_email || undefined;
      const blob = await reportsAPI.downloadTelecallerReport({
        report: reportType,
        format,
        start_date: filters.start_date,
        end_date: filters.end_date,
        telecaller_email: targetEmail,
        order_status: filters.order_status === "all" ? undefined : filters.order_status,
        role: fixedEmail ? undefined : (filters.role === "all" ? undefined : filters.role),
        district: filters.district === "all" ? undefined : filters.district,
        village: filters.village === "all" ? undefined : filters.village,
      });

      // Handle the blob download
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", `${fixedEmail ? "My" : "Telecaller"}_${reportType}_${filters.start_date}.${format === "excel" ? "xlsx" : "pdf"}`);
      document.body.appendChild(link);
      link.click();
      link.parentNode?.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      console.error("Download failed", err);
      if (err.response?.status === 404 || err.response?.status === 400) {
        setDownloadError("No data available to download.");
      } else {
        setDownloadError("Failed to generate report. Please try again.");
      }
    } finally {
      setDownloading(null);
    }
  };

  const loadAll = useCallback(async () => {
    if (!user?.email) return;
    if (!filters.start_date || !filters.end_date) return;
    setLoading(true);
    setError(null);
    try {
      const targetEmail = fixedEmail || filters.telecaller_email || undefined;
      const [response, chartsRes] = await Promise.all([
        reportsAPI.getTelecallerDashboard({
          start_date: filters.start_date,
          end_date: filters.end_date,
          telecaller_email: targetEmail,
          order_status: filters.order_status === "all" ? undefined : filters.order_status,
          role: fixedEmail ? undefined : (filters.role === "all" ? undefined : filters.role),
        }),
        reportsAPI.getTelecallerCharts({
          start_date: filters.start_date,
          end_date: filters.end_date,
          telecaller_email: targetEmail,
          view_by: filters.view_by,
          role: fixedEmail ? undefined : (filters.role === "all" ? undefined : filters.role),
        })
      ]);
      console.log("DEBUG: Frontend chartsRes:", chartsRes);
      setData(response);
      setChartsData(chartsRes);
    } catch (e: any) {
      setError(e?.message || "Failed to load telecaller dashboard");
    } finally {
      setLoading(false);
    }
  }, [user?.email, filters, fixedEmail]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const applyPreset = (preset: string) => {
    if (preset === "today") {
      const r = getToday();
      setFilters((f) => ({ ...f, preset, start_date: r.start, end_date: r.end }));
    } else if (preset === "yesterday") {
      const r = getYesterday();
      setFilters((f) => ({ ...f, preset, start_date: r.start, end_date: r.end }));
    } else if (preset === "this_month") {
      const r = getThisMonth();
      setFilters((f) => ({ ...f, preset, start_date: r.start, end_date: r.end }));
    } else if (preset === "last_month") {
      const r = getLastMonth();
      setFilters((f) => ({ ...f, preset, start_date: r.start, end_date: r.end }));
    } else {
      setFilters((f) => ({ ...f, preset }));
    }
  };

  const summary = data?.summary || {};
  const performance = data?.performance || [];
  const callOutcomes = data?.call_outcomes || [];
  const attendance = data?.attendance || [];
  const dailyAttendance = data?.daily_attendance || [];
  const orders = data?.orders || [];

  const tableHeaderStyle = {
    bgcolor: "rgba(0,0,0,0.02)",
    fontWeight: 700,
    color: "text.primary",
    borderBottom: "2px solid",
    borderColor: "divider",
    py: 2,
    position: "sticky",
    top: 0,
    zIndex: 1,
  };

  const config = ROLE_CONFIGS[filters.role] || ROLE_CONFIGS.all;

  return (
    <Box sx={{ animation: "fadeIn 0.5s ease-in-out", "@keyframes fadeIn": { "0%": { opacity: 0 }, "100%": { opacity: 1 } } }}>

      {/* ── Header ── */}
      <Box sx={{ mb: 4 }}>
        <Typography variant="h4" sx={{ fontWeight: 800, mb: 1, color: "text.primary" }}>
          {fixedEmail ? "My Reports" : config.title}
        </Typography>
        <Typography variant="body1" color="text.secondary">
          {fixedEmail
            ? "Your personal performance, attendance, call logs, and orders — download as PDF or Excel"
            : config.subtitle}
        </Typography>
        {fixedEmail && (
          <Chip label={fixedEmail} size="small" sx={{ mt: 1, fontWeight: 600 }} color="primary" variant="outlined" />
        )}
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 3, borderRadius: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/* ── Filters ── */}
      <Card sx={{ mb: 4, borderRadius: 2, boxShadow: "0 2px 8px rgba(0,0,0,0.05)" }}>
        <CardContent sx={{ pb: "16px !important" }}>
          {/* ── Role Filter ── */}
          {!fixedEmail && (
            <>
              <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 2 }}>
                <TextField
                  select
                  size="small"
                  label="Role"
                  value={filters.role}
                  onChange={(e) =>
                    setFilters((f) => ({
                      ...f,
                      role: e.target.value,
                      telecaller_email: null, // Reset user filter on role change
                    }))
                  }
                  sx={{ minWidth: 200 }}
                >
                  <MenuItem value="all">All Roles</MenuItem>
                  <MenuItem value="telecaller">Telecaller</MenuItem>
                  <MenuItem value="sales_manager">Sales Manager</MenuItem>
                </TextField>
              </Box>

              <Divider sx={{ mb: 2 }} />
            </>
          )}

          <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", mb: 2 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <CalendarIcon fontSize="small" color="primary" />
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>Time Period</Typography>
            </Box>
            <ToggleButtonGroup
              value={filters.preset}
              exclusive
              size="small"
              onChange={(_, v) => { if (v) applyPreset(v); }}
            >
              <ToggleButton value="today" sx={{ px: 2, fontWeight: 600 }}>Today</ToggleButton>
              <ToggleButton value="yesterday" sx={{ px: 2, fontWeight: 600 }}>Yesterday</ToggleButton>
              <ToggleButton value="this_month" sx={{ px: 2, fontWeight: 600 }}>This Month</ToggleButton>
              <ToggleButton value="last_month" sx={{ px: 2, fontWeight: 600 }}>Last Month</ToggleButton>
              <ToggleButton value="custom" sx={{ px: 2, fontWeight: 600 }}>Custom</ToggleButton>
            </ToggleButtonGroup>

            {filters.preset === "custom" && (
              <Box sx={{ display: "flex", gap: 2, ml: 1 }}>
                <TextField size="small" type="date" label="From" value={filters.start_date} onChange={(e) => setFilters((f) => ({ ...f, start_date: e.target.value }))} InputLabelProps={{ shrink: true }} sx={{ width: 160 }} />
                <TextField size="small" type="date" label="To" value={filters.end_date} onChange={(e) => setFilters((f) => ({ ...f, end_date: e.target.value }))} InputLabelProps={{ shrink: true }} sx={{ width: 160 }} />
              </Box>
            )}

            <Box sx={{ ml: "auto", display: "flex", gap: 1 }}>
              <Tooltip title="Refresh dashboard data">
                <span>
                  <Button size="small" variant="contained" color="primary" startIcon={<RefreshIcon />} onClick={loadAll} disabled={loading} sx={{ fontWeight: 600, px: 2 }}>
                    Refresh
                  </Button>
                </span>
              </Tooltip>
            </Box>
          </Box>

          <Divider sx={{ mb: 2.5 }} />

          <Box sx={{ display: "flex", alignItems: "center", gap: 3, flexWrap: "wrap" }}>
            {!fixedEmail && (
              <Autocomplete
                size="small"
                options={telecallerOptions}
                value={filters.telecaller_email}
                onChange={(_, v) => setFilters((f) => ({ ...f, telecaller_email: v }))}
                renderInput={(params) => <TextField {...params} label={config.userFilterLabel} placeholder={config.userFilterPlaceholder} />}
                sx={{ minWidth: 260 }}
              />
            )}
            <TextField
              select
              size="small"
              label="Order Status"
              value={filters.order_status}
              onChange={(e) => setFilters((f) => ({ ...f, order_status: e.target.value }))}
              sx={{ minWidth: 180 }}
            >
              <MenuItem value="all">All Orders</MenuItem>
              <MenuItem value="pending">Pending</MenuItem>
              <MenuItem value="approved">Approved</MenuItem>
              <MenuItem value="rejected">Rejected</MenuItem>
            </TextField>
            <TextField
              select
              size="small"
              label="District"
              value={filters.district}
              onChange={(e) => setFilters((f) => ({ ...f, district: e.target.value, village: "all" }))}
              sx={{ minWidth: 160 }}
            >
              <MenuItem value="all">All Districts</MenuItem>
              {masterDistricts.map(d => <MenuItem key={d} value={d}>{d}</MenuItem>)}
            </TextField>
            <TextField
              select
              size="small"
              label="Village"
              value={filters.village}
              onChange={(e) => setFilters((f) => ({ ...f, village: e.target.value }))}
              sx={{ minWidth: 160 }}
            >
              <MenuItem value="all">All Villages</MenuItem>
              {masterVillages.map(v => <MenuItem key={v} value={v}>{v}</MenuItem>)}
            </TextField>

            <Divider orientation="vertical" flexItem sx={{ mx: 1 }} />

            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Typography variant="subtitle2" sx={{ fontWeight: 700, color: "text.secondary" }}>View By:</Typography>
              <ToggleButtonGroup
                value={filters.view_by}
                exclusive
                size="small"
                onChange={(_, v) => { if (v) setFilters((f) => ({ ...f, view_by: v })); }}
              >
                <ToggleButton value="daily" sx={{ px: 2, fontWeight: 600 }}>Daily</ToggleButton>
                <ToggleButton value="weekly" sx={{ px: 2, fontWeight: 600 }}>Weekly</ToggleButton>
                <ToggleButton value="monthly" sx={{ px: 2, fontWeight: 600 }}>Monthly</ToggleButton>
              </ToggleButtonGroup>
            </Box>
          </Box>
        </CardContent>
      </Card>

      {/* ── KPI Cards ── */}
      <Grid container spacing={2} sx={{ mb: 4 }}>
        {/* Row 1: Primary Overview */}
        {config.showCallKpis && (
          <>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Total Calls"
                value={summary.total_calls || "0"}
                icon={<PhoneIcon fontSize="medium" />}
                color={theme.palette.primary.main}
                loading={loading}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Connected Calls"
                value={summary.connected_calls || "0"}
                percentage={summary.connected_pct !== undefined ? `${summary.connected_pct}%` : undefined}
                icon={<CheckCircleIcon fontSize="medium" />}
                color={theme.palette.success.main}
                loading={loading}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Orders Generated"
                value={summary.total_orders || "0"}
                percentage={summary.conversion_rate !== undefined ? `${summary.conversion_rate}% Conv.` : undefined}
                icon={<OrderIcon fontSize="medium" />}
                color={theme.palette.warning.main}
                loading={loading}
              />
            </Grid>
          </>
        )}
        <Grid item xs={12} sm={6} md={3} lg={config.showCallKpis ? 3 : 12}>
          <KpiCard
            label={config.presentKpiLabel}
            value={summary.present_telecallers || "0"}
            subLabel={`Out of ${summary.total_telecallers || "0"} total`}
            icon={<PeopleIcon fontSize="medium" />}
            color={theme.palette.info.main}
            loading={loading}
          />
        </Grid>

        {/* Row 2: Timing & Working Hours */}
        <Grid item xs={12} sm={6} md={hideScreenTime ? (config.showCallKpis ? 6 : 12) : 4} lg={hideScreenTime ? (config.showCallKpis ? 6 : 12) : 4}>
          <KpiCard
            label="Total Working Hours"
            value={summary.total_call_duration || summary.total_talk_time || "0s"}
            subLabel="Total call duration only"
            icon={<TimeIcon fontSize="medium" />}
            color="#0284c7"
            loading={loading}
          />
        </Grid>
        {!hideScreenTime && (
          <Grid item xs={12} sm={6} md={4} lg={4}>
            <KpiCard
              label="Total Screen Time"
              value={summary.total_screen_duration || "0s"}
              subLabel="Active screen session time only"
              icon={<TimeIcon fontSize="medium" />}
              color="#0d9488"
              loading={loading}
            />
          </Grid>
        )}
        {config.showCallKpis && (
          <Grid item xs={12} sm={6} md={hideScreenTime ? 6 : 4} lg={hideScreenTime ? 6 : 4}>
            <KpiCard
              label="Avg Call Duration"
              value={summary.avg_duration || "0s"}
              subLabel="Average duration per call"
              icon={<TimeIcon fontSize="medium" />}
              color="#9c27b0"
              loading={loading}
            />
          </Grid>
        )}

        {/* Row 3: Orders Breakdown */}
        {config.showCallKpis && (
          <>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Approved Orders"
                value={summary.approved_orders || "0"}
                icon={<ThumbUpIcon fontSize="medium" />}
                color={theme.palette.success.dark}
                loading={loading}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Rejected Orders"
                value={summary.rejected_orders || "0"}
                icon={<CancelIcon fontSize="medium" />}
                color={theme.palette.error.main}
                loading={loading}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Unconfirmed Orders"
                value={summary.unconfirmed_orders || "0"}
                icon={<OrderIcon fontSize="medium" />}
                color={theme.palette.warning.dark}
                loading={loading}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3} lg={3}>
              <KpiCard
                label="Conversion Rate"
                value={`${summary.conversion_rate || 0}%`}
                subLabel="Orders per total calls"
                icon={<CheckCircleIcon fontSize="medium" />}
                color={theme.palette.secondary.main}
                loading={loading}
              />
            </Grid>
          </>
        )}
      </Grid>

      {/* ── Assigned Calls Analytics ── */}
      {data?.assignment_analytics && (
        <Card sx={{ mb: 4 }}>
          <CardContent>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 2 }}>
              <AssignmentIcon color="primary" />
              <Typography variant="h6" sx={{ fontWeight: 700 }}>
                Assigned Calls Analytics
              </Typography>
            </Box>
            <Grid container spacing={3}>
              <Grid item xs={12} md={5}>
                <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1.5, fontWeight: 700 }}>
                  Assignment Status
                </Typography>
                <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
                  <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>Total Assigned</Typography>
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>{data.assignment_analytics.total_assigned}</Typography>
                  </Box>
                  <Divider />
                  <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                    <Typography variant="body2" sx={{ fontWeight: 500, color: "success.main" }}>Completed</Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600, color: "success.main" }}>{data.assignment_analytics.completed} ({data.assignment_analytics.completed_pct}%)</Typography>
                  </Box>
                  <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                    <Typography variant="body2" sx={{ fontWeight: 500, color: "warning.main" }}>Pending</Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600, color: "warning.main" }}>{data.assignment_analytics.pending} ({data.assignment_analytics.pending_pct}%)</Typography>
                  </Box>
                  <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                    <Typography variant="body2" sx={{ fontWeight: 500, color: "error.main" }}>Skipped</Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600, color: "error.main" }}>{data.assignment_analytics.skipped} ({data.assignment_analytics.skipped_pct}%)</Typography>
                  </Box>
                  <Box sx={{ display: "flex", justifyContent: "space-between" }}>
                    <Typography variant="body2" sx={{ fontWeight: 500, color: "text.secondary" }}>Unknown</Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600, color: "text.secondary" }}>{data.assignment_analytics.unknown} ({data.assignment_analytics.unknown_pct}%)</Typography>
                  </Box>
                </Box>
              </Grid>

              <Grid item xs={12} md={7}>
                <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 1.5, fontWeight: 700 }}>
                  Assignment Modes
                </Typography>
                <Grid container spacing={2}>
                  {[
                    { label: "Auto", key: "auto", color: "primary.main" },
                    { label: "Historical Affinity", key: "historical_affinity", color: "secondary.main" },
                    { label: "Location", key: "location", color: "info.main" },
                    { label: "Manual", key: "manual", color: "warning.main" },
                    { label: "Other", key: "other", color: "text.secondary" },
                  ].map((mode) => {
                    const modeData = data.assignment_analytics.assignment_modes[mode.key] || { count: 0, pct: 0 };
                    return (
                      <Grid item xs={12} sm={6} key={mode.key}>
                        <Box sx={{ p: 1.5, border: `1px solid ${theme.palette.divider}`, borderRadius: 1 }}>
                          <Typography variant="caption" sx={{ fontWeight: 700, color: mode.color, display: "block", mb: 0.5 }}>
                            {mode.label}
                          </Typography>
                          <Box sx={{ display: "flex", alignItems: "baseline", gap: 1 }}>
                            <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1 }}>
                              {modeData.count}
                            </Typography>
                            <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary" }}>
                              ({modeData.pct}%)
                            </Typography>
                          </Box>
                        </Box>
                      </Grid>
                    );
                  })}
                </Grid>
              </Grid>
            </Grid>
          </CardContent>
        </Card>
      )}

      {/* ── Main Tables Area ── */}
      <Typography variant="h6" sx={{ fontWeight: 700, mb: 2, mt: 4, display: "flex", alignItems: "center", gap: 1 }}>
        <LeaderboardIcon color="primary" />
        Dimension Analysis
      </Typography>

      <Grid container spacing={2} sx={{ mb: 3 }}>

        {/* Performance Table */}
        <Grid item xs={12}>
          <Card sx={{ height: "100%" }}>
            <CardContent sx={{ p: 0 }}>
              <Box sx={{ px: 2.5, py: 2, display: "flex", alignItems: "center", gap: 1, borderBottom: `1px solid ${theme.palette.divider}` }}>
                <Box sx={{ color: "primary.main" }}><LeaderboardIcon /></Box>
                <Typography variant="h6" sx={{ fontWeight: 700, fontSize: "0.95rem" }}>
                  Main Performance
                </Typography>
                <Chip label={performance.length} size="small" sx={{ ml: "auto" }} />
              </Box>

              {loading ? (
                <Box sx={{ p: 2 }}>{[...Array(5)].map((_, i) => <Skeleton key={i} height={40} sx={{ mb: 0.5 }} />)}</Box>
              ) : performance.length === 0 ? (
                <Box sx={{ p: 4, textAlign: "center" }}><Typography color="text.secondary" variant="body2">No data for selected filters</Typography></Box>
              ) : (
                <TableContainer sx={{ maxHeight: 340 }}>
                  <Table size="small" stickyHeader>
                    <TableHead>
                      <TableRow>
                        <TableCell sx={{ fontWeight: 700, width: 36 }}>#</TableCell>
                        <TableCell sx={{ fontWeight: 700 }}>{config.userTableColumnHeader}</TableCell>
                        {config.showCallTableColumns && (
                          <>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Total Calls</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Connected</TableCell>
                            <TableCell sx={{ fontWeight: 700, minWidth: 80 }} align="right">Connected %</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Callback</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Not Reachable</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Wrong Number</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Orders</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Conversion %</TableCell>
                          </>
                        )}
                        <TableCell sx={{ fontWeight: 700 }} align="right">Attendance %</TableCell>
                        {!hideScreenTime && (
                          <TableCell sx={{ fontWeight: 700 }} align="right">Screen Time</TableCell>
                        )}
                        {config.showCallTableColumns && (
                          <TableCell sx={{ fontWeight: 700 }} align="right">Avg Duration</TableCell>
                        )}
                        <TableCell sx={{ fontWeight: 700 }} align="right">Total Talk Time</TableCell>
                        <TableCell sx={{ fontWeight: 700 }} align="right">Total Working Time</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {performance.map((row: any, i: number) => (
                        <TableRow
                          key={row.email}
                          hover
                          sx={{ "&:nth-of-type(even)": { bgcolor: "action.hover" } }}
                        >
                          <TableCell>
                            <Typography variant="caption" sx={{ fontWeight: 700, color: i < 3 ? "warning.main" : "text.secondary" }}>
                              {i + 1}
                            </Typography>
                          </TableCell>
                          <TableCell>
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                              {extractNameFromEmail(row.email)}
                            </Typography>
                          </TableCell>
                          {config.showCallTableColumns && (
                            <>
                              <TableCell align="right">
                                <Typography variant="body2">{row.calls}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2">{row.connected_calls || 0}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5 }}>
                                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                    {row.connected_pct}%
                                  </Typography>
                                  <LinearProgress
                                    variant="determinate"
                                    value={row.connected_pct}
                                    sx={{ width: 50, height: 4, borderRadius: 2, bgcolor: "action.hover" }}
                                    color="primary"
                                  />
                                </Box>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2" color="text.secondary">{row.callback || 0}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2" color="text.secondary">{row.not_reachable || 0}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2" color="text.secondary">{row.wrong_number || 0}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.orders}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2" color="warning.main" sx={{ fontWeight: 600 }}>{row.conversion_pct}%</Typography>
                              </TableCell>
                            </>
                          )}
                          <TableCell align="right">
                            <Typography variant="body2">{row.attendance_pct}%</Typography>
                          </TableCell>
                          {!hideScreenTime && (
                            <TableCell align="right">
                              <Typography variant="body2" sx={{ color: "#0284c7", fontWeight: 600 }}>
                                {row.screen_time || "0s"}
                              </Typography>
                            </TableCell>
                          )}
                          {config.showCallTableColumns && (
                            <TableCell align="right">
                              <Typography variant="body2" color="text.secondary">
                                {formatDuration(row.avg_duration)}
                              </Typography>
                            </TableCell>
                          )}
                          <TableCell align="right">
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                              {row.total_talk_time || "0s"}
                            </Typography>
                          </TableCell>
                          <TableCell align="right">
                            <Typography variant="body2" sx={{ fontWeight: 700, color: "primary.main" }}>
                              {row.total_time || "0s"}
                            </Typography>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                    <TableFooter>
                      <TableRow sx={{ bgcolor: (t) => t.palette.mode === "dark" ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)" }}>
                        <TableCell colSpan={2} sx={{ fontWeight: 800 }}>Total / Summary</TableCell>
                        {config.showCallTableColumns && (
                          <>
                            <TableCell align="right" sx={{ fontWeight: 800 }}>{summary.total_calls ?? 0}</TableCell>
                            <TableCell align="right" sx={{ fontWeight: 800 }}>{summary.connected_calls ?? 0}</TableCell>
                            <TableCell align="right" sx={{ fontWeight: 800 }}>{summary.connected_pct ?? 0}%</TableCell>
                            <TableCell align="right" sx={{ fontWeight: 700 }}>
                              {performance.reduce((acc: number, r: any) => acc + (r.callback || 0), 0)}
                            </TableCell>
                            <TableCell align="right" sx={{ fontWeight: 700 }}>
                              {performance.reduce((acc: number, r: any) => acc + (r.not_reachable || 0), 0)}
                            </TableCell>
                            <TableCell align="right" sx={{ fontWeight: 700 }}>
                              {performance.reduce((acc: number, r: any) => acc + (r.wrong_number || 0), 0)}
                            </TableCell>
                            <TableCell align="right" sx={{ fontWeight: 800 }}>{summary.total_orders ?? 0}</TableCell>
                            <TableCell align="right" sx={{ fontWeight: 800, color: "warning.main" }}>{summary.conversion_rate ?? 0}%</TableCell>
                          </>
                        )}
                        <TableCell align="right" sx={{ fontWeight: 700 }}>-</TableCell>
                        {!hideScreenTime && (
                          <TableCell align="right" sx={{ fontWeight: 800, color: "#0284c7" }}>
                            {summary.total_screen_duration || "0s"}
                          </TableCell>
                        )}
                        {config.showCallTableColumns && (
                          <TableCell align="right" sx={{ fontWeight: 700 }}>
                            {summary.avg_duration || "0s"}
                          </TableCell>
                        )}
                        <TableCell align="right" sx={{ fontWeight: 800 }}>
                          {summary.total_call_duration || summary.total_talk_time || "0s"}
                        </TableCell>
                        <TableCell align="right" sx={{ fontWeight: 800, color: "primary.main" }}>
                          {summary.total_working_duration || "0s"}
                        </TableCell>
                      </TableRow>
                    </TableFooter>
                  </Table>
                </TableContainer>
              )}
            </CardContent>
          </Card>
        </Grid>

        {/* Secondary Summary Tables (Call Outcomes, Attendance Summary, Orders Summary) */}
        {config.showSecondaryCards && (
          <>
            {/* Call Outcomes Table */}
            <Grid item xs={12} md={4}>
              <Card sx={{ height: "100%" }}>
                <CardContent sx={{ p: 0 }}>
                  <Box sx={{ px: 2.5, py: 2, display: "flex", alignItems: "center", gap: 1, borderBottom: `1px solid ${theme.palette.divider}` }}>
                    <Box sx={{ color: "primary.main" }}><PhoneIcon /></Box>
                    <Typography variant="h6" sx={{ fontWeight: 700, fontSize: "0.95rem" }}>
                      Call Outcomes
                    </Typography>
                    <Chip label={callOutcomes.length} size="small" sx={{ ml: "auto" }} />
                  </Box>
                  {loading ? (
                    <Box sx={{ p: 2 }}>{[...Array(3)].map((_, i) => <Skeleton key={i} height={40} sx={{ mb: 0.5 }} />)}</Box>
                  ) : callOutcomes.length === 0 ? (
                    <Box sx={{ p: 4, textAlign: "center" }}><Typography color="text.secondary" variant="body2">No data</Typography></Box>
                  ) : (
                    <TableContainer sx={{ maxHeight: 340 }}>
                      <Table size="small" stickyHeader>
                        <TableHead>
                          <TableRow>
                            <TableCell sx={{ fontWeight: 700 }}>Outcome</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Count</TableCell>
                            <TableCell sx={{ fontWeight: 700, minWidth: 80 }} align="right">Share</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {callOutcomes.map((row: any) => (
                            <TableRow key={row.outcome} hover sx={{ "&:nth-of-type(even)": { bgcolor: "action.hover" } }}>
                              <TableCell>
                                <Typography variant="body2" sx={{ fontWeight: 600 }}>{row.outcome}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2">{row.count}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5 }}>
                                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                    {row.percentage}%
                                  </Typography>
                                  <LinearProgress
                                    variant="determinate"
                                    value={row.percentage}
                                    sx={{ width: 50, height: 4, borderRadius: 2, bgcolor: "action.hover" }}
                                    color="info"
                                  />
                                </Box>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* Attendance Summary */}
            <Grid item xs={12} md={4}>
              <Card sx={{ height: "100%" }}>
                <CardContent sx={{ p: 0 }}>
                  <Box sx={{ px: 2.5, py: 2, display: "flex", alignItems: "center", gap: 1, borderBottom: `1px solid ${theme.palette.divider}` }}>
                    <Box sx={{ color: "primary.main" }}><PeopleIcon /></Box>
                    <Typography variant="h6" sx={{ fontWeight: 700, fontSize: "0.95rem" }}>
                      Attendance Summary
                    </Typography>
                    <Chip label={attendance.length} size="small" sx={{ ml: "auto" }} />
                  </Box>
                  {loading ? (
                    <Box sx={{ p: 2 }}>{[...Array(3)].map((_, i) => <Skeleton key={i} height={40} sx={{ mb: 0.5 }} />)}</Box>
                  ) : attendance.length === 0 ? (
                    <Box sx={{ p: 4, textAlign: "center" }}><Typography color="text.secondary" variant="body2">No data</Typography></Box>
                  ) : (
                    <TableContainer sx={{ maxHeight: 340 }}>
                      <Table size="small" stickyHeader>
                        <TableHead>
                          <TableRow>
                            <TableCell sx={{ fontWeight: 700 }}>{config.userTableColumnHeader}</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Present</TableCell>
                            <TableCell sx={{ fontWeight: 700, minWidth: 80 }} align="right">Att %</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Working Hours</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {attendance.map((row: any) => (
                            <TableRow key={row.email} hover sx={{ "&:nth-of-type(even)": { bgcolor: "action.hover" } }}>
                              <TableCell>
                                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                  {extractNameFromEmail(row.email)}
                                </Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2">{row.present_days}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5 }}>
                                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                    {row.attendance_pct}%
                                  </Typography>
                                  <LinearProgress
                                    variant="determinate"
                                    value={row.attendance_pct}
                                    sx={{ width: 50, height: 4, borderRadius: 2, bgcolor: "action.hover" }}
                                    color="success"
                                  />
                                </Box>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2" sx={{ fontWeight: 600, color: "primary.main" }}>
                                  {row.total_working_time || "00:00:00"}
                                </Typography>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                </CardContent>
              </Card>
            </Grid>

            {/* Orders Summary */}
            <Grid item xs={12} md={4}>
              <Card sx={{ height: "100%" }}>
                <CardContent sx={{ p: 0 }}>
                  <Box sx={{ px: 2.5, py: 2, display: "flex", alignItems: "center", gap: 1, borderBottom: `1px solid ${theme.palette.divider}` }}>
                    <Box sx={{ color: "primary.main" }}><OrderIcon /></Box>
                    <Typography variant="h6" sx={{ fontWeight: 700, fontSize: "0.95rem" }}>
                      Orders Summary
                    </Typography>
                    <Chip label={orders.length} size="small" sx={{ ml: "auto" }} />
                  </Box>
                  {loading ? (
                    <Box sx={{ p: 2 }}>{[...Array(3)].map((_, i) => <Skeleton key={i} height={40} sx={{ mb: 0.5 }} />)}</Box>
                  ) : orders.length === 0 ? (
                    <Box sx={{ p: 4, textAlign: "center" }}><Typography color="text.secondary" variant="body2">No data</Typography></Box>
                  ) : (
                    <TableContainer sx={{ maxHeight: 340 }}>
                      <Table size="small" stickyHeader>
                        <TableHead>
                          <TableRow>
                            <TableCell sx={{ fontWeight: 700 }}>{config.userTableColumnHeader}</TableCell>
                            <TableCell sx={{ fontWeight: 700 }} align="right">Total</TableCell>
                            <TableCell sx={{ fontWeight: 700, minWidth: 80 }} align="right">Approval %</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {orders.map((row: any) => (
                            <TableRow key={row.email} hover sx={{ "&:nth-of-type(even)": { bgcolor: "action.hover" } }}>
                              <TableCell>
                                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                  {extractNameFromEmail(row.email)}
                                </Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Typography variant="body2">{row.total_orders}</Typography>
                              </TableCell>
                              <TableCell align="right">
                                <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.5 }}>
                                  <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                    {row.approval_rate}%
                                  </Typography>
                                  <LinearProgress
                                    variant="determinate"
                                    value={row.approval_rate}
                                    sx={{ width: 50, height: 4, borderRadius: 2, bgcolor: "action.hover" }}
                                    color="warning"
                                  />
                                </Box>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  )}
                </CardContent>
              </Card>
            </Grid>
          </>
        )}

      </Grid>

      {/* ── Day-by-Day Attendance Log ── */}
      <Card sx={{ mb: 4 }}>
        <CardContent sx={{ p: 0 }}>
          <Box
            sx={{
              px: 2.5,
              py: 2,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 1.5,
              borderBottom: `1px solid ${theme.palette.divider}`,
            }}
          >
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Box sx={{ color: "primary.main" }}><CalendarIcon /></Box>
              <Typography variant="h6" sx={{ fontWeight: 700, fontSize: "0.95rem" }}>
                Daily Attendance Log ({filters.start_date} to {filters.end_date})
              </Typography>
              <Chip label={dailyAttendance.length} size="small" />
            </Box>
            <Stack direction="row" spacing={1}>
              <Button
                size="small"
                variant="outlined"
                color="info"
                startIcon={downloading === "attendance-pdf" ? <CircularProgress size={14} color="inherit" /> : <PdfIcon />}
                disabled={downloading !== null}
                onClick={() => handleDownload("attendance", "pdf")}
              >
                Attendance PDF
              </Button>
              <Button
                size="small"
                variant="outlined"
                color="success"
                startIcon={downloading === "attendance-excel" ? <CircularProgress size={14} color="inherit" /> : <ExcelIcon />}
                disabled={downloading !== null}
                onClick={() => handleDownload("attendance", "excel")}
              >
                Attendance Excel
              </Button>
            </Stack>
          </Box>
          {loading ? (
            <Box sx={{ p: 2 }}>{[...Array(5)].map((_, i) => <Skeleton key={i} height={38} sx={{ mb: 0.5 }} />)}</Box>
          ) : dailyAttendance.length === 0 ? (
            <Box sx={{ p: 4, textAlign: "center" }}>
              <Typography color="text.secondary" variant="body2">No daily attendance data for selected filters</Typography>
            </Box>
          ) : (
            <TableContainer sx={{ maxHeight: 420 }}>
              <Table size="small" stickyHeader>
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ fontWeight: 700 }}>Date</TableCell>
                    <TableCell sx={{ fontWeight: 700 }}>{config.userTableColumnHeader}</TableCell>
                    <TableCell sx={{ fontWeight: 700 }}>First Call Login Time</TableCell>
                    <TableCell sx={{ fontWeight: 700 }}>Last Submit Logout Time</TableCell>
                    <TableCell sx={{ fontWeight: 700 }} align="right">Working Hours</TableCell>
                    <TableCell sx={{ fontWeight: 700 }} align="center">Status</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {dailyAttendance.map((row: any, idx: number) => {
                    const isAbsent = !!row.is_absent || row.status === "Absent";
                    return (
                      <TableRow
                        key={`${row.date}-${row.email}-${idx}`}
                        hover
                        sx={{
                          bgcolor: isAbsent
                            ? (theme.palette.mode === "dark" ? "rgba(211, 47, 47, 0.10)" : "rgba(211, 47, 47, 0.05)")
                            : undefined,
                          "&:nth-of-type(even)": !isAbsent ? { bgcolor: "action.hover" } : undefined,
                        }}
                      >
                        <TableCell>
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>
                            {row.date}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>
                            {row.name || extractNameFromEmail(row.email)}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography
                            variant="body2"
                            sx={{
                              fontWeight: isAbsent ? 700 : 500,
                              color: isAbsent ? "error.main" : row.first_login === "No Call" ? "text.secondary" : "text.primary",
                            }}
                          >
                            {row.first_login}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          <Typography
                            variant="body2"
                            sx={{
                              fontWeight: isAbsent ? 700 : 500,
                              color: isAbsent ? "error.main" : row.last_logout === "No Call" ? "text.secondary" : "text.primary",
                            }}
                          >
                            {row.last_logout}
                          </Typography>
                        </TableCell>
                        <TableCell align="right">
                          <Typography
                            variant="body2"
                            sx={{
                              fontWeight: 700,
                              color: isAbsent ? "error.main" : "primary.main",
                            }}
                          >
                            {row.working_hours}
                          </Typography>
                        </TableCell>
                        <TableCell align="center">
                          <Chip
                            label={row.status}
                            size="small"
                            color={isAbsent ? "error" : "success"}
                            variant={isAbsent ? "filled" : "outlined"}
                            sx={{ fontWeight: 700, minWidth: 74 }}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      {/* ── Geographical Analysis ── */}
      {config.showGeography && (
        <>
          <Typography variant="h6" sx={{ fontWeight: 700, mb: 2, mt: 4, display: "flex", alignItems: "center", gap: 1 }}>
            <LocationIcon color="primary" />
            Geographical Analysis
          </Typography>

          <Grid container spacing={2} sx={{ mb: 3 }}>
            <Grid item xs={12} md={6}>
              <DimensionTable
                title="Telecalling by District"
                icon={<LocationIcon />}
                rows={data?.district_breakdown || []}
                loading={loading}
                colLabel="District"
                mode="telecaller"
              />
            </Grid>
            <Grid item xs={12} md={6}>
              <DimensionTable
                title="Telecalling by Village"
                icon={<StoreIcon />}
                rows={data?.village_breakdown || []}
                loading={loading}
                colLabel="Village"
                colSub="District"
                mode="telecaller"
              />
            </Grid>
          </Grid>
        </>
      )}

      {/* ── Performance Analytics Charts ── */}
      {config.showAnalytics && (
        <>
          <Typography variant="h6" sx={{ fontWeight: 700, mb: 2, mt: 4, display: "flex", alignItems: "center", gap: 1 }}>
            <TimelineIcon color="primary" />
            Performance Analytics
          </Typography>

          <Grid container spacing={3} sx={{ mb: 4 }}>
            {/* Timing Trend (Screen + Call Time = Total Time) */}
            <Grid item xs={12}>
              <Card sx={{ height: "100%", borderRadius: 2 }}>
                <CardContent>
                  <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2, flexWrap: "wrap", gap: 1 }}>
                    <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                      {hideScreenTime ? "Working Hours Trend (Call Time)" : "Timing Trend (Screen & Call Time)"}
                    </Typography>
                    {!hideScreenTime && (
                      <Chip
                        label="Screen Time + Call Time = Total Time"
                        size="small"
                        color="primary"
                        variant="outlined"
                        sx={{ fontWeight: 600 }}
                      />
                    )}
                  </Box>
                  <Box sx={{ width: "100%", height: 320 }}>
                    {loading ? (
                      <Skeleton variant="rectangular" width="100%" height="100%" />
                    ) : !chartsData?.timing_trend || chartsData.timing_trend.length === 0 ? (
                      <Box sx={{ p: 4, textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%" }}>
                        <SearchOffIcon sx={{ fontSize: 48, color: "text.disabled", mb: 1 }} />
                        <Typography color="text.secondary" variant="body2" sx={{ fontWeight: 500 }}>
                          No timing activity data available for the selected filters
                        </Typography>
                      </Box>
                    ) : (
                      <ResponsiveContainer>
                        <ComposedChart data={chartsData.timing_trend} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                          <YAxis tick={{ fontSize: 12 }} />
                          <RechartsTooltip
                            cursor={{ fill: 'rgba(0,0,0,0.05)' }}
                            formatter={(val: any, name: string, item: any) => {
                              const p = item?.payload || {};
                              if (name === "Screen Time") return [p.screen_time_formatted || `${val}h`, name];
                              if (name === "Call Time") return [p.call_time_formatted || `${val}h`, name];
                              if (name === "Total Time") return [p.total_time_formatted || `${val}h`, name];
                              return [val, name];
                            }}
                          />
                          <Legend />
                          {!hideScreenTime && <Bar dataKey="screen_time_hours" stackId="a" name="Screen Time" fill="#0284c7" />}
                          <Bar dataKey="call_time_hours" stackId="a" name="Call Time" fill="#059669" radius={[4, 4, 0, 0]} />
                          {!hideScreenTime && <Line type="monotone" dataKey="total_time_hours" name="Total Time" stroke="#7c3aed" strokeWidth={2} dot={{ r: 3 }} />}
                        </ComposedChart>
                      </ResponsiveContainer>
                    )}
                  </Box>
                </CardContent>
              </Card>
            </Grid>

            {/* Calls Trend (Bar) */}
            <Grid item xs={12} md={6}>
              <Card sx={{ height: "100%", borderRadius: 2 }}>
                <CardContent>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 2 }}>Calls Trend</Typography>
                  <Box sx={{ width: "100%", height: 300 }}>
                    {loading ? <Skeleton variant="rectangular" width="100%" height="100%" /> : (
                      <ResponsiveContainer>
                        <BarChart data={chartsData?.calls_trend || []} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                          <YAxis tick={{ fontSize: 12 }} />
                          <RechartsTooltip cursor={{ fill: 'rgba(0,0,0,0.05)' }} />
                          <Bar dataKey="calls" name="Total Calls" fill={theme.palette.primary.main} radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </Box>
                </CardContent>
              </Card>
            </Grid>

            {/* Orders Trend (Bar) */}
            <Grid item xs={12} md={6}>
              <Card sx={{ height: "100%", borderRadius: 2 }}>
                <CardContent>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 2 }}>Orders Trend</Typography>
                  <Box sx={{ width: "100%", height: 300 }}>
                    {loading ? <Skeleton variant="rectangular" width="100%" height="100%" /> : (
                      <ResponsiveContainer>
                        <BarChart data={chartsData?.orders_trend || []} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                          <YAxis tick={{ fontSize: 12 }} />
                          <RechartsTooltip cursor={{ fill: 'rgba(0,0,0,0.05)' }} />
                          <Bar dataKey="orders" name="Orders Generated" fill={theme.palette.warning.main} radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </Box>
                </CardContent>
              </Card>
            </Grid>

            {/* Call Outcomes (Stacked Bar) */}
            {config.showCallOutcomesChart && (
              <Grid item xs={12} md={6}>
                <Card sx={{ height: "100%", borderRadius: 2 }}>
                  <CardContent>
                    <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 2 }}>Call Outcome Analysis</Typography>
                    <Box sx={{ width: "100%", height: 300 }}>
                      {loading ? <Skeleton variant="rectangular" width="100%" height="100%" /> : (
                        <ResponsiveContainer>
                          <BarChart data={chartsData?.outcomes_trend || []} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} />
                            <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                            <YAxis tick={{ fontSize: 12 }} />
                            <RechartsTooltip cursor={{ fill: 'rgba(0,0,0,0.05)' }} />
                            <Legend />
                            <Bar dataKey="connected" stackId="a" name="Connected" fill={theme.palette.success.main} />
                            <Bar dataKey="callback" stackId="a" name="Callback" fill={theme.palette.info.main} />
                            <Bar dataKey="not_reachable" stackId="a" name="Not Reachable" fill={theme.palette.warning.main} />
                            <Bar dataKey="wrong_number" stackId="a" name="Wrong Number" fill={theme.palette.error.main} radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      )}
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
            )}

            {/* Top 5 Longest Calls (Compact Table) */}
            {config.showLongestCallsChart && (
              <Grid item xs={12} md={6}>
                <Card sx={{ height: "100%", borderRadius: 2 }}>
                  <CardContent sx={{ p: 0 }}>
                    <Box sx={{ px: 2.5, py: 2, display: "flex", alignItems: "center", gap: 1, borderBottom: `1px solid ${theme.palette.divider}` }}>
                      <TimeIcon color="primary" />
                      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                        Top 5 Longest Calls
                      </Typography>
                      <Chip label={chartsData?.longest_calls?.length || 0} size="small" sx={{ ml: "auto" }} />
                    </Box>
                    {loading ? (
                      <Box sx={{ p: 2 }}>{[...Array(5)].map((_, i) => <Skeleton key={i} height={38} sx={{ mb: 0.5 }} />)}</Box>
                    ) : !chartsData?.longest_calls || chartsData.longest_calls.length === 0 ? (
                      <Box sx={{ p: 4, textAlign: "center" }}>
                        <Typography color="text.secondary" variant="body2">No call log data available for selected filters</Typography>
                      </Box>
                    ) : (
                      <TableContainer sx={{ maxHeight: 300 }}>
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell sx={{ fontWeight: 700, width: 44 }}>Rank</TableCell>
                              <TableCell sx={{ fontWeight: 700 }}>User</TableCell>
                              <TableCell sx={{ fontWeight: 700 }}>Customer</TableCell>
                              <TableCell sx={{ fontWeight: 700 }} align="right">Duration</TableCell>
                              <TableCell sx={{ fontWeight: 700 }} align="center">Outcome</TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {chartsData.longest_calls.map((call: any) => (
                              <TableRow key={call.log_id || call.rank} hover sx={{ "&:nth-of-type(even)": { bgcolor: "action.hover" } }}>
                                <TableCell>
                                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                                    {call.rank === 1 ? "🥇 1" : call.rank === 2 ? "🥈 2" : call.rank === 3 ? "🥉 3" : `#${call.rank}`}
                                  </Typography>
                                </TableCell>
                                <TableCell>
                                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{call.user_name}</Typography>
                                  <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontSize: "0.7rem" }}>
                                    {call.user_email}
                                  </Typography>
                                </TableCell>
                                <TableCell>
                                  <Typography variant="body2">{call.customer_name}</Typography>
                                </TableCell>
                                <TableCell align="right">
                                  <Chip label={call.duration} size="small" color="primary" variant="outlined" sx={{ fontWeight: 700 }} />
                                </TableCell>
                                <TableCell align="center">
                                  <Chip
                                    label={call.call_outcome}
                                    size="small"
                                    color={call.call_outcome.toLowerCase().includes("connect") ? "success" : "default"}
                                    sx={{ fontSize: "0.72rem", height: 20 }}
                                  />
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableContainer>
                    )}
                  </CardContent>
                </Card>
              </Grid>
            )}
          </Grid>
        </>
      )}



      {/* ── Enhanced Downloads Section ── */}
      <Card sx={{ mt: 2, mb: 3 }}>
        <CardContent>
          <Box sx={{ display: "flex", alignItems: "center", justifyItems: "space-between", gap: 1, mb: 2 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <DownloadIcon color="primary" />
              <Typography variant="h6" sx={{ fontWeight: 700 }}>
                Enhanced Downloads
              </Typography>
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ ml: "auto" }}>
              Downloads match your active filters exactly.
            </Typography>
          </Box>
          <Grid container spacing={2}>
            {[
              { key: "performance", label: "Performance PDF", format: "pdf", color: "primary" as const, icon: <PdfIcon />, requiresUser: false },
              { key: "performance", label: "Performance Excel", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: false },
              { key: "attendance", label: "Attendance PDF", format: "pdf", color: "info" as const, icon: <PdfIcon />, requiresUser: false },
              { key: "attendance", label: "Attendance Excel", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: false },
              { key: "call-logs", label: "Call Logs PDF", format: "pdf", color: "secondary" as const, icon: <PdfIcon />, requiresUser: false },
              { key: "call-logs", label: "Call Logs Excel", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: false },
              { key: "work-hour", label: "Work Hour Report PDF", format: "pdf", color: "info" as const, icon: <PdfIcon />, requiresUser: false },
              { key: "work-hour", label: "Work Hour Report Excel", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: false },
              { key: "orders", label: "Orders PDF", format: "pdf", color: "warning" as const, icon: <PdfIcon />, requiresUser: false },
              { key: "orders", label: "Orders Excel", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: false },
              { key: "notes", label: "Notes Report PDF", format: "pdf", color: "secondary" as const, icon: <PdfIcon />, requiresUser: false },
              { key: "notes", label: "Notes Report Excel", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: false },
              { key: "user-orders", label: "Selected User Order List (PDF)", format: "pdf", color: "warning" as const, icon: <PdfIcon />, requiresUser: true },
              { key: "user-orders", label: "Selected User Order List (Excel)", format: "excel", color: "success" as const, icon: <ExcelIcon />, requiresUser: true },
            ].map((item, idx) => {
              const hasSelectedUser = Boolean(filters.telecaller_email) && filters.telecaller_email !== "all";
              const isDisabled = downloading !== null || (item.requiresUser && !hasSelectedUser);
              const btnNode = (
                <span>
                  <Button
                    fullWidth
                    variant="outlined"
                    color={item.color}
                    startIcon={
                      downloading === `${item.key}-${item.format}` ? <CircularProgress size={16} color="inherit" /> : item.icon
                    }
                    onClick={() => handleDownload(item.key, item.format as "pdf" | "excel")}
                    disabled={isDisabled}
                    sx={{ fontWeight: 600, py: 1 }}
                  >
                    {item.label}
                  </Button>
                </span>
              );

              return (
                <Grid item xs={12} sm={6} md={4} lg={3} key={idx}>
                  {item.requiresUser && !hasSelectedUser ? (
                    <Tooltip title="Select a user to download their order list.">
                      {btnNode}
                    </Tooltip>
                  ) : (
                    btnNode
                  )}
                </Grid>
              );
            })}
          </Grid>
        </CardContent>
      </Card>

      {/* Error Snackbar */}
      <Snackbar
        open={!!downloadError}
        autoHideDuration={6000}
        onClose={() => setDownloadError(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="error" onClose={() => setDownloadError(null)} sx={{ fontWeight: 600 }}>
          {downloadError}
        </Alert>
      </Snackbar>
    </Box>
  );
}
