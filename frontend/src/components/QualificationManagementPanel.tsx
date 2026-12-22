import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Button,
  Typography,
  TextField,
  IconButton,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Chip,
  Alert,
  CircularProgress,
  Tooltip,
  Collapse,
  useTheme,
} from "@mui/material";
import {
  Add as AddIcon,
  Close as CloseIcon,
  Edit as EditIcon,
  Check as CheckIcon,
  School as SchoolIcon,
  Refresh as RefreshIcon,
  WarningAmber as WarningIcon,
} from "@mui/icons-material";
import { useAuth } from "../contexts/AuthContext";
import { PERMISSIONS } from "../config/permissions";
import {
  recruitmentService,
  RecruitmentQualification,
} from "../services/recruitmentService";

export interface QualificationChangeEvent {
  action: "create" | "rename" | "update" | "delete";
  qualificationId: number;
  oldName?: string;
  qualificationName: string;
  updatedLeadsCount?: number;
}

interface QualificationManagementPanelProps {
  active: boolean;
  onQualificationsChanged: (event: QualificationChangeEvent) => void;
  onNotify?: (message: string, severity: "success" | "error" | "info") => void;
  onBusyChange?: (busy: boolean) => void;
}

function extractApiError(err: any, fallback: string): string {
  const detail = err?.response?.data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (detail && typeof detail === "object" && typeof detail.message === "string") {
    return detail.message;
  }
  if (typeof err?.message === "string" && err.message.trim()) return err.message;
  return fallback;
}

