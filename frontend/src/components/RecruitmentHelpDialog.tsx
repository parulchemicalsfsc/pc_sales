import React from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Box,
  Button,
  Typography,
  IconButton,
  Paper,
  Alert,
  Chip,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  useTheme,
  useMediaQuery,
} from "@mui/material";
import {
  Close as CloseIcon,
  HelpOutline as HelpIcon,
  Visibility as VisibilityIcon,
  History as HistoryIcon,
  SwapHoriz as StatusChangeIcon,
  ChatBubbleOutline as CommentIcon,
  AddComment as AddCommentIcon,
  ViewColumn as ColumnIcon,
  FilterList as FilterIcon,
  Settings as SettingsIcon,
  DeleteOutline as DeleteIcon,
  InfoOutlined as InfoIcon,
  ExpandMore as ExpandMoreIcon,
} from "@mui/icons-material";

interface RecruitmentHelpDialogProps {
  open: boolean;
  onClose: () => void;
}

interface GuideSectionProps {
  number: number;
  icon: React.ReactNode;
  title: string;
  permissionNote?: string;
  children: React.ReactNode;
}

function GuideSection({
  number,
  icon,
  title,
  permissionNote,
  children,
}: GuideSectionProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  return (
    <Accordion
      defaultExpanded
      disableGutters
      elevation={0}
      sx={{
        flexShrink: 0,
        borderRadius: "10px !important",
        border: "1px solid",
        borderColor: isDark ? "rgba(255, 255, 255, 0.14)" : "#CBD5E1",
        bgcolor: "background.paper",
        "&::before": { display: "none" },
      }}
    >
      <AccordionSummary
        expandIcon={
          <ExpandMoreIcon
            sx={{ color: isDark ? "#CBD5E1" : "#475569" }}
          />
        }
        sx={{
          minHeight: 56,
          px: { xs: 2, sm: 2.5 },
          py: 0.75,
          bgcolor: isDark ? "rgba(255, 255, 255, 0.04)" : "#F8FAFC",
          borderTopLeftRadius: 9,
          borderTopRightRadius: 9,
          borderBottomLeftRadius: 9,
          borderBottomRightRadius: 9,
          "&.Mui-expanded": {
            minHeight: 56,
            borderBottomLeftRadius: 0,
            borderBottomRightRadius: 0,
            borderBottom: "1px solid",
            borderBottomColor: "divider",
          },
          "& .MuiAccordionSummary-content": {
            my: 1,
            mr: 1.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
            minWidth: 0,
          },
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
          <Box
            sx={{
              width: 32,
              height: 32,
              borderRadius: 1.5,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: isDark ? "rgba(59, 130, 246, 0.2)" : "#EFF6FF",
              color: isDark ? "#93C5FD" : "#1D4ED8",
            }}
          >
            {icon}
          </Box>
          <Typography
            sx={{
              fontWeight: 700,
              fontSize: "1.05rem",
              lineHeight: 1.35,
              color: isDark ? "#F1F5F9" : "#0F172A",
            }}
          >
            {number}. {title}
          </Typography>
        </Box>
        {permissionNote && (
          <Chip
            label={permissionNote}
            size="small"
            variant="outlined"
            sx={{
              fontSize: "0.75rem",
              fontWeight: 600,
              height: 24,
              flexShrink: 0,
              borderColor: isDark ? "rgba(255, 255, 255, 0.22)" : "#94A3B8",
              color: isDark ? "#CBD5E1" : "#334155",
            }}
          />
        )}
      </AccordionSummary>
      <AccordionDetails
        sx={{
          px: { xs: 2, sm: 2.5 },
          py: 2,
          color: isDark ? "#E2E8F0" : "#1E293B",
          fontSize: "0.94rem",
          lineHeight: 1.65,
          "& ul": { m: 0, pl: 2.5 },
          "& li": { mb: 0.75 },
          "& li:last-child": { mb: 0 },
          "& p": { m: 0, mb: 1 },
          "& p:last-child": { mb: 0 },
        }}
      >
        {children}
      </AccordionDetails>
    </Accordion>
  );
}

export default function RecruitmentHelpDialog({
  open,
  onClose,
}: RecruitmentHelpDialogProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth={false}
      fullScreen={isMobile}
      scroll="paper"
      PaperProps={{
        sx: {
          width: isMobile ? "100%" : "min(800px, calc(100vw - 32px))",
          maxWidth: isMobile ? "100%" : 820,
          maxHeight: isMobile ? "100dvh" : "88vh",
          m: isMobile ? 0 : 2,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          borderRadius: isMobile ? 0 : 2.5,
        },
      }}
    >
      <DialogTitle
        sx={{
          flexShrink: 0,
          px: { xs: 2.25, sm: 3.25 },
          py: 2.25,
          bgcolor: "background.paper",
        }}
      >
        <Box
          sx={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 1.5,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Box
              sx={{
                width: 44,
                height: 44,
                borderRadius: 2,
                flexShrink: 0,
                bgcolor: isDark ? "rgba(59, 130, 246, 0.2)" : "#EFF6FF",
                color: isDark ? "#93C5FD" : "#1D4ED8",
                border: "1px solid",
                borderColor: isDark ? "rgba(59, 130, 246, 0.35)" : "#BFDBFE",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <HelpIcon />
            </Box>
            <Box>
              <Typography
                variant="h5"
                sx={{
                  fontWeight: 700,
                  fontSize: { xs: "1.25rem", sm: "1.45rem" },
                  lineHeight: 1.25,
                  color: isDark ? "#F8FAFC" : "#0F172A",
                }}
              >
                Recruitment Management – Quick User Guide
              </Typography>
              <Typography
                sx={{
                  fontSize: "0.9rem",
                  color: isDark ? "#CBD5E1" : "#475569",
                  mt: 0.25,
                }}
              >
                How to view candidates, manage updates, track comments, and use filters safely.
              </Typography>
            </Box>
          </Box>
          <IconButton
            onClick={onClose}
            size="small"
            aria-label="Close help guide"
            sx={{ border: "1px solid", borderColor: "divider", borderRadius: 1.5 }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
      </DialogTitle>

      <DialogContent
        dividers
        sx={{
          flex: "1 1 auto",
          minHeight: 0,
          overflowY: "auto",
          overflowX: "hidden",
          p: { xs: 2, sm: 3 },
          bgcolor: isDark ? "background.default" : "#F1F5F9",
        }}
      >
        <Box sx={{ display: "block", "& > * + *": { mt: 2.25 } }}>
        <Alert
          severity="info"
          icon={<InfoIcon fontSize="inherit" />}
          sx={{
            borderRadius: 2,
            fontSize: "0.92rem",
            lineHeight: 1.55,
            "& .MuiAlert-message": { width: "100%" },
          }}
        >
          Available actions depend on your assigned permissions. Some controls (such as changing
          status, adding comments, opening <strong>Recruitment Settings</strong>, adding a
          candidate, or deleting records) appear only to authorized users.
        </Alert>

        <GuideSection
          number={1}
          icon={<VisibilityIcon fontSize="small" />}
          title="Viewing Candidate Details"
        >
          <ul>
            <li>Locate the candidate row in the Recruitment Workspace table.</li>
            <li>
              Click the three-dot menu (<strong>⋮</strong>) in the first <strong>Actions</strong>{" "}
              column.
            </li>
            <li>
              Select <strong>View Candidate</strong> to open the candidate&apos;s full profile
              drawer, organized into overview, contact, professional details (including Google Drive
              resume link), qualification, compensation, screening responses, follow-up details, and
              the <strong>Activities</strong> tab.
            </li>
          </ul>
        </GuideSection>

        <GuideSection
          number={2}
          icon={<HistoryIcon fontSize="small" />}
          title="Accessing Comment History"
        >
          <ul>
            <li>
              Click the three-dot menu (<strong>⋮</strong>) in the <strong>Actions</strong> column
              beside the candidate.
            </li>
            <li>
              Select <strong>Comment History</strong> to open the candidate&apos;s chronological
              timeline (newest entries first).
            </li>
            <li>
              You can also click the History icon in the top-right header of the{" "}
              <strong>View Candidate</strong> drawer or click <strong>View Full History</strong> on
              the latest comment preview card.
            </li>
          </ul>
        </GuideSection>

        <GuideSection
          number={3}
          icon={<CommentIcon fontSize="small" />}
          title="Status Change vs. General Comment Entries"
        >
          <p>The timeline clearly distinguishes two types of entries:</p>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25, mt: 1 }}>
            <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.25, flexWrap: "wrap" }}>
              <Chip
                icon={<StatusChangeIcon sx={{ fontSize: "15px !important" }} />}
                label="Status Change"
                size="small"
                color="primary"
                variant="outlined"
                sx={{ fontWeight: 700, fontSize: "0.78rem", flexShrink: 0 }}
              />
              <Typography sx={{ fontSize: "0.92rem", flex: 1, minWidth: 200 }}>
                Records every movement from the previous status to the new status (including the
                initial status when a candidate profile is created) along with the required comment,
                author, and date/time.
              </Typography>
            </Box>
            <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1.25, flexWrap: "wrap" }}>
              <Chip
                icon={<CommentIcon sx={{ fontSize: "14px !important" }} />}
                label="General Comment"
                size="small"
                variant="outlined"
                sx={{ fontWeight: 700, fontSize: "0.78rem", flexShrink: 0 }}
              />
              <Typography sx={{ fontSize: "0.92rem", flex: 1, minWidth: 200 }}>
                Records notes, call summaries, or follow-up observations added by HR without
                changing the candidate&apos;s current status. The newest entry in the timeline is
                marked with a <strong>Latest</strong> badge.
              </Typography>
            </Box>
          </Box>
        </GuideSection>

        <GuideSection
          number={4}
          icon={<StatusChangeIcon fontSize="small" />}
          title="Changing Candidate Status"
          permissionNote="Authorized users"
        >
          <ul>
            <li>
              Use the <strong>Status</strong> dropdown in the candidate&apos;s row to choose the new
              status (<em>Lead Generated</em>, <em>Profile in Process</em>, <em>Shortlisted</em>,{" "}
              <em>Profile on Hold</em>, or <em>Rejected</em>).
            </li>
            <li>
              The <strong>Confirm Status Change</strong> dialog opens showing the previous and new
              status.
            </li>
            <li>
              Enter a clear explanation in <strong>Comment (Required)</strong> and click{" "}
              <strong>Confirm &amp; Save</strong>.
            </li>
            <li>
              Both the status update and the mandatory comment are saved together in the
              candidate&apos;s history.
            </li>
          </ul>
        </GuideSection>

        <GuideSection
          number={5}
          icon={<AddCommentIcon fontSize="small" />}
          title="Adding a General Comment"
          permissionNote="Authorized users"
        >
          <ul>
            <li>
              Open the candidate&apos;s <strong>Comment History</strong> drawer from the three-dot{" "}
              <strong>Actions</strong> menu.
            </li>
            <li>
              Click the <strong>Add General Comment</strong> button near the top of the drawer.
            </li>
            <li>
              Write your note or update and click <strong>Post Comment</strong>.
            </li>
            <li>
              The comment is added to the timeline and immediately shown in the{" "}
              <strong>Latest Comment</strong> column without altering the candidate&apos;s status.
            </li>
          </ul>
        </GuideSection>

        <GuideSection
          number={6}
          icon={<ColumnIcon fontSize="small" />}
          title="Understanding the Latest Comment Column"
        >
          <ul>
            <li>
              The <strong>Latest Comment</strong> column displays the complete text of the most
              recent <strong>Status Change</strong> or <strong>General Comment</strong> entry
              directly inside the table.
            </li>
            <li>
              Long comments wrap onto multiple lines and rows resize automatically so nothing is cut
              off.
            </li>
            <li>
              If no history entry exists for a candidate yet, the column displays <strong>—</strong>
              .
            </li>
          </ul>
        </GuideSection>

        <GuideSection
          number={7}
          icon={<FilterIcon fontSize="small" />}
          title="Searching and Filtering Candidates"
        >
          <ul>
            <li>
              <strong>Search:</strong> Enter a candidate&apos;s name, phone number, email address,
              or candidate code.
            </li>
            <li>
              <strong>Status:</strong> Narrow the list to a specific status or keep{" "}
              <strong>All Statuses</strong>.
            </li>
            <li>
              <strong>Category:</strong> Filter by recruitment category or keep{" "}
              <strong>All Categories</strong>.
            </li>
            <li>
              <strong>Follow-up:</strong> View <em>Scheduled Today</em>, <em>Overdue</em>,{" "}
              <em>Upcoming</em>, or <em>Any Scheduled Follow-up</em>.
            </li>
            <li>
              <strong>Month &amp; Year:</strong> Choose a month to filter candidates by their{" "}
              <strong>Created At</strong> date (IST). The <strong>Year</strong> dropdown enables
              automatically when a specific month is selected. Select <strong>All Months</strong> or
              click <strong>Clear</strong> to reset filters.
            </li>
          </ul>
        </GuideSection>

        <GuideSection
          number={8}
          icon={<SettingsIcon fontSize="small" />}
          title="Using Recruitment Settings"
          permissionNote="Authorized users"
        >
          <p>
            Click <strong>Recruitment Settings</strong> in the page header to manage configurable
            dropdown options used across candidate forms:
          </p>
          <ul>
            <li>
              <strong>Category Management:</strong> Add, rename, or remove unused recruitment
              categories. Renaming updates linked candidates automatically; categories in use cannot
              be deleted.
            </li>
            <li>
              <strong>Highest Qualification:</strong> Add, rename, or remove unused qualification
              options available in candidate forms.
            </li>
          </ul>
          <p>
            Only the tabs permitted for your account are shown. If your account does not have these
            permissions, the <strong>Recruitment Settings</strong> button is hidden.
          </p>
        </GuideSection>

        <GuideSection
          number={9}
          icon={<DeleteIcon fontSize="small" />}
          title="Deleting a Candidate"
          permissionNote="Authorized users"
        >
          <ul>
            <li>
              Click the three-dot menu (<strong>⋮</strong>) in the <strong>Actions</strong> column
              and select <strong>Delete Candidate</strong> (also accessible from the delete icon in
              the candidate details drawer).
            </li>
            <li>
              Review the candidate&apos;s name and code in the{" "}
              <strong>Permanently Delete Candidate</strong> confirmation dialog, then click{" "}
              <strong>Delete Permanently</strong> to confirm.
            </li>
          </ul>
          <Alert severity="warning" sx={{ mt: 1.5, borderRadius: 2, fontSize: "0.9rem" }}>
            <strong>Permanent action:</strong> Deleting a candidate cannot be undone and permanently
            removes the candidate record along with its associated activity and status history.
          </Alert>
        </GuideSection>

        <Paper
          variant="outlined"
          sx={{
            p: { xs: 2, sm: 2.5 },
            borderRadius: 2.5,
            borderColor: isDark ? "rgba(255, 255, 255, 0.14)" : "#CBD5E1",
            bgcolor: isDark ? "rgba(255, 255, 255, 0.03)" : "#FFFFFF",
          }}
        >
          <Typography
            sx={{
              fontWeight: 700,
              fontSize: "0.98rem",
              color: isDark ? "#F8FAFC" : "#0F172A",
              mb: 0.75,
            }}
          >
            Important Record-Keeping Note
          </Typography>
          <Typography
            sx={{
              fontSize: "0.92rem",
              lineHeight: 1.6,
              color: isDark ? "#CBD5E1" : "#334155",
            }}
          >
            Candidate comment history is maintained as a permanent chronological record. Individual
            status changes and comments cannot be edited or deleted through the normal interface.
            Please enter clear, accurate, and meaningful comments whenever updating a candidate.
          </Typography>
        </Paper>
        </Box>
      </DialogContent>

      <DialogActions sx={{ flexShrink: 0, px: 3, py: 2, bgcolor: "background.paper" }}>
        <Button
          onClick={onClose}
          variant="contained"
          sx={{
            textTransform: "none",
            fontWeight: 600,
            borderRadius: 1.5,
            px: 3,
            boxShadow: "none",
            "&:hover": { boxShadow: "none" },
          }}
        >
          Got It
        </Button>
      </DialogActions>
    </Dialog>
  );
}

