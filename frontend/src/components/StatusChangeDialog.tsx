import React, { useState, useEffect } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Button,
  Typography,
  TextField,
  Chip,
  Alert,
  CircularProgress,
  IconButton,
} from "@mui/material";
import {
  ArrowForward as ArrowForwardIcon,
  Close as CloseIcon,
  Check as CheckIcon,
  SwapHoriz as SwapHorizIcon,
} from "@mui/icons-material";
import {
  recruitmentService,
  RecruitmentLead,
  RecruitmentStatus,
  STATUS_COLORS,
} from "../services/recruitmentService";

interface StatusChangeDialogProps {
  open: boolean;
  lead: RecruitmentLead | null;
  newStatus: RecruitmentStatus | null;
  onClose: () => void;
  onSuccess: (updatedLead: RecruitmentLead, changed: boolean) => void;
}

export default function StatusChangeDialog({
  open,
  lead,
  newStatus,
  onClose,
  onSuccess,
}: StatusChangeDialogProps) {
  const [comment, setComment] = useState<string>("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (open) {
      setComment("");
      setCommentError(null);
      setApiError(null);
      setSubmitting(false);
    }
  }, [open, lead?.lead_id, newStatus]);

  const handleClose = () => {
    if (submitting) return;
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lead || !newStatus || submitting) return;

    const trimmed = comment.trim();
    if (!trimmed) {
      setCommentError("Please enter a comment explaining this status change.");
      return;
    }

    setSubmitting(true);
    setCommentError(null);
    setApiError(null);

    try {
      const resp = await recruitmentService.updateStatus(
        lead.lead_id,
        newStatus,
        trimmed
      );
      onSuccess(resp.lead, resp.changed);
      onClose();
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      const msg =
        typeof detail === "string" && detail.trim()
          ? detail
          : err?.message || "Failed to update candidate status.";
      if (err?.response?.status === 422) {
        setCommentError(msg);
      }
      setApiError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (!lead || !newStatus) return null;

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <Box component="form" onSubmit={handleSubmit}>
        <DialogTitle sx={{ pb: 1 }}>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <SwapHorizIcon color="primary" />
              <Typography variant="h6" sx={{ fontWeight: 700 }}>
                Confirm Status Change
              </Typography>
            </Box>
            <IconButton onClick={handleClose} size="small" disabled={submitting} aria-label="Close">
              <CloseIcon />
            </IconButton>
          </Box>
        </DialogTitle>

        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Updating status for <strong>{lead.candidate_name}</strong> ({lead.lead_code}):
          </Typography>

          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 1.5,
              p: 1.5,
              mb: 2,
              borderRadius: 2,
              bgcolor: "action.hover",
            }}
          >
            <Chip
              label={lead.status}
              color={STATUS_COLORS[lead.status] || "default"}
              size="small"
              sx={{ fontWeight: 600 }}
            />
            <ArrowForwardIcon fontSize="small" color="action" />
            <Chip
              label={newStatus}
              color={STATUS_COLORS[newStatus] || "default"}
              size="small"
              sx={{ fontWeight: 600 }}
            />
          </Box>

          {apiError && (
            <Alert severity="error" sx={{ mb: 2, borderRadius: 2 }}>
              {apiError}
            </Alert>
          )}

          <TextField
            autoFocus
            fullWidth
            required
            multiline
            rows={3}
            size="small"
            label="Comment (Required)"
            placeholder="Explain why the candidate status is being changed..."
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
              if (commentError) setCommentError(null);
            }}
            error={Boolean(commentError)}
            helperText={commentError || "Recorded permanently in the candidate's status history."}
            disabled={submitting}
          />
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button
            type="button"
            color="inherit"
            onClick={handleClose}
            disabled={submitting}
            sx={{ textTransform: "none" }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="contained"
            color="primary"
            disabled={submitting}
            startIcon={submitting ? <CircularProgress size={14} color="inherit" /> : <CheckIcon />}
            sx={{ textTransform: "none", fontWeight: 600, borderRadius: 1.5 }}
          >
            {submitting ? "Saving..." : "Confirm & Save"}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

