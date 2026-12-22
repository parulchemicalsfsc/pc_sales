import React, { useState } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Button,
  Typography,
  IconButton,
  useTheme,
  useMediaQuery,
} from "@mui/material";
import {
  Close as CloseIcon,
  Category as CategoryIcon,
} from "@mui/icons-material";
import { useAuth } from "../contexts/AuthContext";
import { PERMISSIONS } from "../config/permissions";
import CategoryManagementPanel, {
  CategoryChangeEvent,
} from "./CategoryManagementPanel";

export type { CategoryChangeEvent };

interface ManageCategoriesDialogProps {
  open: boolean;
  onClose: () => void;
  onCategoriesChanged: (event: CategoryChangeEvent) => void;
  onNotify?: (message: string, severity: "success" | "error" | "info") => void;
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
  const [busy, setBusy] = useState(false);

  const canManageCategories =
    permissionsLoaded && permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_CATEGORIES);

  if (!canManageCategories) {
    return null;
  }

  return (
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
        <CategoryManagementPanel
          active={open}
          onCategoriesChanged={onCategoriesChanged}
          onNotify={onNotify}
          onBusyChange={setBusy}
        />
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
  );
}
