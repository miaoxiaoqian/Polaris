export const TASK_STATES = [
  "draft", "pending", "analyzing", "planning", "awaiting_approval", "queued",
  "dispatching", "accepted", "running", "waiting_input", "reviewing", "retrying",
  "completed", "failed", "cancelled", "paused", "needs_attention",
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const TERMINAL_TASK_STATES: readonly TaskState[] = ["completed", "failed", "cancelled"];
export const ACTIVE_TASK_STATES: readonly TaskState[] = [
  "queued", "dispatching", "accepted", "running", "waiting_input", "reviewing", "retrying", "analyzing", "planning",
];

export const RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export type ActorKind = "user" | "superagent" | "system" | "reviewer" | "policy" | "device";

export type TaskEventActor = { kind: ActorKind; id: string };

export type TaskTransitionRecord = {
  id: number;
  taskId: string;
  subtaskId?: string | null;
  fromState: TaskState | null;
  toState: TaskState;
  reason: string;
  actor: TaskEventActor;
  evidence: Record<string, unknown>;
  at: number;
};

export type PauseScope = "dispatch" | "execution";

export type SubtaskStatus = "pending" | "ready" | "queued" | "running" | "reviewing" | "blocked" | "completed" | "failed" | "skipped" | "cancelled" | "awaiting_approval";

export type DependencyCondition = {
  on?: "success" | "failure" | "always";
};

export type SubtaskNode = {
  key: string;
  title: string;
  prompt: string;
  role: RoleId;
  dependsOn: string[];
  condition?: DependencyCondition;
  risk?: RiskLevel;
  tools?: string[];
  deliverables?: string[];
  acceptance?: string[];
  recommendedBotId?: string;
  recommendedHostId?: string;
};

export type TaskPlan = {
  goal: string;
  summary?: string;
  subtasks: SubtaskNode[];
  maxParallel: number;
  maxRetriesPerNode: number;
  replanCount?: number;
};

export type SuperAgentTask = {
  id: string;
  requestId: string;
  ownerId: string;
  projectId: string | null;
  parentId: string | null;
  kind: "task" | "subtask" | "review";
  title: string;
  prompt: string;
  contentHash: string;
  role: RoleId;
  state: TaskState;
  risk: RiskLevel;
  riskFactors: string[];
  targetHostId: string | null;
  targetHostName: string | null;
  targetBotId: string | null;
  botName: string | null;
  workspacePath: string | null;
  manualTarget: boolean;
  conversationId: string | null;
  messageId: string | null;
  dispatchRequestId: string | null;
  pauseScope: PauseScope | null;
  requiredTools?: string[];
  capabilityLimits: string[];
  plan: TaskPlan | null;
  handoff: HandoffPackage | null;
  reviewRound: number;
  maxReviewRounds: number;
  maxRetries: number;
  retryCount: number;
  independentReview: boolean;
  reviewerBotId: string | null;
  reviewerTaskId: string | null;
  lastReview: ReviewReport | null;
  result: string | null;
  /** Null for tasks without a human acceptance step. */
  acceptanceCriteria?: string | null;
  userAcceptedAt?: number | null;
  deliverables: TaskArtifact[];
  error: string | null;
  nextAttemptAt: number | null;
  priority: number;
  modeAtCreate?: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  originHubId?: string;
};

export type TaskArtifact = {
  id: string;
  kind: "summary" | "file" | "commit" | "diff" | "review" | "test_report" | "link";
  title: string;
  uri?: string;
  text?: string;
  sha256?: string;
  createdAt: number;
};

export type ExecutionAttempt = {
  id: string;
  taskId: string;
  requestId: string;
  attemptNo: number;
  botId: string;
  hostId: string | null;
  conversationId: string | null;
  clientMsgId: string;
  messageId: string | null;
  status: "prepared" | "accepted" | "running" | "succeeded" | "failed" | "uncertain" | "cancelled";
  sideEffectUncertain: boolean;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
};

export type ApprovalRecord = {
  id: string;
  ownerId: string;
  taskId: string;
  contentHash: string;
  risk: RiskLevel;
  scope: {
    botId: string | null;
    hostId: string | null;
    workspacePath: string | null;
    allowedTools: string[];
    maxScope: string;
  };
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  usedAt: number | null;
};

export type ProjectRecord = {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  workspacePath: string | null;
  preferredHostId: string | null;
  policy: ProjectPolicy;
  createdAt: number;
  updatedAt: number;
};

export type ProjectPolicy = {
  approvalForMedium: boolean;
  autoDispatchLowMedium: boolean;
  maxConcurrentTasks: number;
  maxReviewRounds: number;
  defaultReview: boolean;
};

export type MemoryRecord = {
  id: string;
  ownerId: string;
  scope: "project" | "agent" | "global";
  scopeId: string | null;
  kind: "decision" | "preference" | "issue" | "experience" | "summary";
  content: string;
  sourceTaskId: string | null;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
};

export type AgentCapabilityProfile = {
  botId: string;
  name: string;
  hostId: string;
  hostName: string;
  hostOnline: boolean;
  online: boolean;
  deleted: boolean;
  readOnly: boolean;
  hasPermission: boolean;
  engine: string;
  model: string;
  currentLoad: number | null;
  maxConcurrency: number | null;
  capabilityTags: string[];
  tools: string[] | null;
  workspacePath: string | null;
  workspaceAccessible: boolean | null;
  permissionScope: string[];
  contextCapacityTokens: number | null;
  contextContinuity?: number | null;
  successRate: number | null;
  successSampleCount: number;
  avgResponseMs: number | null;
  quotaRemaining: number | null;
  costScore: number | null; // 0 cheapest … 1 most expensive, only when known
  lastHeartbeatAt: number | null;
  unknownFields: string[];
  capabilitiesSource: "observed" | "user_configured" | "partially_observed";
};

export type FilterRejectionCode =
  | "offline" | "deleted" | "no_permission" | "read_only" | "workspace_unavailable"
  | "missing_tools" | "tools_unknown" | "concurrency_full";

export type RouterWeights = {
  capability: number;
  load: number;
  successRate: number;
  latency: number;
  context: number;
  cost: number;
};

export const DEFAULT_ROUTER_WEIGHTS: RouterWeights = {
  capability: 0.35, load: 0.20, successRate: 0.15, latency: 0.10, context: 0.10, cost: 0.10,
};

export type TaskRequirement = {
  prompt: string;
  requiredCapabilities: string[];
  preferredCapabilities: string[];
  requiredTools: string[];
  role?: RoleId;
  workspacePath?: string | null;
  preferredHostId?: string | null;
  contextContinuity?: Record<string, number | null>;
  manualTarget?: { hostId: string; botId: string };
};

export type ScoredCandidate = {
  botId: string;
  botName: string;
  hostId: string;
  hostName: string;
  score: number | null;
  confidence: number;
  components: Partial<Record<keyof RouterWeights, number>>;
  missingMetrics: string[];
  reasons: string[];
};

export type RoutingOutcome = {
  eligible: ScoredCandidate[];
  best?: ScoredCandidate;
  alternatives: ScoredCandidate[];
  rejected: Array<{ botId: string; hostId: string; botName: string; reasons: FilterRejectionCode[] }>;
  weights: RouterWeights;
};

export type RoleId = string;

export type RoleDefinition = {
  id: RoleId;
  name: string;
  label: string;
  description: string;
  requiredCapabilities: string[];
  preferredCapabilities: string[];
  preferredTools: string[];
  systemInstruction: string;
  independentReview: boolean;
  builtin: boolean;
  enabled: boolean;
};

export type HandoffPackage = {
  id: string;
  kind: "git_commit" | "git_diff" | "structured_summary" | "authorized_file" | "shared_directory";
  sourceHostId: string;
  sourceHostName?: string;
  sourceTaskId: string;
  sourceBotId?: string;
  targetHostId?: string;
  repoRootLabel?: string;
  branch?: string;
  commitSha?: string;
  diffText?: string;
  diffTruncated?: boolean;
  summary: string;
  fileRefs: Array<{ attachmentId?: string; relativePath?: string; label: string; sha256?: string }>;
  sharedDirectoryHint?: string;
  createdAt: number;
  expiresAt?: number;
  sha256: string;
};

export type ReviewCheckStatus = "pass" | "fail" | "unknown";

export type ReviewReport = {
  verdict: "pass" | "changes_requested" | "inconclusive";
  reviewerBotId: string;
  reviewerBotName?: string;
  reviewerTaskId?: string;
  checks: {
    originalRequirementMet: ReviewCheckStatus;
    codeCorrect: ReviewCheckStatus;
    testsPassed: ReviewCheckStatus;
    noOmissions: ReviewCheckStatus;
    noRegressions: ReviewCheckStatus;
    deliverablesUsable: ReviewCheckStatus;
  };
  issues: Array<{ severity: "high" | "medium" | "low"; description: string; file?: string; suggestedFix?: string }>;
  summary: string;
  reviewedAt: number;
};
