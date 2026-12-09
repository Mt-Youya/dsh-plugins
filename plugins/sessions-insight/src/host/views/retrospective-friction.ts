/**
 * Deterministic friction signal analysis, 8-category failure root-cause
 * classification, 3-way retry detection, user correction detection, and
 * evidence-backed actionable recommendations.
 *
 * Adapted from the rule taxonomy of `GreenLv/dsh-session-insights` and
 * generalized to work across every source in the unified IR.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/host/retrospective-friction
 */

import type { Session, ToolCall } from "@cyrusdoyle/dsh-session-contract"

import type {
  DshTelemetrySummary,
  FailureCause,
  FailureCauseBreakdown,
  FrictionSignal,
  FrictionSummary,
  RecommendationItem,
} from "../../protocol/retrospective-friction.ts"
import type { ProjectBreakdown } from "../../protocol/retrospective.ts"

const FAILURE_CAUSE_RULES: readonly (readonly [FailureCause, RegExp])[] = [
  [
    "permission_boundary",
    /(?:permission denied|operation not permitted|access is denied|outside (?:the )?sandbox|requires escalated permissions|EACCES|approval (?:was )?rejected|user rejected)/i,
  ],
  ["timeout", /(?:timed? out|timeout expired|TimeoutExpired)/i],
  [
    "missing_dependency",
    /(?:ModuleNotFoundError|No module named|command not found|is not recognized as the name|ImportError)/i,
  ],
  ["encoding_locale", /(?:Unicode(?:Encode|Decode|Translate)?Error|codec can't encode|invalid utf-?8)/i],
  ["shell_syntax", /(?:ParserError|SyntaxError|unexpected token|parse error)/i],
  ["missing_path", /(?:cannot find path|no such file or directory|path does not exist|ENOENT|找不到路径)/i],
  [
    "network_auth",
    /(?:authentication failed|permission denied \(publickey\)|could not resolve host|connection refused|proxy error|HTTP (?:401|403|407))/i,
  ],
  ["test_validation", /(?:\bFAILED\b|tests? failed|validation failed|AssertionError|doctor.*failure)/i],
]

const DIAGNOSTIC_COMMAND_RE =
  /(?:\b(?:Test-Path|Get-Command|where\.exe|git\s+diff\s+--quiet|git\s+rev-parse|rg\b|grep\b|Select-String)\b)/i

const STATE_CHANGE_COMMAND_RE =
  /(?:\b(?:apply_patch|install|pip\s+install|npm\s+install|pnpm\s+install|git\s+(?:pull|fetch|merge|rebase)|New-Item|Set-Content|Copy-Item|Move-Item|Remove-Item|mkdir|touch)\b)/i

const STATE_CHANGE_TOOLS = new Set([
  "apply_patch",
  "edit_file",
  "write_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
  "edit",
  "write",
  "notebookedit",
])

const POLLING_TOOLS = new Set(["wait", "wait_agent", "wait_threads", "write_stdin", "command_status"])

const TRANSPORT_ARG_KEYS = new Set([
  "sandbox_permissions",
  "justification",
  "prefix_rule",
  "yield_time_ms",
  "max_output_tokens",
])

const CORRECTION_RE =
  /(?:\b(?:no|not that|instead|wrong|stop|actually|rather than|misunderstood)\b|不要|不是这样|不对|错了|改为|重新|你误解|别这样)/i

export interface SessionFriction {
  structuredFailures: number
  diagnosticNonZero: number
  permissionBlocks: number
  userCorrections: number
  userMessages: number
  unchangedRetries: number
  stateChangeRetries: number
  pollingRetries: number
  llmRetries: number
  longRunning: boolean
  failureCauses: Map<FailureCause, number>
  failureTools: Map<string, number>
}

function inc<K>(map: Map<K, number>, key: K, delta = 1): void {
  map.set(key, (map.get(key) ?? 0) + delta)
}

function textOf(value: unknown, limit = 3000): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value.slice(0, limit)
  try {
    return JSON.stringify(value).slice(0, limit)
  } catch {
    return String(value).slice(0, limit)
  }
}

function canonicalFingerprint(name: string, input: unknown): string {
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const entries = Object.entries(input as Record<string, unknown>)
      .filter(([key]) => !TRANSPORT_ARG_KEYS.has(key))
      .toSorted(([a], [b]) => a.localeCompare(b))
    try {
      return `${name}\0${JSON.stringify(Object.fromEntries(entries)).slice(0, 1500)}`
    } catch {
      return `${name}\0[unserializable]`
    }
  }
  return `${name}\0${textOf(input, 1500)}`
}

