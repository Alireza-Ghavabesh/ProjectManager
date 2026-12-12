export interface Permission {
  id: string;
  code: string;
  title: string;
  category: string;
  parentCode: string | null;
  description?: string;
  isDanger?: number | boolean;
  children?: Permission[];
}

export interface Position {
  id: string;
  title: string;
  description?: string;
  color?: string;
  parentId?: string | null;
  parentTitle?: string;
  level?: number;
  orderIndex?: number;
  createdAt: string;
  userCount?: number;
  permissions?: string[];
  children?: Position[];
  users?: User[];
  structures?: Array<{ id: string; title: string }>;
}

export interface StructurePositionNode {
  id: string; // structure_position record ID
  structureId: string;
  positionId: string;
  parentId?: string | null;
  parentTitle?: string;
  title: string;
  description?: string;
  color?: string;
  level?: number;
  orderIndex: number;
  createdAt?: string;
  permissions?: string[];
  users: User[];
  children?: StructurePositionNode[];
}

export interface StructurePositionSummary {
  id: string;
  structureId: string;
  structureTitle: string;
  structureCode?: string;
  positionId: string;
  positionTitle: string;
  parentId?: string | null;
  parentTitle?: string;
  orderIndex?: number;
  userCount: number;
  permissionCount: number;
  permissions: string[];
}

export interface UserGroup {
  id: string;
  title: string;
  description?: string;
  color?: string;
  memberCount?: number;
  permissionCount?: number;
  members?: Array<{
    id: string;
    name: string;
    username: string;
    role: 'ADMIN' | 'COUNCIL';
    positionTitle?: string;
    avatar?: string;
  }>;
  permissions?: string[];
  createdAt?: string;
}

export interface User {
  id: string;
  username: string;
  name: string;
  role: 'ADMIN' | 'COUNCIL';
  positionId?: string;
  positionTitle?: string;
  positionColor?: string;
  avatar?: string;
  phone?: string;
  hasSetPassword?: boolean;
  createdAt?: string;
  permissions?: string[];
  groups?: Array<{
    id: string;
    title: string;
    color?: string;
  }>;
  structurePositions?: Array<{
    structurePositionId?: string;
    structureId: string;
    structureTitle: string;
    positionId: string;
    positionTitle: string;
  }>;
}

export interface ProjectStructure {
  id: string;
  title: string;
  code?: string;
  description?: string;
  category?: string;
  defaultWorkflowId?: string | null;
  defaultWorkflowTitle?: string;
  orderIndex: number;
  isActive: number | boolean;
  createdAt: string;
  projectCount?: number;
  positionCount?: number;
  userCount?: number;
}

export type DynamicFieldType =
  | 'number'
  | 'currency'
  | 'text'
  | 'file'
  | 'checkbox'
  | 'select'
  | 'multiselect'
  | 'entity'
  | 'entity_select'
  | 'entity_multiselect';

export type EntityFieldType =
  | 'text'
  | 'number'
  | 'currency'
  | 'checkbox'
  | 'select'
  | 'multiselect'
  | 'file';

export interface EntityFieldSchema {
  key: string;
  label: string;
  fieldType: EntityFieldType;
  unit?: string;
  options?: string[];
  required?: boolean;
  isPrimaryDisplay?: boolean;
}

