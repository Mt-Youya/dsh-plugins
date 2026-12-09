/**
 * Wire types and runtime guards for friction signals, failure root-cause
 * analysis, actionable recommendations, and aggregated DSH lifecycle telemetry.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/protocol/retrospective-friction
 */

import type { DshEventTelemetry } from "@cyrusdoyle/dsh-session-contract"

/** Eight structured failure root-cause categories plus fallback `other`. */
export const FAILURE_CAUSES = [
  "permission_boundary",
  "timeout",
  "missing_dependency",
  "encoding_locale",
  "shell_syntax",
  "missing_path",
  "network_auth",
  "test_validation",
  "other",
] as const

export type FailureCause = (typeof FAILURE_CAUSES)[number]

/** Friction signal categories surfaced in retrospective reports. */
export const FRICTION_SIGNAL_KINDS = [
  "tool_failures",
  "unchanged_retries",
  "state_change_retries",
  "polling_retries",
  "permission_blocks",
  "user_corrections",
  "llm_retries",
] as const

export type FrictionSignalKind = (typeof FRICTION_SIGNAL_KINDS)[number]

/** Evidence-backed actionable recommendation keys. */
export const RECOMMENDATION_IDS = [
  "verification",
  "permissions",
  "task_contract",
  "checkpoints",
  "reusable_skill",
] as const

export type RecommendationId = (typeof RECOMMENDATION_IDS)[number]

export interface FailureCauseBreakdown {
  cause: FailureCause
  count: number
}

export interface RetryClassification {
  unchanged: number
  afterStateChange: number
  polling: number
}

export interface FrictionSignal {
  kind: FrictionSignalKind
  count: number
  affectedSessions: number
  topTools?: string[]
}

export interface RecommendationItem {
  id: RecommendationId
  priority: "high" | "medium"
  evidence: Record<string, number | string>
}

export interface FrictionSummary {
  structuredFailures: number
  diagnosticNonZero: number
  permissionBlocks: number
  userCorrections: number
  userMessages: number
  correctionRate: number
  retries: RetryClassification
  failureCauses: FailureCauseBreakdown[]
  signals: FrictionSignal[]
  recommendations: RecommendationItem[]
}

/** Aggregated DSH 0.2.1/0.2.2+ lifecycle telemetry across sessions. */
export type DshTelemetrySummary = DshEventTelemetry

const FAILURE_CAUSE_SET = new Set<string>(FAILURE_CAUSES)
const FRICTION_KIND_SET = new Set<string>(FRICTION_SIGNAL_KINDS)
const RECOMMENDATION_ID_SET = new Set<string>(RECOMMENDATION_IDS)

function isObj(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0
}

function isNonNegNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function isFailureCauseBreakdown(value: unknown): value is FailureCauseBreakdown {
  return (
    isObj(value) && typeof value.cause === "string" && FAILURE_CAUSE_SET.has(value.cause) && isNonNegInt(value.count)
  )
}

function isRetryClassification(value: unknown): value is RetryClassification {
  return (
    isObj(value) && isNonNegInt(value.unchanged) && isNonNegInt(value.afterStateChange) && isNonNegInt(value.polling)
  )
}

function isFrictionSignal(value: unknown): value is FrictionSignal {
  return (
    isObj(value) &&
    typeof value.kind === "string" &&
    FRICTION_KIND_SET.has(value.kind) &&
    isNonNegInt(value.count) &&
    isNonNegInt(value.affectedSessions) &&
    (value.topTools === undefined ||
      (Array.isArray(value.topTools) && value.topTools.every((item) => typeof item === "string")))
  )
}

function isRecommendationItem(value: unknown): value is RecommendationItem {
  if (
    !isObj(value) ||
    typeof value.id !== "string" ||
    !RECOMMENDATION_ID_SET.has(value.id) ||
    (value.priority !== "high" && value.priority !== "medium") ||
    !isObj(value.evidence)
  )
    return false
  return Object.values(value.evidence).every((item) => typeof item === "number" || typeof item === "string")
}

export function isFrictionSummary(value: unknown): value is FrictionSummary {
  return (
    isObj(value) &&
    isNonNegInt(value.structuredFailures) &&
    isNonNegInt(value.diagnosticNonZero) &&
    isNonNegInt(value.permissionBlocks) &&
    isNonNegInt(value.userCorrections) &&
    isNonNegInt(value.userMessages) &&
    isNonNegNum(value.correctionRate) &&
    isRetryClassification(value.retries) &&
    Array.isArray(value.failureCauses) &&
    value.failureCauses.every(isFailureCauseBreakdown) &&
    Array.isArray(value.signals) &&
    value.signals.every(isFrictionSignal) &&
    Array.isArray(value.recommendations) &&
    value.recommendations.every(isRecommendationItem)
  )
}

const TELEMETRY_KEYS: readonly (keyof DshTelemetrySummary)[] = [
  "recoveryOutcomeUnknown",
  "recoveryNotStarted",
  "cancelledCalls",
  "approvalCancelled",
  "approvalUnavailable",
  "permissionDenied",
  "deniedApprovals",
  "innerCalls",
  "innerFailures",
  "llmRetries",
  "llmRetryChains",
  "jobsRegistered",
  "jobsCompleted",
  "jobsFailed",
  "jobsKilled",
  "jobsPending",
  "cwdChanges",
  "teamMembers",
  "teamTasks",
]

export function emptyDshTelemetry(): DshTelemetrySummary {
  return {
    recoveryOutcomeUnknown: 0,
    recoveryNotStarted: 0,
    cancelledCalls: 0,
    approvalCancelled: 0,
    approvalUnavailable: 0,
    permissionDenied: 0,
    deniedApprovals: 0,
    innerCalls: 0,
    innerFailures: 0,
    llmRetries: 0,
    llmRetryChains: 0,
    jobsRegistered: 0,
    jobsCompleted: 0,
    jobsFailed: 0,
    jobsKilled: 0,
    jobsPending: 0,
    cwdChanges: 0,
    teamMembers: 0,
    teamTasks: 0,
  }
}

export function isDshTelemetrySummary(value: unknown): value is DshTelemetrySummary {
  if (!isObj(value)) return false
  return TELEMETRY_KEYS.every((key) => isNonNegInt(value[key]))
}
