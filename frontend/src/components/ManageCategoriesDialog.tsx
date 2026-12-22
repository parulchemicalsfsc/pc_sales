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
  useMediaQuery,
} from "@mui/material";
import {
  Add as AddIcon,
  Close as CloseIcon,
  Edit as EditIcon,
  Check as CheckIcon,
  Category as CategoryIcon,
  Refresh as RefreshIcon,
  WarningAmber as WarningIcon,
} from "@mui/icons-material";
import { useAuth } from "../contexts/AuthContext";
import { PERMISSIONS } from "../config/permissions";
import {
  recruitmentService,
  RecruitmentCategory,
} from "../services/recruitmentService";

export interface CategoryChangeEvent {
  action: "create" | "rename" | "update" | "delete";
  categoryId: number;
  categoryName: string;
  updatedLeadsCount?: number;
}

interface ManageCategoriesDialogProps {
  open: boolean;
  onClose: () => void;
  onCategoriesChanged: (event: CategoryChangeEvent) => void;
  onNotify?: (message: string, severity: "success" | "error" | "info") => void;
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

export default function ManageCategoriesDialog({
  open,
  onClose,
  onCategoriesChanged,
  onNotify,
}: ManageCategoriesDialogProps) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const { permissions, permissionsLoaded } = useAuth();