export interface CustomEntityRecord {
  id: string;
  entityId: string;
  displayLabel: string;
  data: Record<string, any>;
  createdById?: string | null;
  createdByName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomEntity {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  fields: EntityFieldSchema[];
  isActive: number | boolean;
  recordCount?: number;
  records?: CustomEntityRecord[];
  createdAt: string;
}

export interface FieldFileValue {
  fileId: string;
  fileName: string;
  fileSize: number;
  fileType?: string;
}

export interface DynamicField {
  id: string;
  name: string;
  key: string;
  fieldType: DynamicFieldType;
  unit?: string;
  defaultValue?: string;
  optionsJson?: string;
  entityId?: string | null;
  entityTitle?: string | null;
  fieldConfigJson?: string;
  required: number | boolean;
  orderIndex: number;
  isActive: number | boolean;
  icon?: string;
  category?: string;
  parentId?: string | null;
  parentName?: string;
  children?: DynamicField[];
  createdAt: string;
}

export interface ProjectType {
  id: string;
  title: string;
  description?: string;
  defaultWorkflowId?: string | null;
  defaultWorkflowTitle?: string | null;
  orderIndex: number;
  isActive: number | boolean;
  createdAt: string;
  fieldIds: string[];
  fieldCount?: number;
  projectCount?: number;
}

export type FormFieldType = DynamicFieldType | 'textarea' | 'date';

export interface FormFieldDefinition {
  id: string;
  key: string;
  label: string;
  fieldType: FormFieldType;
  unit?: string;
  defaultValue?: string;
  options?: string[];
  entityId?: string | null;
  entityTitle?: string | null;
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  orderIndex?: number;
}

export interface CustomForm {
  id: string;
  title: string;
  codePrefix: string;
  description?: string;
  titleLabel?: string;
  icon?: string;
  color?: string;
  fields: FormFieldDefinition[];
  defaultWorkflowId?: string | null;
  defaultWorkflowTitle?: string | null;
  allowWorkflowSelect?: boolean;
  showLocation?: boolean;
  showDeadline?: boolean;
  showBudget?: boolean;
  showAttachments?: boolean;
  isActive?: boolean;
  orderIndex?: number;
  submissionCount?: number;
  createdById?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Vote {
  id: string;
  projectId: string;
  userId: string;
  status: 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION';
  reason?: string;
  votedAt: string;
  userName?: string;
  userAvatar?: string;
  userPositionTitle?: string;
  userPositionColor?: string;
}

export type WorkflowActionKey = 'APPROVE' | 'REVISION' | 'REJECT';

export type WorkflowFieldConditionOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'not_contains'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'is_empty'
  | 'is_not_empty'
  | 'is_checked'
  | 'is_unchecked';

export interface WorkflowFieldCondition {
  id: string;
  fieldSource: 'FORM_FIELD' | 'DYNAMIC_FIELD' | 'BUILTIN';
  formId?: string | null;
  fieldKey: string;
  fieldLabel?: string;
  operator: WorkflowFieldConditionOperator;
  value?: string;
}

export interface WorkflowFieldRoutingRule {
  id: string;
  label: string;
  enabled?: boolean;
  logic: 'AND' | 'OR';
  conditions: WorkflowFieldCondition[];
  targetKind: 'STEP' | 'POSITIONS' | 'USERS' | 'CREATOR' | 'END_APPROVED' | 'DYNAMIC_PICKER';
  targetStepOrder?: number;
  targetPositionRefs?: Array<{ positionId: string; structureId?: string | null }>;
  targetUserIds?: string[];
  afterAction?: 'NEXT_STEP' | 'RETURN_TO_SENDER_STEP' | 'DYNAMIC_CHAIN' | 'END_APPROVED' | 'CUSTOM_STEP';
  continuationStepOrder?: number | null;
  customTaskTitle?: string;
}

export interface WorkflowDynamicRoutingConfig {
  targetScope: 'ALL_POSITIONS' | 'ALLOWED_POSITIONS' | 'WORKFLOW_STEPS' | 'BOTH_STEPS_AND_POSITIONS';
  allowedPositionRefs?: Array<{ positionId: string; structureId?: string | null }>;
  allowedStepOrders?: number[];
  allowPickUsers?: boolean;
  allowMultipleTargets?: boolean;
  allowCreatorTarget?: boolean;
  allowEndApproved?: boolean;
  defaultAfterAction?: 'NEXT_STEP' | 'RETURN_TO_SENDER_STEP' | 'DYNAMIC_CHAIN' | 'END_APPROVED';
  explicitInquiryReturn?: boolean;
  allowSenderChooseAfterAction?: boolean;
  allowCustomTaskTitle?: boolean;
  promptTitle?: string;
  pickerDisplayMode?: 'SIMPLE_PERSONS' | 'FULL_EXPLORER';
  customButtonLabel?: string;
}

export interface RuntimeRoutingOverride {
  active: boolean;
  mode: 'POSITIONS' | 'USERS' | 'CREATOR' | 'HYBRID';
  isScopedStepEntry?: boolean;
  targetStepOrder?: number | null;
  positionRefs?: Array<{ positionId: string; structureId?: string | null }>;
  userIds?: string[];
  taskTitle?: string | null;
  customNote?: string | null;
  priority?: 'NORMAL' | 'URGENT' | 'IMMEDIATE';
  afterAction?: 'NEXT_STEP' | 'RETURN_TO_SENDER_STEP' | 'DYNAMIC_CHAIN' | 'END_APPROVED' | 'CUSTOM_STEP';
  continuationStepOrder?: number | null;
  returnToStepOrder?: number | null;
  sourcePositionRefs?: Array<{ positionId: string; structureId?: string | null }>;
  matchedRuleLabel?: string | null;
  assignedByUserId?: string | null;
  assignedByName?: string | null;
  assignedAt?: string;
}

export interface WorkflowStepConfig {
  assigneeMode?: 'POSITIONS' | 'CREATOR';
  taskTitle?: string;
  allowedActions?: WorkflowActionKey[];
  actionLabels?: {
    APPROVE?: string;
    REVISION?: string;
    REJECT?: string;
    SUBMIT?: string;
  };
  customSubmitButtonLabel?: string;
  removeFromCartableAfterVote?: boolean;
  showVotesInStatusHistory?: boolean;
  returnCreatorTaskTitle?: string;
  hasGateway?: boolean;
  gatewayTitle?: string;
  gatewayPos?: { x: number; y: number };
  approveBehavior?: 'ROUTE' | 'RECORD_AND_WAIT';
  revisionBehavior?: 'ROUTE' | 'RECORD_AND_WAIT';
  rejectBehavior?: 'ROUTE' | 'RECORD_AND_WAIT';
  approvalMode?: 'SINGLE' | 'MAJORITY' | 'ALL' | 'NOTIFY_ONLY';
  voteCollectionMode?: 'EARLY_DECIDE' | 'WAIT_ALL';
  revisionMode?: 'FOLLOW_APPROVAL' | 'MAJORITY' | 'ALL' | 'SINGLE';
  rejectMode?: 'FOLLOW_APPROVAL' | 'MAJORITY' | 'ALL' | 'SINGLE';
  tieBreaker?: 'REVISION' | 'REJECT' | 'APPROVE';
  approveTarget?: 'NEXT_STEP' | 'END_APPROVED' | 'CUSTOM_STEP' | 'DYNAMIC_PICKER' | 'CONDITIONAL_RULES' | 'NONE';
  onApproveStepOrder?: number;
  dynamicRouting?: WorkflowDynamicRoutingConfig;
  allowDynamicTargetOverride?: boolean;
  fieldRoutingRules?: WorkflowFieldRoutingRule[];
  conditionalFallbackTarget?: 'NEXT_STEP' | 'CUSTOM_STEP' | 'END_APPROVED' | 'DYNAMIC_PICKER' | 'POSITIONS';
  conditionalFallbackStepOrder?: number;
  conditionalFallbackPositionRefs?: Array<{ positionId: string; structureId?: string | null }>;
  conditionalFallbackAfterAction?: 'NEXT_STEP' | 'RETURN_TO_SENDER_STEP' | 'DYNAMIC_CHAIN' | 'END_APPROVED';
  autoRouteOnEnter?: boolean;
  onRevisionAction?: 'RETURN_PREV' | 'RETURN_CREATOR' | 'RETURN_STEP_1' | 'REJECT_PROJECT' | 'CUSTOM_STEP' | 'NONE';
  onRevisionStepOrder?: number;
  onRejectAction?: 'RETURN_PREV' | 'RETURN_CREATOR' | 'RETURN_STEP_1' | 'REJECT_PROJECT' | 'CUSTOM_STEP' | 'NONE';
  onRejectStepOrder?: number;
  conditionLabel?: string;
  customActionLabel?: string;
  color?: string;
  userIds?: string[];
  positionRefs?: Array<{
    positionId: string;
    structureId?: string | null;
  }>;
  nodePosition?: { x: number; y: number };
  requireAttachment?: boolean;
  requireNewAttachmentInStep?: boolean;
  minAttachmentsCount?: number;
  attachmentRequirementMessage?: string;
  requireCommentOnApprove?: boolean;
  requireCommentOnReject?: boolean;
  allowAttachmentUploadInStep?: boolean;
}

export interface WorkflowStepApprovalProgress {
  mode: 'SINGLE' | 'MAJORITY' | 'ALL' | 'NOTIFY_ONLY';
  voteCollectionMode?: 'EARLY_DECIDE' | 'WAIT_ALL';
  approvedUserIds: string[];
  approvedUsers: Array<{
    userId: string;
    userName: string;
    positionTitle?: string;
    comment?: string;
    createdAt: string;
  }>;
  revisionUserIds?: string[];
  revisionUsers?: Array<{
    userId: string;
    userName: string;
    positionTitle?: string;
    comment?: string;
    createdAt: string;
  }>;
  rejectedUserIds?: string[];
  rejectedUsers?: Array<{
    userId: string;
    userName: string;
    positionTitle?: string;
    comment?: string;
    createdAt: string;
  }>;
  totalAssignees: number;
  requiredCount: number;
  revisionRequiredCount?: number;
  rejectRequiredCount?: number;
  revisionMode?: 'SINGLE' | 'MAJORITY' | 'ALL';
  rejectMode?: 'SINGLE' | 'MAJORITY' | 'ALL';
  hasCurrentUserApproved: boolean;
  hasCurrentUserRequestedRevision?: boolean;
  hasCurrentUserRejected?: boolean;
  hasCurrentUserVoted?: boolean;
  userVoteDecision?: 'APPROVE' | 'REVISION' | 'REJECT' | null;
}

export interface WorkflowStep {
  id: string;
  workflowId: string;
  stepOrder: number;
  title: string;
  structureId?: string | null;
  structureTitle?: string;
  positionId: string;
  positionIds?: string[];
  positions?: Array<{ id: string; title: string; color?: string }>;
  positionTitle?: string;
  positionColor?: string;
  actionType: string;
  description?: string;
  configJson?: string;
  config?: WorkflowStepConfig;
  assignees?: WorkflowTrackingAssignee[];
}

export interface WorkflowStartTrigger {
  event: 'PROJECT_CREATED' | 'PROJECT_APPROVED' | 'MANUAL';
  recordKind?: 'ALL' | 'PROJECT' | 'FORM';
  sourceWorkflowId?: string | null;
  projectTypeId?: string | null;
  formId?: string | null;
  creatorPositionId?: string | null;
}

export type WorkflowNotificationChannel = 'PUSH' | 'SMS' | 'CARTABLE';

export type WorkflowNotificationTriggerEvent =
  | 'ON_WORKFLOW_START'
  | 'ON_STEP_ENTER'
  | 'ON_STEP_VOTE'
  | 'ON_GATEWAY_OUTCOME'
  | 'ON_WORKFLOW_END';

export type WorkflowNotificationRecipientMode =
  | 'PROJECT_CREATOR'
  | 'CURRENT_STEP_ASSIGNEES'
  | 'ACTOR'
  | 'WORKFLOW_PARTICIPANTS'
  | 'SPECIFIC_POSITIONS'
  | 'SPECIFIC_USERS'
  | 'ALL_ADMINS'
  | 'ALL_COUNCIL'
  | 'CUSTOM_PHONES';

export interface WorkflowNotificationRule {
  id: string;
  title: string;
  enabled: boolean;
  channels: WorkflowNotificationChannel[];
  triggerEvent: WorkflowNotificationTriggerEvent;
  sourceStepOrder?: number | null;
  branchCondition?: 'ANY' | 'APPROVE' | 'REVISION' | 'REJECT';
  endOutcomeCondition?: 'ANY' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION';
  projectTypeId?: string | null;
  formId?: string | null;
  actorPositionId?: string | null;
  recipientModes: WorkflowNotificationRecipientMode[];
  targetStructureId?: string | null;
  targetPositionIds?: string[];
  targetUserIds?: string[];
  customPhones?: string[];
  titleTemplate?: string;
  messageTemplate: string;
  smsTemplate?: string;
  pushTemplate?: string;
  cartableTemplate?: string;
  pos?: { x: number; y: number };
}

export interface WorkflowDiagramLayout {
  startPos?: { x: number; y: number };
  creatorPos?: { x: number; y: number };
  endApprovedPos?: { x: number; y: number };
  endRejectedPos?: { x: number; y: number };
  startTrigger?: WorkflowStartTrigger;
  connectorStyle?: 'ORTHOGONAL' | 'BEZIER';
  layoutDirection?: 'HORIZONTAL' | 'VERTICAL' | 'GRID';
  snapToGrid?: boolean;
  creatorLabel?: string;
  endApprovedLabel?: string;
  endRejectedLabel?: string;
  notifications?: WorkflowNotificationRule[];
  edgeWaypoints?: Record<string, Array<{ x: number; y: number }>>;
}

export interface Workflow {
  id: string;
  title: string;
  description?: string;
  isDefault: number | boolean;
  diagramJson?: string;
  diagram?: WorkflowDiagramLayout | null;
  createdAt?: string;
  projectCount?: number;
  linkedStructureCount?: number;
  linkedTypeCount?: number;
  linkedFormCount?: number;
  linkedFormTitles?: string[];
  steps: WorkflowStep[];
}

export interface WorkflowLog {
  id: string;
  projectId: string;
  stepOrder: number;
  fromUserId: string;
  fromUserName?: string;
  fromUsername?: string;
  fromUserPosition?: string;
  toPositionId?: string;
  toPositionTitle?: string;
  action: string;
  comment?: string;
  createdAt: string;
}

export interface WorkflowTrackingAssignee {
  id: string;
  name: string;
  username: string;
  avatar?: string;
  phone?: string;
  role: string;
  positionTitle?: string;
  sources: string[];
}

export interface WorkflowTrackingStep extends WorkflowStep {
  assignees: WorkflowTrackingAssignee[];
}

export interface WorkflowTrackingItem {
  projectId: string;
  projectTitle: string;
  projectCode: string;
  workflowTrackingCode: string;
  recordKind?: 'PROJECT' | 'FORM';
  formId?: string | null;
  formTitle?: string | null;
  productionType?: string;
  budgetEstimated?: string;
  deadline?: string;
  deliveryDate?: string;
  isDeadlineExpired?: boolean;
  status: 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION';
  majorityResult: string;
  workflowId: string;
  workflowTitle: string;
  currentStepOrder: number;
  totalSteps: number;
  currentStepTitle?: string;
  currentTaskTitle?: string | null;
  currentStepActionType?: string;
  currentStructureId?: string | null;
  currentStructureTitle?: string | null;
  currentPositionId?: string | null;
  currentPositionIds?: string[];
  currentPositions?: Array<{ id: string; title: string; color?: string }>;
  currentPositionTitle?: string | null;
  currentPositionColor?: string;
  currentAssignees: WorkflowTrackingAssignee[];
  currentStepApprovalProgress?: WorkflowStepApprovalProgress | null;
  runtimeRouting?: RuntimeRoutingOverride | null;
  creatorId?: string | null;
  creatorName?: string;
  creatorUsername?: string;
  creatorPositionTitle?: string;
  createdAt: string;
  updatedAt: string;
  steps: WorkflowTrackingStep[];
  logs: WorkflowLog[];
}

export interface ProjectAttachment {
  id: string;
  projectId: string;
  fileName: string;
  fileSize: number;
  fileType?: string;
  data?: string;
  uploadedBy?: string;
  uploaderName?: string;
  createdAt: string;
}

export interface Project {
  id: string;
  title: string;
  code: string;
  description?: string;
  recordKind?: 'PROJECT' | 'FORM';
  formId?: string | null;
  formTitle?: string | null;
  formShowAttachments?: boolean;
  formFields?: FormFieldDefinition[];
  productionType?: string;
  projectTypeId?: string | null;
  projectTypeTitle?: string | null;
  location?: string;
  deadline?: string;
  deliveryDate?: string;
  isDeadlineExpired?: boolean;
  budgetEstimated?: string;
  status: 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION';
  majorityResult: 'PENDING' | 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION' | 'TIED';
  requirements: Record<string, any>;
  createdById?: string;
  creatorName?: string;
  workflowId?: string;
  workflowTitle?: string;
  hasWorkflow?: boolean;
  currentStepOrder?: number;
  currentTaskTitle?: string | null;
  currentPositionId?: string;
  currentPositionIds?: string[];
  currentPositions?: Array<{ id: string; title: string; color?: string }>;
  currentPositionTitle?: string;
  currentPositionColor?: string;
  currentAssignees?: WorkflowTrackingAssignee[];
  currentStepApprovalProgress?: WorkflowStepApprovalProgress | null;
  runtimeRouting?: RuntimeRoutingOverride | null;
  workflowTrackingCode?: string;
  workflowParticipatedCount?: number;
  workflowTotalParticipants?: number;
  isMyWorkflowTurn?: boolean;
  createdAt: string;
  updatedAt: string;
  
