import React, { useState } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Typography,
  Box,
  Alert,
  CircularProgress,
  Chip,
  Stack,
} from "@mui/material";
import {
  Lock as LockIcon,
  Timer as TimerIcon,
  CheckCircle as CheckCircleIcon,
} from "@mui/icons-material";
import {
  ActiveTelecallerCall,
  formatElapsedMinSec,
} from "../utils/telecallerCallLock";

interface CallOverrunLockDialogProps {
  open: boolean;
  activeCall: ActiveTelecallerCall | null;
  elapsedSeconds: number;
  onUnlock: (reason: string, elapsedMinutes: number) => Promise<void>;
}

export default function CallOverrunLockDialog({
  open,
  activeCall,
  elapsedSeconds,
  onUnlock,
}: CallOverrunLockDialogProps) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const elapsedMinutes = Math.max(
    activeCall?.overrunMinutes ?? Math.floor(elapsedSeconds / 60),
    15
  );
  const customerLabel = activeCall?.customerName
    ? `${activeCall.customerName}${activeCall.mobile ? ` (${activeCall.mobile})` : ""}`
    : "";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = reason.trim();
    if (trimmed.length < 5) {
      setError(
        `Please enter a clear reason (at least 5 characters) explaining why this call took ${elapsedMinutes} mins.`
      );
      return;
    }

    try {
      setSubmitting(true);
      await onUnlock(trimmed, elapsedMinutes);
      setReason("");
      setError(null);
    } catch (err: any) {
      setError(
        err?.response?.data?.detail ||
          err?.message ||
          "Failed to submit reason. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={(_event, _closeReason) => {
        // Website remains locked until a valid reason is submitted
      }}
      disableEscapeKeyDown
      maxWidth="sm"
      fullWidth
      sx={{ zIndex: 2000 }}
      slotProps={{
        backdrop: {
          sx: {
            backgroundColor: "rgba(15, 23, 42, 0.86)",
            backdropFilter: "blur(6px)",
          },
        },
      }}
      PaperProps={{
        sx: {
          borderRadius: 3,
          border: "2px solid",
          borderColor: "error.main",
          boxShadow: "0 20px 50px rgba(0,0,0,0.45)",
        },
      }}
    >
      <DialogTitle sx={{ pb: 1.5 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1.5}>
          <Stack direction="row" alignItems="center" spacing={1.5}>
            <Box
              sx={{
                width: 42,
                height: 42,
                borderRadius: 2,
                bgcolor: "error.main",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <LockIcon />
            </Box>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
                Website Locked — 15 Min Limit Exceeded
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Mandatory explanation required for telecallers
              </Typography>
            </Box>
          </Stack>
          <Chip
            icon={<TimerIcon sx={{ fontSize: 16 }} />}
            label={`${formatElapsedMinSec(elapsedSeconds)}`}
            color="error"
            size="small"
            sx={{ fontWeight: 700 }}
          />
        </Stack>
      </DialogTitle>

      <form onSubmit={handleSubmit}>
        <DialogContent dividers sx={{ pt: 2 }}>
          <Alert severity="error" sx={{ mb: 2.5, borderRadius: 2 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {customerLabel
                ? `Your call with ${customerLabel} has taken ${elapsedMinutes} mins (exceeding the 15-minute limit).`
                : `Your current call has taken ${elapsedMinutes} mins (exceeding the 15-minute limit).`}
            </Typography>
            <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>
              Please explain why it took {elapsedMinutes} mins before continuing to use the portal.
            </Typography>
          </Alert>

          {error && (
            <Alert severity="warning" sx={{ mb: 2, borderRadius: 2 }}>
              {error}
            </Alert>
          )}

          <TextField
            autoFocus
            required
            fullWidth
            multiline
            minRows={3}
            maxRows={6}
            label={`Reason why this call took ${elapsedMinutes} mins *`}
            placeholder={`Explain why the call lasted ${elapsedMinutes} mins (e.g., detailed product inquiry, customer network delay, multiple order items)...`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={submitting}
            sx={{ "& .MuiOutlinedInput-root": { borderRadius: 2 } }}
          />
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 2, justifyContent: "space-between" }}>
          <Typography variant="caption" color="text.secondary">
            Work hour cap remains max 15 mins per call.
          </Typography>
          <Button
            type="submit"
            variant="contained"
            color="error"
            disabled={submitting || reason.trim().length < 5}
            startIcon={
              submitting ? <CircularProgress size={16} color="inherit" /> : <CheckCircleIcon />
            }
            sx={{ borderRadius: 2, textTransform: "none", fontWeight: 700, px: 3 }}
          >
            {submitting ? "Submitting..." : "Submit Reason & Unlock"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