function normalizedToolName(raw: string): string {
  return raw.split(/[.:/]/).at(-1)?.toLowerCase() ?? raw.toLowerCase()
}

/** Classify one failed tool call into one of the 8 root causes (or `other`). */
export function classifyFailureCause(call: ToolCall, outputText: string): FailureCause {
  if (call.outcomeDetail === "permission_denied") return "permission_boundary"
  for (const [cause, pattern] of FAILURE_CAUSE_RULES) {
    if (pattern.test(outputText)) return cause
  }
  return "other"
}

/** Analyze friction signals for a single parsed session. */
export function analyzeSessionFriction(session: Session, activeMs: number): SessionFriction {
  const failureCauses = new Map<FailureCause, number>()
  const failureTools = new Map<string, number>()
  const fingerprintCounts = new Map<string, number>()
  const lastFailedEpoch = new Map<string, number>()
  const seenToolIds = new Set<string>()

  let structuredFailures = 0
  let diagnosticNonZero = 0
  let permissionBlocks = 0
  let userCorrections = 0
  let userMessages = 0
  let unchangedRetries = 0
  let stateChangeRetries = 0
  let pollingRetries = 0
  let epoch = 0

  for (const turn of session.turns) {
    const humanText = turn.userInput
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .join("\n")
    if (humanText !== "") {
      userMessages += 1
      if (userMessages > 1 && CORRECTION_RE.test(humanText)) {
        userCorrections += 1
      }
    }

    turn.toolCalls.forEach((call, ordinal) => {
      const dedupeKey = call.id === "" ? `anon:${turn.index}:${ordinal}` : call.id
      if (seenToolIds.has(dedupeKey)) return
      seenToolIds.add(dedupeKey)

      const name = call.name.trim() || "unknown"
      const shortName = normalizedToolName(name)
      const argText = textOf(call.input, 2000)
      const outText = textOf(call.output, 3000)
      const fp = canonicalFingerprint(name, call.input)
      const seenCount = (fingerprintCounts.get(fp) ?? 0) + 1
      fingerprintCounts.set(fp, seenCount)

      const isPolling = POLLING_TOOLS.has(shortName)
      const isDiagnostic = DIAGNOSTIC_COMMAND_RE.test(argText)
      const isStateChange = STATE_CHANGE_TOOLS.has(shortName) || STATE_CHANGE_COMMAND_RE.test(argText)

      // Recovery, cancellation, and approval non-grants are not confirmed execution failures.
      const isNonFailureOutcome =
        call.outcomeDetail === "recovery_outcome_unknown" ||
        call.outcomeDetail === "recovery_not_started" ||
        call.outcomeDetail === "cancelled" ||
        call.outcomeDetail === "approval_cancelled" ||
        call.outcomeDetail === "approval_unavailable"

      if (isPolling && seenCount > 1) {
        pollingRetries += 1
      } else if (!isNonFailureOutcome) {
        const failedAtEpoch = lastFailedEpoch.get(fp)
        if (failedAtEpoch !== undefined) {
          if (failedAtEpoch < epoch) stateChangeRetries += 1
          else unchangedRetries += 1
        }
      }

      if (isNonFailureOutcome) {
        lastFailedEpoch.delete(fp)
        return
      }

      if (call.status === "error") {
        if (isDiagnostic && call.outcomeDetail !== "permission_denied") {
          diagnosticNonZero += 1
          return
        }
        structuredFailures += 1
        inc(failureTools, name)
        const cause = classifyFailureCause(call, outText)
        inc(failureCauses, cause)
        if (cause === "permission_boundary") permissionBlocks += 1
        lastFailedEpoch.set(fp, epoch)
        return
      }

      if (call.status === "ok" && isStateChange) {
        epoch += 1
      }
    })
  }

  return {
    structuredFailures,
    diagnosticNonZero,
    permissionBlocks,
    userCorrections,
    userMessages,
    unchangedRetries,
    stateChangeRetries,
    pollingRetries,
    llmRetries: session.dshEvents?.llmRetries ?? 0,
    longRunning: activeMs >= 1_800_000,
    failureCauses,
    failureTools,
  }
}