  // Attachments
  attachments?: ProjectAttachment[];
  attachmentCount?: number;

  // Council Member View
  hasVoted?: boolean;
  userVote?: {
    id: string;
    status: 'APPROVED' | 'REJECTED' | 'NEEDS_REVISION';
    reason?: string;
    votedAt: string;
  } | null;

  // Admin View
  allVotes?: Vote[];
  voteCounts?: {
    APPROVED: number;
    REJECTED: number;
    NEEDS_REVISION: number;
    total: number;
  };
  totalCouncilMembers?: number;

  // Workflow Details
  workflowSteps?: WorkflowStep[];
  workflowLogs?: WorkflowLog[];
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  senderRole?: 'ADMIN' | 'COUNCIL';
  senderPosition?: string;
  receiverId?: string | null;
  isGroup: number | boolean;
  content: string;
  projectId?: string | null;
  projectTitle?: string;
  createdAt: string;
}

export interface DashboardStats {
  totalProjects: number;
  totalCouncil: number;
  totalVotesCast: number;
  approvedMajority: number;
  revisionMajority: number;
  rejectedMajority: number;
  pendingMajority: number;
  userPendingCount: number;
  totalPositions?: number;
  activeWorkflows?: number;
}

export interface SystemSetting {
  key: string;
  value: string;
  description?: string;
  updatedAt: string;
}

export interface PasswordResetRequest {
  id: string;
  userId?: string;
  username: string;
  fullName?: string;
  phone?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  newPassword?: string;
  adminNote?: string;
  requestedAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedByName?: string;
}

export type SmsEventType =
  | 'PROJECT_CREATED'
  | 'PROJECT_APPROVED'
  | 'PROJECT_REJECTED'
  | 'PROJECT_NEEDS_REVISION'
  | 'NEW_VOTE_CAST'
  | 'PASSWORD_RESET';

export type SmsTargetType =
  | 'ALL_COUNCIL'
  | 'ALL_ADMINS'
  | 'ADMINS'
  | 'PROJECT_CREATOR'
  | 'REQUESTER'
  | 'PASSWORD_REQUESTER'
  | 'SPECIFIC_POSITIONS'
  | 'CUSTOM_NUMBERS';

export interface SmsRule {
  id: string;
  title: string;
  event?: SmsEventType;
  eventType: SmsEventType;
  target?: SmsTargetType;
  targetType: SmsTargetType;
  actorPositionIds?: string[]; // شرط سمت انجام‌دهنده رویداد (خالی یعنی هر سمتی)
  actorUserIds?: string[]; // شرط کاربر خاص انجام‌دهنده
  targetPositionIds?: string[];
  targetCustomNumbers?: string[];
  customPhones?: string;
  template?: string;
  messageTemplate: string;
  description?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface SmsLog {
  id: string;
  ruleId?: string;
  recipientPhone: string;
  recipientName?: string;
  message: string;
  event: string;
  eventType?: string;
  status: 'SENT' | 'FAILED' | 'SIMULATED' | 'TIMEOUT';
  providerResponse?: string;
  error?: string;
  createdAt: string;
  sentAt?: string;
}

export interface PublicSettings {
  login_title?: string;
  login_subtitle?: string;
  login_logo_url?: string | null;
  max_file_size_mb?: string;
  max_upload_size_mb?: string;
  auth_login_mode?: 'BOTH' | 'USERNAME_ONLY' | 'MOBILE_ONLY';
}

export interface UploadProgressInfo {
  percent: number;
  loaded: number;
  total: number;
  speed: number; // bytes per second
}

export interface UserNotification {
  id: string;
  userId: string;
  projectId?: string | null;
  projectTitle?: string | null;
  projectCode?: string | null;
  workflowTrackingCode?: string | null;
  workflowId?: string | null;
  ruleId?: string | null;
  channel: 'PUSH' | 'CARTABLE';
  title: string;
  message: string;
  severity?: 'info' | 'success' | 'warning' | 'danger';
  actorId?: string | null;
  actorName?: string | null;
  stepOrder?: number | null;
  eventType?: string | null;
  isRead: boolean;
  isDismissed: boolean;
  pushDelivered: boolean;
  createdAt: string;
}

