import React, { useState, useEffect } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Button,
  Typography,
  IconButton,
  Tabs,
  Tab,
  Tooltip,
  useTheme,
  useMediaQuery,
} from "@mui/material";
import {
  Close as CloseIcon,
  Settings as SettingsIcon,
  Category as CategoryIcon,
  School as SchoolIcon,
} from "@mui/icons-material";
import { useAuth } from "../contexts/AuthContext";
import { PERMISSIONS } from "../config/permissions";
import CategoryManagementPanel, {
  CategoryChangeEvent,
} from "./CategoryManagementPanel";
import QualificationManagementPanel, {
  QualificationChangeEvent,
} from "./QualificationManagementPanel";

export type { CategoryChangeEvent, QualificationChangeEvent };

type SettingsTabKey = "categories" | "qualifications";

interface RecruitmentSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onCategoriesChanged: (event: CategoryChangeEvent) => void;
  onQualificationsChanged: (event: QualificationChangeEvent) => void;
  onNotify?: (message: string, severity: "success" | "error" | "info") => void;
}

export default function RecruitmentSettingsDialog({
  open,
  onClose,
  onCategoriesChanged,
  onQualificationsChanged,
  onNotify,
}: RecruitmentSettingsDialogProps) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const { permissions, permissionsLoaded } = useAuth();

  // Strictly permission-based (no hardcoded role bypasses, no localStorage fallback)
  const canManageCategories =
    permissionsLoaded && permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_CATEGORIES);
  const canManageQualifications =
    permissionsLoaded &&
    permissions.has(PERMISSIONS.MANAGE_RECRUITMENT_QUALIFICATIONS);

  const availableTabs: SettingsTabKey[] = [];
  if (canManageCategories) availableTabs.push("categories");
  if (canManageQualifications) availableTabs.push("qualifications");

  const [activeTab, setActiveTab] = useState<SettingsTabKey>(
    availableTabs[0] ?? "categories"
  );
  const [catBusy, setCatBusy] = useState(false);
  const [qualBusy, setQualBusy] = useState(false);
  const busy = catBusy || qualBusy;

  useEffect(() => {
    if (open && availableTabs.length > 0 && !availableTabs.includes(activeTab)) {
      setActiveTab(availableTabs[0]);
    }
  }, [open, availableTabs.join(","), activeTab]);

  if (availableTabs.length === 0) {
    return null;
  }

  const currentTab: SettingsTabKey = availableTabs.includes(activeTab)
    ? activeTab
    : availableTabs[0];

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      maxWidth="md"
      fullWidth
      fullScreen={isMobile}
    >
      <DialogTitle sx={{ pb: 1 }}>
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
              <SettingsIcon fontSize="small" />
            </Box>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
                Recruitment Settings
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Manage configurable options used across the Recruitment module.
              </Typography>
            </Box>
          </Box>
          <IconButton onClick={onClose} size="small" disabled={busy} aria-label="Close">
            <CloseIcon />
          </IconButton>
        </Box>
      </DialogTitle>

      <Box sx={{ borderBottom: 1, borderColor: "divider", px: { xs: 1.5, sm: 3 } }}>
        <Tabs
          value={currentTab}
          onChange={(_, val: SettingsTabKey) => !busy && setActiveTab(val)}
          variant={isMobile ? "scrollable" : "standard"}
          scrollButtons="auto"
        >
          {canManageCategories && (
            <Tab
              value="categories"
              icon={<CategoryIcon fontSize="small" />}
              iconPosition="start"
              disabled={busy && currentTab !== "categories"}
              label={
                <Tooltip title="Add, edit, or manage recruitment categories.">
                  <span>Category Management</span>
                </Tooltip>
              }
              sx={{ textTransform: "none", fontWeight: 600, minHeight: 48 }}
            />
          )}
          {canManageQualifications && (
            <Tab
              value="qualifications"
              icon={<SchoolIcon fontSize="small" />}
              iconPosition="start"
              disabled={busy && currentTab !== "qualifications"}
              label={
                <Tooltip title="Manage qualification options available in candidate forms.">
                  <span>Highest Qualification</span>
                </Tooltip>
              }
              sx={{ textTransform: "none", fontWeight: 600, minHeight: 48 }}
            />
          )}
        </Tabs>
      </Box>

      <DialogContent dividers sx={{ p: { xs: 2, sm: 3 } }}>
        {currentTab === "categories" && canManageCategories && (
          <CategoryManagementPanel
            active={open && currentTab === "categories"}
            onCategoriesChanged={onCategoriesChanged}
            onNotify={onNotify}
            onBusyChange={setCatBusy}
          />
        )}
        {currentTab === "qualifications" && canManageQualifications && (
          <QualificationManagementPanel
            active={open && currentTab === "qualifications"}
            onQualificationsChanged={onQualificationsChanged}
            onNotify={onNotify}
            onBusyChange={setQualBusy}
          />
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
  );
}

