export type Wh7PmScopeKey = "outdoor" | "indoor" | "compressor" | "panel";

export type Wh7PmActivityStatus =
  | "completed"
  | "pending_approval"
  | "in_progress"
  | "overdue"
  | "due_soon";

export interface Wh7PmActivity {
  id: number;
  code: string;
  title: string;
  subtitle: string;
  equipmentScope: Wh7PmScopeKey;
  unitCount: number;
  unitLabel: string;
  unitItems: string[];
  intervalMonths: number;
  frequencyLabel: string;
  lastCompletedDate: string | null;
  nextDueDate: string;
  nextDueMonthLabel: string;
  daysRemaining: number;
  currentCycleNo: number;
  approvedUnits: string[];
  pendingUnits: string[];
  pendingSubmissionCount: number;
  displayDoneCount: number;
  progressPercent: number;
  status: Wh7PmActivityStatus;
}

export interface Wh7PmSubmission {
  id: number;
  activityId: number;
  activityCode: string;
  activityTitle: string;
  activityUnitCount: number;
  activityUnitLabel: string;
  cycleNo: number;
  performedAt: string;
  unitsChecked: string[];
  unitsCompletedCount: number;
  technicianName: string;
  findings: string;
  actionTaken: string;
  notes: string;
  submittedById: string;
  submittedByName: string;
  submittedByRole: string;
  status: "pending_approval" | "approved" | "rejected";
  reviewedById: string | null;
  reviewedByName: string | null;
  reviewedByRole: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  createdAt: string;
}

export interface Wh7PmOverviewPayload {
  todayIso: string;
  retentionYear?: number;
  summary: {
    totalActivities: number;
    totalScheduledUnits: number;
    completedActivities: number;
    inProgressActivities: number;
    overdueActivities: number;
    completedPct: number;
    inProgressPct: number;
    overduePct: number;
    completedUnitsTotal: number;
    inProgressUnitsTotal: number;
    overdueUnitsTotal: number;
    ytdCompliancePct: number;
    pendingApprovalCount: number;
  };
  activities: Wh7PmActivity[];
  trend6Months: Array<{
    monthKey: string;
    label: string;
    compliancePct: number;
    completedCount: number;
    expectedCount: number;
  }>;
  equipmentScope: Array<{
    key: Wh7PmScopeKey;
    name: string;
    unitLabel: string;
    count: number;
    status: "normal" | "pending" | "due_soon" | "overdue";
    nextDueDate: string | null;
    daysRemaining: number | null;
  }>;
  upcomingSchedule: Array<{
    activityId: number;
    activityCode: string;
    title: string;
    unitLabel: string;
    nextDueDate: string;
    nextDueMonthLabel: string;
    daysRemaining: number;
    intervalMonths: number;
    scheduleNote: string;
    status: Wh7PmActivityStatus;
  }>;
  recentSubmissions: Wh7PmSubmission[];
  permissions: {
    canSubmit: boolean;
    canApprove: boolean;
  };
}
