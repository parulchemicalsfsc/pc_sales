import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Drawer,
  Box,
  Typography,
  Chip,
  IconButton,
  Divider,
  Button,
  TextField,
  Alert,
  CircularProgress,
  Paper,
  Collapse,
  useTheme,
} from "@mui/material";
import {
  Close as CloseIcon,
  History as HistoryIcon,
  SwapHoriz as StatusChangeIcon,
  ChatBubbleOutline as CommentIcon,
  ArrowForward as ArrowForwardIcon,
  AddComment as AddCommentIcon,
  Send as SendIcon,
  Refresh as RefreshIcon,
  PersonOutline as PersonIcon,
  AccessTime as TimeIcon,
} from "@mui/icons-material";
import { useAuth } from "../contexts/AuthContext";
import { PERMISSIONS } from "../config/permissions";
import {
  recruitmentService,
  RecruitmentLead,
  RecruitmentStatus,
  RecruitmentStatusHistoryEntry,
  STATUS_COLORS,
} from "../services/recruitmentService";

interface StatusHistoryDrawerProps {
  open: boolean;
  lead: RecruitmentLead | null;
  onClose: () => void;
  onNotify?: (message: string, severity: "success" | "error" | "info") => void;
  onCommentAdded?: (leadId: number) => void;
  refreshSignal?: number;
}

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