  // Strictly permission-based (no role-name checks, no localStorage fallback)
  const canManageCategories =
    permissionsLoaded && permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_CATEGORIES);

  const [categories, setCategories] = useState<RecruitmentCategory[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add Field form state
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
  const [deleteTarget, setDeleteTarget] = useState<RecruitmentCategory | null>(null);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadCategories = useCallback(async () => {
    if (!canManageCategories) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await recruitmentService.getCategories(true, true);
      if (isMountedRef.current) {
        setCategories(data);
      }
    } catch (err: any) {
      if (isMountedRef.current) {
        setErrorMsg(extractApiError(err, "Failed to load recruitment categories."));
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [canManageCategories]);

  useEffect(() => {
    if (open && canManageCategories) {
      setErrorMsg(null);
      setShowAddForm(false);
      setNewName("");
      setNewDescription("");
      setNewNameError(null);
      setEditingId(null);
      setEditNameError(null);
      setDeleteTarget(null);
      setDeleteError(null);
      loadCategories();
    }
  }, [open, canManageCategories, loadCategories]);

  const busy = creating || savingEdit || deleting;

  // ── Add Category Handlers ──────────────────────────────────────────────────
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

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newName.trim();
    if (!trimmedName) {
      setNewNameError("Category name is required.");
      return;
    }

    setCreating(true);
    setNewNameError(null);
    setErrorMsg(null);

    try {
      const created = await recruitmentService.createCategory({
        name: trimmedName,
        description: newDescription.trim() || null,
      });
      if (!isMountedRef.current) return;

      const label = created.name || created.category_name;
      setNewName("");
      setNewDescription("");
      setShowAddForm(false);
      onNotify?.(`Category "${label}" added successfully.`, "success");
      await loadCategories();
      onCategoriesChanged({
        action: "create",
        categoryId: created.category_id,
        categoryName: label,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = extractApiError(err, "Failed to add recruitment category.");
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

  // ── Edit / Rename Handlers ─────────────────────────────────────────────────
  const handleStartEdit = (cat: RecruitmentCategory) => {
    setErrorMsg(null);
    setEditNameError(null);
    setShowAddForm(false);
    setEditingId(cat.category_id);
    setEditName(cat.name || cat.category_name || "");
    setEditDescription(cat.description || "");
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditName("");
    setEditDescription("");
    setEditNameError(null);
  };

  const handleSaveEdit = async (cat: RecruitmentCategory) => {
    const trimmedName = editName.trim();
    if (!trimmedName) {
      setEditNameError("Category name cannot be empty.");
      return;
    }

    const originalName = (cat.name || cat.category_name || "").trim();
    const originalDesc = (cat.description || "").trim();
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
      const updated = await recruitmentService.updateCategory(cat.category_id, payload);
      if (!isMountedRef.current) return;

      const label = updated.name || updated.category_name;
      handleCancelEdit();

      const syncedCount = updated.updated_leads_count;
      const msg =
        nameChanged && typeof syncedCount === "number" && syncedCount > 0
          ? `Category renamed to "${label}" (${syncedCount} candidate record(s) updated).`
          : nameChanged
          ? `Category renamed to "${label}".`
          : `Category "${label}" updated successfully.`;

      onNotify?.(msg, "success");
      await loadCategories();
      onCategoriesChanged({
        action: nameChanged ? "rename" : "update",
        categoryId: updated.category_id,
        categoryName: label,
        updatedLeadsCount: syncedCount,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = extractApiError(err, "Failed to update recruitment category.");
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

  // ── Delete Handlers ────────────────────────────────────────────────────────
  const handleOpenDeleteConfirm = (cat: RecruitmentCategory) => {
    setDeleteError(null);
    setErrorMsg(null);
    setDeleteTarget(cat);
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
      const resp = await recruitmentService.deleteCategory(deleteTarget.category_id);
      if (!isMountedRef.current) return;

      const deletedName = resp.name || deleteTarget.name || deleteTarget.category_name;
      const deletedId = deleteTarget.category_id;
      setDeleteTarget(null);
      setDeleteError(null);
      onNotify?.(`Category "${deletedName}" deleted successfully.`, "success");
      await loadCategories();
      onCategoriesChanged({
        action: "delete",
        categoryId: deletedId,
        categoryName: deletedName,
      });
    } catch (err: any) {
      if (!isMountedRef.current) return;
      const msg = extractApiError(err, "Failed to delete recruitment category.");
      setDeleteError(msg);
      setErrorMsg(msg);
    } finally {
      if (isMountedRef.current) {
        setDeleting(false);
      }
    }
  };

  if (!canManageCategories) {
    return null;
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={() => !busy && onClose()}
        maxWidth="md"
        fullWidth
        fullScreen={isMobile}
      >
        <DialogTitle sx={{ pb: 1.5 }}>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
              <Box
                sx={{
                  width: 38,
                  height: 38,
                  borderRadius: 1.5,
                  bgcolor: "primary.main",
                  color: "white",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <CategoryIcon fontSize="small" />
              </Box>
              <Box>
                <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
                  Manage Recruitment Categories
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Add, rename, or remove recruitment categories. Renaming updates linked candidates automatically; categories with assigned candidates cannot be deleted.
                </Typography>
              </Box>
            </Box>
            <IconButton onClick={onClose} size="small" disabled={busy} aria-label="Close">
              <CloseIcon />
            </IconButton>
          </Box>
        </DialogTitle>

        <DialogContent dividers sx={{ p: { xs: 2, sm: 3 } }}>
          {/* Action bar */}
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
                ? "Loading categories..."
                : `${categories.length} ${categories.length === 1 ? "category" : "categories"}`}
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <Tooltip title="Refresh Categories">
                <span>
                  <IconButton
                    size="small"
                    onClick={loadCategories}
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
                {showAddForm ? "Cancel" : "Add Field"}
              </Button>
            </Box>
          </Box>

          {/* Error Banner */}
          {errorMsg && (
            <Alert
              severity="error"
              sx={{ mb: 2, borderRadius: 2 }}
              onClose={() => setErrorMsg(null)}
              action={
                categories.length === 0 ? (
                  <Button color="inherit" size="small" onClick={loadCategories}>
                    Retry
                  </Button>
                ) : undefined
              }
            >
              {errorMsg}
            </Alert>
          )}

          {/* Add Field Form */}
          <Collapse in={showAddForm} unmountOnExit>
            <Paper
              component="form"
              onSubmit={handleCreateCategory}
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
                Add New Recruitment Category
              </Typography>
              <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
                <TextField
                  autoFocus
                  fullWidth
                  required
                  size="small"
                  label="Category Name"
                  placeholder="e.g. Territory Sales Manager"
                  value={newName}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    if (newNameError) setNewNameError(null);
                  }}
                  error={Boolean(newNameError)}
                  helperText={newNameError || "Leading/trailing spaces are trimmed. Duplicate names are not allowed."}
                  disabled={creating}
                />
                <TextField
                  fullWidth
                  multiline
                  rows={2}
                  size="small"
                  label="Description (Optional)"
                  placeholder="Brief description of the role or department"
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
                    {creating ? "Adding..." : "Save Category"}
                  </Button>
                </Box>
              </Box>
            </Paper>
          </Collapse>

          {/* Categories Table */}
          {loading && categories.length === 0 ? (
            <Box sx={{ py: 6, display: "flex", justifyContent: "center" }}>
              <CircularProgress size={32} />
            </Box>
          ) : categories.length === 0 ? (
            <Paper variant="outlined" sx={{ py: 6, px: 2, textAlign: "center", borderRadius: 2 }}>
              <CategoryIcon sx={{ fontSize: 44, color: "text.disabled", mb: 1 }} />
              <Typography variant="body1" sx={{ fontWeight: 600 }}>
                No recruitment categories found
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                Click &ldquo;Add Field&rdquo; to create your first recruitment category.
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
                    <TableCell sx={{ fontWeight: 700, minWidth: 190 }}>Category Name</TableCell>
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
                  {categories.map((cat) => {
                    const isEditing = editingId === cat.category_id;
                    const displayName = cat.name || cat.category_name;
                    const count = typeof cat.candidate_count === "number" ? cat.candidate_count : undefined;

                    return (
                      <TableRow key={cat.category_id} hover={!isEditing}>
                        <TableCell sx={{ verticalAlign: isEditing ? "top" : "middle", pt: isEditing ? 1.5 : undefined }}>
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
                                  handleSaveEdit(cat);
                                } else if (e.key === "Escape") {
                                  handleCancelEdit();
                                }
                              }}
                            />
                          ) : (
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>
                              {displayName}
                            </Typography>
                          )}
                        </TableCell>

                        <TableCell sx={{ verticalAlign: isEditing ? "top" : "middle", pt: isEditing ? 1.5 : undefined }}>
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
                              {cat.description || "—"}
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
                            label={cat.is_active ? "Active" : "Inactive"}
                            size="small"
                            color={cat.is_active ? "success" : "default"}
                            variant={cat.is_active ? "filled" : "outlined"}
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
                                    onClick={() => handleSaveEdit(cat)}
                                    disabled={savingEdit}
                                    aria-label={`Save ${displayName}`}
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
                              <Tooltip title="Rename / Edit Category">
                                <span>
                                  <IconButton
                                    size="small"
                                    color="primary"
                                    onClick={() => handleStartEdit(cat)}
                                    disabled={busy}
                                    aria-label={`Edit ${displayName}`}
                                  >
                                    <EditIcon fontSize="small" />
                                  </IconButton>
                                </span>
                              </Tooltip>
                              <Tooltip title="Delete Category">
                                <span>
                                  <IconButton
                                    size="small"
                                    color="error"
                                    onClick={() => handleOpenDeleteConfirm(cat)}
                                    disabled={busy}
                                    aria-label={`Delete ${displayName}`}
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
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button
            onClick={onClose}
            color="inherit"
            disabled={busy}
            sx={{ textTransform: "none" }}
          >
            Close
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onClose={handleCloseDeleteConfirm}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, fontWeight: 700 }}>
          <WarningIcon color="error" />
          Delete Category
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 1.5 }}>
            Are you sure you want to permanently delete the category{" "}
            <strong>{deleteTarget?.name || deleteTarget?.category_name}</strong>?
          </Typography>

          {typeof deleteTarget?.candidate_count === "number" &&
            deleteTarget.candidate_count > 0 && (
              <Alert severity="warning" sx={{ mb: 1.5, borderRadius: 2 }}>
                This category currently has{" "}
                <strong>{deleteTarget.candidate_count}</strong> assigned candidate(s).
                Deletion will be blocked until those candidates are reassigned.
                Existing candidate records will not be modified or deleted.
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