/** Aggregate per-session friction into a report-level summary and recommendations. */
export function aggregateFriction(
  items: readonly SessionFriction[],
  projects: readonly ProjectBreakdown[],
  dshTelemetry: DshTelemetrySummary,
): FrictionSummary {
  const causeMap = new Map<FailureCause, number>()
  const failToolMap = new Map<string, number>()

  let structuredFailures = 0
  let diagnosticNonZero = 0
  let permissionBlocks = 0
  let userCorrections = 0
  let userMessages = 0
  let unchanged = 0
  let afterStateChange = 0
  let polling = 0
  let longRunningSessions = 0

  let sessFailures = 0
  let sessUnchanged = 0
  let sessStateChange = 0
  let sessPolling = 0
  let sessPermission = 0
  let sessCorrections = 0
  let sessLlmRetries = 0

  for (const item of items) {
    structuredFailures += item.structuredFailures
    diagnosticNonZero += item.diagnosticNonZero
    permissionBlocks += item.permissionBlocks
    userCorrections += item.userCorrections
    userMessages += item.userMessages
    unchanged += item.unchangedRetries
    afterStateChange += item.stateChangeRetries
    polling += item.pollingRetries
    if (item.longRunning) longRunningSessions += 1

    if (item.structuredFailures > 0) sessFailures += 1
    if (item.unchangedRetries > 0) sessUnchanged += 1
    if (item.stateChangeRetries > 0) sessStateChange += 1
    if (item.pollingRetries > 0) sessPolling += 1
    if (item.permissionBlocks > 0) sessPermission += 1
    if (item.userCorrections > 0) sessCorrections += 1
    if (item.llmRetries > 0) sessLlmRetries += 1

    for (const [cause, count] of item.failureCauses) inc(causeMap, cause, count)
    for (const [tool, count] of item.failureTools) inc(failToolMap, tool, count)
  }

  const topFailTools = [...failToolMap.entries()]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name]) => name)

  const failureCauses: FailureCauseBreakdown[] = [...causeMap.entries()]
    .map(([cause, count]) => ({ cause, count }))
    .toSorted((a, b) => b.count - a.count || a.cause.localeCompare(b.cause))

  const signals: FrictionSignal[] = []
  const pushSignal = (
    kind: FrictionSignal["kind"],
    count: number,
    affectedSessions: number,
    topTools?: string[],
  ): void => {
    if (count <= 0) return
    signals.push({
      kind,
      count,
      affectedSessions,
      ...(topTools !== undefined && topTools.length > 0 ? { topTools } : {}),
    })
  }

  pushSignal("tool_failures", structuredFailures, sessFailures, topFailTools)
  pushSignal("unchanged_retries", unchanged, sessUnchanged)
  pushSignal("permission_blocks", permissionBlocks, sessPermission)
  pushSignal("user_corrections", userCorrections, sessCorrections)
  pushSignal("state_change_retries", afterStateChange, sessStateChange)
  pushSignal("polling_retries", polling, sessPolling)
  pushSignal("llm_retries", dshTelemetry.llmRetries, sessLlmRetries)

  const correctionRate = userMessages > 0 ? Math.round((userCorrections / userMessages) * 1000) / 1000 : 0

  const recommendations: RecommendationItem[] = []
  if (structuredFailures > 0 || unchanged > 0) {
    recommendations.push({
      id: "verification",
      priority: "high",
      evidence: { failures: structuredFailures, retries: unchanged },
    })
  }
  if (permissionBlocks > 0 || dshTelemetry.deniedApprovals > 0) {
    recommendations.push({
      id: "permissions",
      priority: "high",
      evidence: { blocks: Math.max(permissionBlocks, dshTelemetry.deniedApprovals) },
    })
  }
  if (userCorrections >= 2 && correctionRate >= 0.12) {
    recommendations.push({
      id: "task_contract",
      priority: "high",
      evidence: { corrections: userCorrections, ratePct: Math.round(correctionRate * 100) },
    })
  }
  if (longRunningSessions > 0 || dshTelemetry.cancelledCalls > 0) {
    recommendations.push({
      id: "checkpoints",
      priority: "medium",
      evidence: { longSessions: longRunningSessions, cancelled: dshTelemetry.cancelledCalls },
    })
  }
  const topProject = projects[0]
  if (topProject !== undefined && topProject.sessions >= 5) {
    recommendations.push({
      id: "reusable_skill",
      priority: "medium",
      evidence: { project: topProject.label, sessions: topProject.sessions },
    })
  }

  return {
    structuredFailures,
    diagnosticNonZero,
    permissionBlocks,
    userCorrections,
    userMessages,
    correctionRate,
    retries: { unchanged, afterStateChange, polling },
    failureCauses,
    signals,
    recommendations,
  }
}