export default function StatusHistoryDrawer({
  open,
  lead,
  onClose,
  onNotify,
  onCommentAdded,
  refreshSignal = 0,
}: StatusHistoryDrawerProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  const { permissions, permissionsLoaded } = useAuth();
  const canManageRecruitment =
    permissionsLoaded && permissions.has(PERMISSIONS.MANAGE_RECRUITMENT);

  const [entries, setEntries] = useState<RecruitmentStatusHistoryEntry[]>([]);
  const [currentStatus, setCurrentStatus] = useState<RecruitmentStatus | undefined>(
    lead?.status
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // General comment state
  const [showCommentForm, setShowCommentForm] = useState<boolean>(false);
  const [commentText, setCommentText] = useState<string>("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [submittingComment, setSubmittingComment] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadHistory = useCallback(async () => {
    if (!lead) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await recruitmentService.getStatusHistory(lead.lead_id);
      if (!isMountedRef.current) return;
      setEntries(resp.history || []);
      setCurrentStatus(resp.current_status || lead.status);
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const detail = err?.response?.data?.detail;
      setErrorMsg(
        typeof detail === "string" && detail.trim()
          ? detail
          : err?.message || "Failed to load status history."
      );
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [lead]);

  useEffect(() => {
    if (open && lead) {
      setCurrentStatus(lead.status);
      setShowCommentForm(false);
      setCommentText("");
      setCommentError(null);
      loadHistory();
    }
  }, [open, lead, refreshSignal, loadHistory]);

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lead || submittingComment) return;

    const trimmed = commentText.trim();
    if (!trimmed) {
      setCommentError("Please enter a comment before saving.");
      return;
    }

    setSubmittingComment(true);
    setCommentError(null);
    setErrorMsg(null);

    try {
      await recruitmentService.addGeneralComment(lead.lead_id, trimmed);
      if (!isMountedRef.current) return;
      setCommentText("");
      setShowCommentForm(false);
      onNotify?.("Comment added to candidate history.", "success");
      onCommentAdded?.(lead.lead_id);
      await loadHistory();
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const detail = err?.response?.data?.detail;
      const msg =
        typeof detail === "string" && detail.trim()
          ? detail
          : err?.message || "Failed to add comment.";
      if (err?.response?.status === 422) {
        setCommentError(msg);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      if (isMountedRef.current) {
        setSubmittingComment(false);
      }
    }
  };

  const displayStatus = currentStatus || lead?.status || "Lead Generated";
  const primaryText = isDark ? "#F8FAFC" : "#0F172A";
  const secondaryText = isDark ? "#CBD5E1" : "#475569";

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      PaperProps={{
        sx: {
          width: { xs: "100%", sm: 600, md: 650 },
          display: "flex",
          flexDirection: "column",
          bgcolor: isDark ? "background.default" : "#F1F5F9",
        },
      }}
    >
      {/* Header */}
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
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.75, minWidth: 0 }}>
          <Box
            sx={{
              width: 46,
              height: 46,
              borderRadius: 2.5,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: isDark ? "rgba(59, 130, 246, 0.2)" : "#EFF6FF",
              color: isDark ? "#93C5FD" : "#1D4ED8",
              border: "1px solid",
              borderColor: isDark ? "rgba(59, 130, 246, 0.35)" : "#BFDBFE",
              mt: 0.25,
            }}
          >
            <HistoryIcon />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography
              sx={{
                display: "block",
                lineHeight: 1.3,
                fontSize: "0.84rem",
                fontWeight: 600,
                color: secondaryText,
                mb: 0.3,
              }}
            >
              Comment & Status History
            </Typography>
            <Typography
              variant="h5"
              sx={{
                fontWeight: 700,
                fontSize: { xs: "1.375rem", sm: "1.5rem" },
                lineHeight: 1.25,
                letterSpacing: "-0.015em",
                color: primaryText,
                mb: 1,
              }}
            >
              {lead?.candidate_name || "Candidate History"}
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
              <Chip
                label={displayStatus}
                color={STATUS_COLORS[displayStatus] || "default"}
                sx={{ fontWeight: 600, fontSize: "0.84rem", height: 29, px: 0.5 }}
              />
              {lead?.lead_code && (
                <Chip
                  label={lead.lead_code}
                  variant="outlined"
                  sx={{
                    fontWeight: 600,
                    fontSize: "0.8125rem",
                    height: 29,
                    borderColor: isDark ? "rgba(255,255,255,0.22)" : "#CBD5E1",
                    color: secondaryText,
                  }}
                />
              )}
              {entries.length > 0 && (
                <Typography sx={{ fontSize: "0.84rem", fontWeight: 500, color: secondaryText }}>
                  {entries.length} {entries.length === 1 ? "entry" : "entries"} · Newest first
                </Typography>
              )}
            </Box>
          </Box>
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexShrink: 0 }}>
          <IconButton
            size="medium"
            onClick={loadHistory}
            disabled={loading}
            aria-label="Refresh history"
            sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
          >
            <RefreshIcon fontSize="small" />
          </IconButton>
          <IconButton
            size="medium"
            onClick={onClose}
            aria-label="Close history drawer"
            sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
      </Box>

      {/* Toolbar: Add Comment */}
      {canManageRecruitment && (
        <Box
          sx={{
            px: { xs: 2.25, sm: 3.5 },
            py: 2,
            borderBottom: "1px solid",
            borderColor: "divider",
            bgcolor: "background.paper",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, flexWrap: "wrap" }}>
            <Button
              variant={showCommentForm ? "outlined" : "contained"}
              size="medium"
              startIcon={showCommentForm ? <CloseIcon fontSize="small" /> : <AddCommentIcon fontSize="small" />}
              onClick={() => {
                setShowCommentForm((prev) => !prev);
                setCommentError(null);
              }}
              disabled={submittingComment}
              sx={{
                textTransform: "none",
                fontWeight: 600,
                fontSize: "0.9rem",
                borderRadius: 1.5,
                px: 2,
                boxShadow: "none",
                "&:hover": { boxShadow: "none" },
              }}
            >
              {showCommentForm ? "Cancel" : "Add General Comment"}
            </Button>
            {!showCommentForm && (
              <Typography sx={{ fontSize: "0.84rem", color: secondaryText, fontWeight: 500 }}>
                Keeps current status unchanged
              </Typography>
            )}
          </Box>

          <Collapse in={showCommentForm} unmountOnExit>
            <Paper
              component="form"
              onSubmit={handleAddComment}
              variant="outlined"
              sx={{
                p: { xs: 2, sm: 2.5 },
                mt: 2,
                borderRadius: 2,
                bgcolor: isDark ? "rgba(255, 255, 255, 0.03)" : "#F8FAFC",
                borderColor: isDark ? "rgba(255,255,255,0.14)" : "#CBD5E1",
              }}
            >
              <Typography sx={{ fontSize: "1.05rem", fontWeight: 700, color: primaryText, mb: 0.4 }}>
                New General Comment
              </Typography>
              <Typography sx={{ fontSize: "0.875rem", color: secondaryText, mb: 1.5 }}>
                Recorded in the candidate&apos;s permanent timeline without changing status.
              </Typography>
              <TextField
                autoFocus
                fullWidth
                required
                multiline
                rows={4}
                placeholder="Write a clear update, call note, or observation..."
                value={commentText}
                onChange={(e) => {
                  setCommentText(e.target.value);
                  if (commentError) setCommentError(null);
                }}
                error={Boolean(commentError)}
                helperText={commentError}
                disabled={submittingComment}
                sx={{
                  bgcolor: "background.paper",
                  "& .MuiInputBase-input": { fontSize: "0.96875rem", lineHeight: 1.55 },
                }}
              />
              <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 1.75 }}>
                <Button
                  type="submit"
                  variant="contained"
                  size="medium"
                  disabled={submittingComment}
                  startIcon={
                    submittingComment ? (
                      <CircularProgress size={16} color="inherit" />
                    ) : (
                      <SendIcon fontSize="small" />
                    )
                  }
                  sx={{
                    textTransform: "none",
                    fontWeight: 600,
                    fontSize: "0.9rem",
                    borderRadius: 1.5,
                    px: 2.25,
                    boxShadow: "none",
                    "&:hover": { boxShadow: "none" },
                  }}
                >
                  {submittingComment ? "Saving..." : "Post Comment"}
                </Button>
              </Box>
            </Paper>
          </Collapse>
        </Box>
      )}

      {/* Body: Timeline */}
      <Box sx={{ px: { xs: 2.25, sm: 3.5 }, py: 3, flex: 1, overflowY: "auto" }}>
        {errorMsg && (
          <Alert
            severity="error"
            sx={{ mb: 2.5, borderRadius: 2, fontSize: "0.92rem" }}
            action={
              <Button color="inherit" size="small" onClick={loadHistory}>
                Retry
              </Button>
            }
          >
            {errorMsg}
          </Alert>
        )}

        {loading && entries.length === 0 ? (
          <Box sx={{ py: 8, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5 }}>
            <CircularProgress size={32} />
            <Typography sx={{ fontSize: "0.95rem", color: secondaryText }}>
              Loading candidate history...
            </Typography>
          </Box>
        ) : !errorMsg && entries.length === 0 ? (
          <Paper
            variant="outlined"
            sx={{
              py: 7,
              px: 3,
              textAlign: "center",
              borderRadius: 2.5,
              bgcolor: "background.paper",
              borderStyle: "dashed",
            }}
          >
            <HistoryIcon sx={{ fontSize: 46, color: secondaryText, mb: 1.25 }} />
            <Typography sx={{ fontSize: "1.125rem", fontWeight: 700, color: primaryText }}>
              No history entries yet
            </Typography>
            <Typography sx={{ fontSize: "0.95rem", color: secondaryText, mt: 0.75, maxWidth: 340, mx: "auto" }}>
              Status changes and general comments for this candidate will appear here in chronological order.
            </Typography>
          </Paper>
        ) : (
          <Box sx={{ position: "relative" }}>
            {entries.map((entry, idx) => {
              const isStatusChange = entry.entry_type === "status_change";
              const isLatest = idx === 0;
              const isLast = idx === entries.length - 1;

              const nodeBg = isStatusChange
                ? isDark
                  ? "rgba(59, 130, 246, 0.25)"
                  : "#DBEAFE"
                : isDark
                ? "rgba(148, 163, 184, 0.24)"
                : "#E2E8F0";
              const nodeColor = isStatusChange
                ? isDark
                  ? "#93C5FD"
                  : "#1D4ED8"
                : isDark
                ? "#E2E8F0"
                : "#334155";
              const badgeBg = isStatusChange
                ? isDark
                  ? "rgba(59, 130, 246, 0.2)"
                  : "#EFF6FF"
                : isDark
                ? "rgba(148, 163, 184, 0.16)"
                : "#F1F5F9";
              const badgeBorder = isStatusChange
                ? isDark
                  ? "rgba(59, 130, 246, 0.45)"
                  : "#93C5FD"
                : isDark
                ? "rgba(148, 163, 184, 0.35)"
                : "#CBD5E1";

              return (
                <Box
                  key={entry.id}
                  sx={{
                    display: "flex",
                    gap: { xs: 1.5, sm: 2.25 },
                    pb: isLast ? 0 : 3,
                    position: "relative",
                  }}
                >
                  {/* Timeline Rail & Node */}
                  <Box
                    sx={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      flexShrink: 0,
                      width: 34,
                    }}
                  >
                    <Box
                      sx={{
                        width: 34,
                        height: 34,
                        borderRadius: "50%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        bgcolor: nodeBg,
                        color: nodeColor,
                        border: "1.5px solid",
                        borderColor: badgeBorder,
                        zIndex: 1,
                        mt: 0.5,
                      }}
                    >
                      {isStatusChange ? (
                        <StatusChangeIcon sx={{ fontSize: 18 }} />
                      ) : (
                        <CommentIcon sx={{ fontSize: 16 }} />
                      )}
                    </Box>
                    {!isLast && (
                      <Box
                        sx={{
                          width: "2px",
                          flex: 1,
                          bgcolor: isDark ? "rgba(255,255,255,0.16)" : "#CBD5E1",
                          mt: 1,
                          mb: -2.25,
                        }}
                      />
                    )}
                  </Box>

                  {/* Entry Card */}
                  <Paper
                    variant="outlined"
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      p: { xs: 2.25, sm: 2.75 },
                      borderRadius: 2.5,
                      bgcolor: "background.paper",
                      borderColor: isLatest
                        ? isStatusChange
                          ? badgeBorder
                          : isDark
                          ? "rgba(255,255,255,0.2)"
                          : "#94A3B8"
                        : isDark
                        ? "rgba(255,255,255,0.12)"
                        : "#CBD5E1",
                      borderLeftWidth: 4,
                      borderLeftColor: isStatusChange
                        ? isDark
                          ? "#60A5FA"
                          : "#2563EB"
                        : isDark
                        ? "#94A3B8"
                        : "#475569",
                    }}
                  >
                    {/* Top row: Entry Type Badge + Latest Tag */}
                    <Box
                      sx={{
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 1,
                        mb: 1.75,
                      }}
                    >
                      <Box
                        sx={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 0.6,
                          px: 1.25,
                          py: 0.4,
                          borderRadius: 1.25,
                          fontSize: "0.8125rem",
                          fontWeight: 700,
                          letterSpacing: "0.01em",
                          bgcolor: badgeBg,
                          color: nodeColor,
                          border: "1px solid",
                          borderColor: badgeBorder,
                        }}
                      >
                        {isStatusChange ? "Status Change" : "General Comment"}
                      </Box>

                      {isLatest && (
                        <Box
                          sx={{
                            px: 1.1,
                            py: 0.35,
                            borderRadius: 1.25,
                            fontSize: "0.76rem",
                            fontWeight: 700,
                            letterSpacing: "0.03em",
                            textTransform: "uppercase",
                            bgcolor: isDark ? "rgba(16, 185, 129, 0.2)" : "#D1FAE5",
                            color: isDark ? "#6EE7B7" : "#065F46",
                          }}
                        >
                          Latest
                        </Box>
                      )}
                    </Box>

                    {/* Prominent Status Transition Row */}
                    {isStatusChange && (
                      <Box
                        sx={{
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 1,
                          mb: 2,
                          px: 1.75,
                          py: 1.25,
                          borderRadius: 2,
                          bgcolor: isDark ? "rgba(59, 130, 246, 0.08)" : "#F8FAFC",
                          border: "1px solid",
                          borderColor: isDark ? "rgba(59, 130, 246, 0.25)" : "#CBD5E1",
                        }}
                      >
                        {entry.old_status ? (
                          <>
                            <Chip
                              label={entry.old_status}
                              color={STATUS_COLORS[entry.old_status] || "default"}
                              variant="outlined"
                              sx={{ fontSize: "0.84rem", fontWeight: 600, height: 30 }}
                            />
                            <ArrowForwardIcon sx={{ fontSize: 19, color: primaryText }} />
                          </>
                        ) : (
                          <Typography
                            sx={{
                              color: secondaryText,
                              fontWeight: 600,
                              fontSize: "0.84rem",
                            }}
                          >
                            Initial Status:
                          </Typography>
                        )}
                        {entry.new_status && (
                          <Chip
                            label={entry.new_status}
                            color={STATUS_COLORS[entry.new_status] || "default"}
                            sx={{ fontSize: "0.84rem", fontWeight: 700, height: 30 }}
                          />
                        )}
                      </Box>
                    )}

                    {/* Primary Element: Readable Comment Text (15.5px) */}
                    <Typography
                      sx={{
                        fontSize: "0.975rem",
                        lineHeight: 1.65,
                        fontWeight: 500,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        overflowWrap: "anywhere",
                        color: primaryText,
                        mb: 2,
                      }}
                    >
                      {entry.comment}
                    </Typography>

                    <Divider sx={{ mb: 1.5 }} />

                    {/* Secondary Metadata: Clear, Readable Author & Timestamp (13.5px) */}
                    <Box
                      sx={{
                        display: "flex",
                        flexDirection: { xs: "column", sm: "row" },
                        alignItems: { xs: "flex-start", sm: "center" },
                        justifyContent: "space-between",
                        gap: { xs: 0.6, sm: 1.5 },
                        color: secondaryText,
                      }}
                    >
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                        <PersonIcon sx={{ fontSize: 17, flexShrink: 0 }} />
                        <Typography
                          sx={{ fontSize: "0.84375rem", fontWeight: 600, color: secondaryText }}
                          noWrap
                        >
                          {entry.changed_by}
                        </Typography>
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.65, flexShrink: 0 }}>
                        <TimeIcon sx={{ fontSize: 16 }} />
                        <Typography sx={{ fontSize: "0.84375rem", fontWeight: 500, color: secondaryText }}>
                          {formatIstDateTime(entry.changed_at)}
                        </Typography>
                      </Box>
                    </Box>
                  </Paper>
                </Box>
              );
            })}
          </Box>
        )}
      </Box>
    </Drawer>
  );
}