export default function QualificationManagementPanel({
  active,
  onQualificationsChanged,
  onNotify,
  onBusyChange,
}: QualificationManagementPanelProps) {
  const theme = useTheme();
  const { permissions, permissionsLoaded } = useAuth();

  // Strictly permission-based (no role-name checks, no localStorage fallback)
  const canManageQualifications =
    permissionsLoaded &&
    permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_QUALIFICATIONS);

  const [qualifications, setQualifications] = useState<RecruitmentQualification[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add form state
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [newName, setNewName] = useState<string>("");
  const [newDescription, setNewDescription] = useState<string>("");
  const [newNameError, setNewNameError] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);

  // Inline Edit / Rename state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState<string>("");
  const [editDescription, setEditDescription] = useState<string>("");
  const [editNameError, setEditNameError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<RecruitmentQualification | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const busy = creating || savingEdit || deleting;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const loadQualifications = useCallback(async () => {
    if (!canManageQualifications) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await recruitmentService.getQualifications(true, true);
      if (isMountedRef.current) {
        setQualifications(data);
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setErrorMsg(
          extractApiError(err, "Failed to load recruitment qualification options.")
        );
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [canManageQualifications]);

  useEffect(() => {
    if (active && canManageQualifications) {
      setErrorMsg(null);
      setShowAddForm(false);
      setNewName("");
      setNewDescription("");
      setNewNameError(null);
      setEditingId(null);
      setEditNameError(null);
      setDeleteTarget(null);
      setDeleteError(null);
      loadQualifications();
    }
  }, [active, canManageQualifications, loadQualifications]);

  const handleToggleAddForm = () => {
    setErrorMsg(null);
    setNewNameError(null);
    setEditingId(null);
    setEditNameError(null);
    setShowAddForm((prev) => {
      const next = !prev;
      if (!next) {
        setNewName("");
        setNewDescription("");
      }
      return next;
    });
  };

  const handleCreateQualification = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newName.trim();
    if (!trimmedName) {
      setNewNameError("Qualification name is required.");
      return;
    }

    setCreating(true);
    setNewNameError(null);
    setErrorMsg(null);

    try {
      const created = await recruitmentService.createQualification({
        name: trimmedName,
        description: newDescription.trim() || null,
      });
      if (!isMountedRef.current) return;

      setNewName("");
      setNewDescription("");
      setShowAddForm(false);
      onNotify?.(`Qualification "${created.name}" added successfully.`, "success");
      await loadQualifications();
      onQualificationsChanged({
        action: "create",
        qualificationId: created.qualification_id,
        qualificationName: created.name,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = extractApiError(err, "Failed to add qualification option.");
      const status = err?.response?.status;
      if (status === 409 || status === 422) {
        setNewNameError(msg);
      }
      setErrorMsg(msg);
    } finally {
      if (isMountedRef.current) {
        setCreating(false);
      }
    }
  };

  const handleStartEdit = (q: RecruitmentQualification) => {
    setErrorMsg(null);
    setEditNameError(null);
    setShowAddForm(false);
    setEditingId(q.qualification_id);
    setEditName(q.name || "");
    setEditDescription(q.description || "");
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditName("");
    setEditDescription("");
    setEditNameError(null);
  };

  const handleSaveEdit = async (q: RecruitmentQualification) => {
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setEditNameError("Qualification name cannot be empty.");
      return;
    }

    const originalName = (q.name || "").trim();
    const originalDesc = (q.description || "").trim();
    const trimmedDesc = editDescription.trim();

    const nameChanged = trimmedName !== originalName;
    const descChanged = trimmedDesc !== originalDesc;

    if (!nameChanged && !descChanged) {
      handleCancelEdit();
      return;
    }

    const payload: { name?: string; description?: string | null } = {};
    if (nameChanged) payload.name = trimmedName;
    if (descChanged) payload.description = trimmedDesc || null;

    setSavingEdit(true);
    setEditNameError(null);
    setErrorMsg(null);

    try {
      const updated = await recruitmentService.updateQualification(
        q.qualification_id,
        payload
      );
      if (!isMountedRef.current) return;

      handleCancelEdit();

      const syncedCount = updated.updated_leads_count;
      const msg =
        nameChanged && typeof syncedCount === "number" && syncedCount > 0
          ? `Qualification renamed to "${updated.name}" (${syncedCount} candidate record(s) updated).`
          : nameChanged
          ? `Qualification renamed to "${updated.name}".`
          : `Qualification "${updated.name}" updated successfully.`;

      onNotify?.(msg, "success");
      await loadQualifications();
      onQualificationsChanged({
        action: nameChanged ? "rename" : "update",
        qualificationId: updated.qualification_id,
        oldName: originalName,
        qualificationName: updated.name,
        updatedLeadsCount: syncedCount,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = extractApiError(err, "Failed to update qualification option.");
      const status = err?.response?.status;
      if (status === 409 || status === 422) {
        setEditNameError(msg);
      }
      setErrorMsg(msg);
    } finally {
      if (isMountedRef.current) {
        setSavingEdit(false);
      }
    }
  };

  const handleOpenDeleteConfirm = (q: RecruitmentQualification) => {
    setDeleteError(null);
    setErrorMsg(null);
    setDeleteTarget(q);
  };

  const handleCloseDeleteConfirm = () => {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    setErrorMsg(null);

    try {
      const resp = await recruitmentService.deleteQualification(
        deleteTarget.qualification_id
      );
      if (!isMountedRef.current) return;

      const deletedName = resp.name || deleteTarget.name;
      const deletedId = deleteTarget.qualification_id;
      setDeleteTarget(null);
      setDeleteError(null);
      onNotify?.(`Qualification "${deletedName}" deleted successfully.`, "success");
      await loadQualifications();
      onQualificationsChanged({
        action: "delete",
        qualificationId: deletedId,
        qualificationName: deletedName,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = extractApiError(err, "Failed to delete qualification option.");
      setDeleteError(msg);
      setErrorMsg(msg);
    } finally {
      if (isMountedRef.current) {
        setDeleting(false);
      }
    }
  };

  if (!canManageQualifications) {
    return null;
  }

  return (
    <>
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 1.5,
          mb: 2,
        }}
      >
        <Typography variant="subtitle2" color="text.secondary">
          {loading
            ? "Loading qualifications..."
            : `${qualifications.length} ${
                qualifications.length === 1 ? "qualification" : "qualifications"
              }`}
        </Typography>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Tooltip title="Refresh Qualifications">
            <span>
              <IconButton
                size="small"
                onClick={loadQualifications}
                disabled={loading || busy}
                sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
              >
                <RefreshIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Button
            variant={showAddForm ? "outlined" : "contained"}
            color="primary"
            size="small"
            startIcon={showAddForm ? <CloseIcon /> : <AddIcon />}
            onClick={handleToggleAddForm}
            disabled={busy}
            sx={{ textTransform: "none", fontWeight: 600, borderRadius: 1.5, px: 2 }}
          >
            {showAddForm ? "Cancel" : "Add Qualification"}
          </Button>
        </Box>
      </Box>

      {errorMsg && (
        <Alert
          severity="error"
          sx={{ mb: 2, borderRadius: 2 }}
          onClose={() => setErrorMsg(null)}
          action={
            qualifications.length === 0 ? (
              <Button color="inherit" size="small" onClick={loadQualifications}>
                Retry
              </Button>
            ) : undefined
          }
        >
          {errorMsg}
        </Alert>
      )}

      <Collapse in={showAddForm} unmountOnExit>
        <Paper
          component="form"
          onSubmit={handleCreateQualification}
          variant="outlined"
          sx={{
            p: 2,
            mb: 2.5,
            borderRadius: 2,
            bgcolor:
              theme.palette.mode === "dark"
                ? "rgba(255, 255, 255, 0.03)"
                : "rgba(37, 99, 235, 0.03)",
            borderColor: "primary.main",
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5, color: "primary.main" }}>
            Add New Qualification Option
          </Typography>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
            <TextField
              autoFocus
              fullWidth
              required
              size="small"
              label="Qualification Name"
              placeholder="e.g. Ph.D. Chemistry"
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                if (newNameError) setNewNameError(null);
              }}
              error={Boolean(newNameError)}
              helperText={
                newNameError ||
                "Leading/trailing spaces are trimmed. Duplicate names are not allowed."
              }
              disabled={creating}
            />
            <TextField
              fullWidth
              multiline
              rows={2}
              size="small"
              label="Description (Optional)"
              placeholder="Optional note about this qualification"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              disabled={creating}
            />
            <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 1 }}>
              <Button
                type="button"
                size="small"
                color="inherit"
                onClick={handleToggleAddForm}
                disabled={creating}
                sx={{ textTransform: "none" }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="contained"
                size="small"
                disabled={creating}
                startIcon={creating ? <CircularProgress size={14} color="inherit" /> : <CheckIcon />}
                sx={{ textTransform: "none", fontWeight: 600, borderRadius: 1.5 }}
              >
                {creating ? "Adding..." : "Save Qualification"}
              </Button>
            </Box>
          </Box>
        </Paper>
      </Collapse>

      {loading && qualifications.length === 0 ? (
        <Box sx={{ py: 6, display: "flex", justifyContent: "center" }}>
          <CircularProgress size={32} />
        </Box>
      ) : qualifications.length === 0 ? (
        <Paper variant="outlined" sx={{ py: 6, px: 2, textAlign: "center", borderRadius: 2 }}>
          <SchoolIcon sx={{ fontSize: 44, color: "text.disabled", mb: 1 }} />
          <Typography variant="body1" sx={{ fontWeight: 600 }}>
            No qualification options found
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Click &ldquo;Add Qualification&rdquo; to create your first option.
          </Typography>
        </Paper>
      ) : (
        <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: 2 }}>
          <Table size="small">
            <TableHead>
              <TableRow
                sx={{
                  bgcolor:
                    theme.palette.mode === "dark"
                      ? "rgba(255, 255, 255, 0.05)"
                      : "rgba(0, 0, 0, 0.02)",
                }}
              >
                <TableCell sx={{ fontWeight: 700, minWidth: 190 }}>Qualification</TableCell>
                <TableCell sx={{ fontWeight: 700 }}>Description</TableCell>
                <TableCell sx={{ fontWeight: 700, width: 105 }} align="center">
                  Candidates
                </TableCell>
                <TableCell sx={{ fontWeight: 700, width: 95 }} align="center">
                  Status
                </TableCell>
                <TableCell sx={{ fontWeight: 700, width: 110 }} align="center">
                  Actions
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {qualifications.map((q) => {
                const isEditing = editingId === q.qualification_id;
                const count =
                  typeof q.candidate_count === "number" ? q.candidate_count : undefined;

                return (
                  <TableRow key={q.qualification_id} hover={!isEditing}>
                    <TableCell
                      sx={{
                        verticalAlign: isEditing ? "top" : "middle",
                        pt: isEditing ? 1.5 : undefined,
                      }}
                    >
                      {isEditing ? (
                        <TextField
                          autoFocus
                          fullWidth
                          size="small"
                          label="Name"
                          value={editName}
                          onChange={(e) => {
                            setEditName(e.target.value);
                            if (editNameError) setEditNameError(null);
                          }}
                          error={Boolean(editNameError)}
                          helperText={editNameError}
                          disabled={savingEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleSaveEdit(q);
                            } else if (e.key === "Escape") {
                              handleCancelEdit();
                            }
                          }}
                        />
                      ) : (
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {q.name}
                        </Typography>
                      )}
                    </TableCell>

                    <TableCell
                      sx={{
                        verticalAlign: isEditing ? "top" : "middle",
                        pt: isEditing ? 1.5 : undefined,
                      }}
                    >
                      {isEditing ? (
                        <TextField
                          fullWidth
                          multiline
                          maxRows={3}
                          size="small"
                          label="Description"
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          disabled={savingEdit}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") handleCancelEdit();
                          }}
                        />
                      ) : (
                        <Typography variant="body2" color="text.secondary">
                          {q.description || "—"}
                        </Typography>
                      )}
                    </TableCell>

                    <TableCell align="center">
                      {count !== undefined ? (
                        <Chip
                          label={count}
                          size="small"
                          color={count > 0 ? "primary" : "default"}
                          variant="outlined"
                          sx={{ fontWeight: 600, minWidth: 34 }}
                        />
                      ) : (
                        "—"
                      )}
                    </TableCell>

                    <TableCell align="center">
                      <Chip
                        label={q.is_active ? "Active" : "Inactive"}
                        size="small"
                        color={q.is_active ? "success" : "default"}
                        variant={q.is_active ? "filled" : "outlined"}
                        sx={{ fontSize: "0.72rem", fontWeight: 600 }}
                      />
                    </TableCell>

                    <TableCell align="center">
                      {isEditing ? (
                        <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
                          <Tooltip title="Save">
                            <span>
                              <IconButton
                                size="small"
                                color="primary"
                                onClick={() => handleSaveEdit(q)}
                                disabled={savingEdit}
                                aria-label={`Save ${q.name}`}
                              >
                                {savingEdit ? (
                                  <CircularProgress size={16} />
                                ) : (
                                  <CheckIcon fontSize="small" />
                                )}
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title="Cancel">
                            <span>
                              <IconButton
                                size="small"
                                color="inherit"
                                onClick={handleCancelEdit}
                                disabled={savingEdit}
                                aria-label="Cancel edit"
                              >
                                <CloseIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        </Box>
                      ) : (
                        <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
                          <Tooltip title="Rename / Edit Qualification">
                            <span>
                              <IconButton
                                size="small"
                                color="primary"
                                onClick={() => handleStartEdit(q)}
                                disabled={busy}
                                aria-label={`Edit ${q.name}`}
                              >
                                <EditIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title="Delete Qualification">
                            <span>
                              <IconButton
                                size="small"
                                color="error"
                                onClick={() => handleOpenDeleteConfirm(q)}
                                disabled={busy}
                                aria-label={`Delete ${q.name}`}
                              >
                                <CloseIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        </Box>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      <Dialog
        open={Boolean(deleteTarget)}
        onClose={handleCloseDeleteConfirm}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, fontWeight: 700 }}>
          <WarningIcon color="error" />
          Delete Qualification
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1.5 }}>
            Are you sure you want to permanently delete the qualification{" "}
            <strong>{deleteTarget?.name}</strong>?
          </Typography>

          {typeof deleteTarget?.candidate_count === "number" &&
            deleteTarget.candidate_count > 0 && (
              <Alert severity="warning" sx={{ mb: 1.5, borderRadius: 2 }}>
                This qualification is currently used by{" "}
                <strong>{deleteTarget.candidate_count}</strong> candidate(s). Deletion
                will be blocked until those candidates are updated. Existing candidate
                records will not be modified or deleted.
              </Alert>
            )}

          {deleteError && (
            <Alert severity="error" sx={{ borderRadius: 2 }}>
              {deleteError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button
            onClick={handleCloseDeleteConfirm}
            color="inherit"
            disabled={deleting}
            sx={{ textTransform: "none" }}
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirmDelete}
            variant="contained"
            color="error"
            disabled={deleting}
            startIcon={deleting ? <CircularProgress size={14} color="inherit" /> : undefined}
            sx={{ textTransform: "none", fontWeight: 600 }}
          >
            {deleting ? "Deleting..." : "Delete"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

