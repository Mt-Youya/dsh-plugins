/**
 * Pairing DSH tool calls with their results, including DSH 0.2.1/0.2.2+
 * structured recovery, cancellation, approval non-grant, permission denial,
 * and nested PTC dispatch events.
 *
 * Pairing by id — never by order or by turn — survives retries and parallel
 * calls. Recovery (`TOOL_OUTCOME_UNKNOWN`, `TOOL_NOT_STARTED`), caller
 * cancellation (`ABORTED`, `ABORTED_BEFORE_DISPATCH`), and approval non-grants
 * (`APPROVAL_CANCELLED`, `APPROVAL_UNAVAILABLE`) settle as `status: "unknown"`
 * with a structured `outcomeDetail` so they are never miscounted as execution
 * failures.
 */

import type { ToolCall, ToolOutcomeDetail } from "@cyrusdoyle/dsh-session-contract"

import { arrayField, booleanField, isObject, type JsonObject, objectField, stringField } from "./records.ts"

const RECOVERY_CODES: Readonly<Record<string, ToolOutcomeDetail>> = {
  TOOL_OUTCOME_UNKNOWN: "recovery_outcome_unknown",
  TOOL_NOT_STARTED: "recovery_not_started",
}

const CANCELLED_CODES = new Set(["ABORTED", "ABORTED_BEFORE_DISPATCH"])
const APPROVAL_NON_GRANT_CODES: Readonly<Record<string, ToolOutcomeDetail>> = {
  APPROVAL_CANCELLED: "approval_cancelled",
  APPROVAL_UNAVAILABLE: "approval_unavailable",
}
const PERMISSION_DENIED_CODES = new Set(["FS_SANDBOX_DENIED", "AUTO_REVIEW_DENIED", "APPROVAL_REJECTED"])

/** One assembled call, possibly still open. */
interface Pending {
  id: string
  name: string
  input: unknown
  startedAt: number
  output?: unknown
  status: "ok" | "error" | "unknown"
  outcomeDetail?: ToolOutcomeDetail
  errorCode?: string
  inner?: boolean
  endedAt?: number
}

/** Counters extracted from tool and approval lifecycle events. */
export interface ToolLedgerStats {
  recoveryOutcomeUnknown: number
  recoveryNotStarted: number
  cancelledCalls: number
  approvalCancelled: number
  approvalUnavailable: number
  permissionDenied: number
  deniedApprovals: number
  innerCalls: number
  innerFailures: number
}

function parseArguments(raw: string | undefined): unknown {
  if (raw === undefined) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function resultOutput(message: JsonObject | undefined): unknown {
  const blocks = arrayField(message, "content")
  if (blocks === undefined) return undefined
  const texts: string[] = []
  for (const block of blocks) {
    if (!isObject(block)) continue
    if (stringField(block, "type") !== "text") continue
    const text = stringField(block, "text")
    if (text !== undefined) texts.push(text)
  }
  if (texts.length === 0) return undefined
  return texts.length === 1 ? texts[0] : texts
}

function extractErrorCode(errorObj: JsonObject | undefined): string | undefined {
  if (errorObj === undefined) return undefined
  const direct = stringField(errorObj, "code")
  if (direct !== undefined && direct !== "") return direct
  const info = objectField(errorObj, "info")
  const nested = stringField(info, "code")
  return nested !== undefined && nested !== "" ? nested : undefined
}

/** Accumulates the calls and approval outcomes of one session. */
export class DshToolLedger {
  private readonly calls: Pending[] = []
  private readonly byId = new Map<string, Pending>()
  private readonly approvals = new Map<string, string>()
  private readonly deniedCalls = new Set<string>()
  private readonly deniedApprovalIds = new Set<string>()
  private readonly settledIds = new Set<string>()
  private readonly recoveryIds = new Set<string>()
  private orphanResults = 0
  private errorResults = 0
  private recoveryOutcomeUnknown = 0
  private recoveryNotStarted = 0
  private cancelledCalls = 0
  private approvalCancelled = 0
  private approvalUnavailable = 0
  private permissionDenied = 0
  private deniedApprovals = 0
  private innerCalls = 0
  private innerFailures = 0

  /** Track an `approval/asked` event mapping approval id → tool call id. */
  recordApprovalAsked(data: JsonObject): void {
    const approvalId = stringField(data, "id")
    const callId = stringField(data, "callId")
    if (approvalId !== undefined && callId !== undefined) {
      this.approvals.set(approvalId, callId)
    }
  }

  /** Track an `approval/decided` event and remember human rejections. */
  recordApprovalDecided(data: JsonObject): void {
    const approvalId = stringField(data, "id")
    const outcome = stringField(data, "outcome")?.toLowerCase()
    if (approvalId === undefined || outcome === undefined) return
    const callId = this.approvals.get(approvalId)
    if (outcome === "rejected" || outcome === "denied") {
      if (!this.deniedApprovalIds.has(approvalId)) {
        this.deniedApprovalIds.add(approvalId)
        this.deniedApprovals += 1
      }
      if (callId !== undefined) this.deniedCalls.add(callId)
    } else if ((outcome === "approved" || outcome === "allowed") && callId !== undefined) {
      this.deniedCalls.delete(callId)
    }
  }

  /** Register one `tool/call` (or inner `tool/ptc-dispatch-start`). */
  addCall(data: JsonObject, at: number, inner = false): string | undefined {
    const id = stringField(data, inner ? "subCallId" : "callId")
    const name = stringField(data, "name")
    if (id === undefined || name === undefined) return undefined
    const existing = this.byId.get(id)
    if (existing !== undefined) return id
    const rawArgs = stringField(data, "arguments")
    const input = rawArgs !== undefined ? parseArguments(rawArgs) : (data.arguments ?? data.input)
    const call: Pending = {
      id,
      name,
      input,
      startedAt: at,
      status: "unknown",
      ...(inner ? { inner: true } : {}),
    }
    this.calls.push(call)
    this.byId.set(id, call)
    if (inner) this.innerCalls += 1
    return id
  }

  /** Attach one `tool/result` (or inner `tool/ptc-dispatch`) to its call. */
  addResult(data: JsonObject, at: number, inner = false): boolean {
    const message = inner ? data : objectField(data, "message")
    const id = inner ? stringField(data, "subCallId") : stringField(message, "toolCallId")
    if (id === undefined) {
      this.orphanResults += 1
      return false
    }
    const call = this.byId.get(id)
    if (call === undefined) {
      this.orphanResults += 1
      return false
    }

    const errorObj = objectField(data, "error")
    const errorCode = extractErrorCode(errorObj)
    call.output = resultOutput(message) ?? (errorObj !== undefined ? stringField(errorObj, "message") : undefined)
    call.endedAt = at
    if (errorCode !== undefined) call.errorCode = errorCode

    // 1. Official host recovery results: uncertainty records, never execution failures.
    const recoveryDetail = errorCode === undefined ? undefined : RECOVERY_CODES[errorCode]
    if (recoveryDetail !== undefined) {
      if (!this.settledIds.has(id) && !this.recoveryIds.has(id)) {
        this.recoveryIds.add(id)
        call.status = "unknown"
        call.outcomeDetail = recoveryDetail
        if (recoveryDetail === "recovery_outcome_unknown") this.recoveryOutcomeUnknown += 1
        else this.recoveryNotStarted += 1
      }
      return true
    }

    this.settledIds.add(id)

    // 2. Caller cancellation: neither success nor execution failure.
    if (errorCode !== undefined && CANCELLED_CODES.has(errorCode)) {
      call.status = "unknown"
      call.outcomeDetail = "cancelled"
      this.cancelledCalls += 1
      return true
    }

    // 3. Approval non-grants: call did not execute, never a failure or human rejection.
    const approvalDetail = errorCode === undefined ? undefined : APPROVAL_NON_GRANT_CODES[errorCode]
    if (approvalDetail !== undefined) {
      call.status = "unknown"
      call.outcomeDetail = approvalDetail
      if (approvalDetail === "approval_cancelled") this.approvalCancelled += 1
      else this.approvalUnavailable += 1
      return true
    }

    // 4. Explicit permission denial / sandbox denial / human rejection.
    const permissionDenied =
      (errorCode !== undefined && PERMISSION_DENIED_CODES.has(errorCode)) || this.deniedCalls.has(id)
    if (permissionDenied) {
      call.status = "error"
      call.outcomeDetail = "permission_denied"
      this.errorResults += 1
      this.permissionDenied += 1
      if (call.inner) this.innerFailures += 1
      return true
    }

    // 5. Ordinary success / execution error.
    const isError =
      booleanField(message, "isError") === true || (errorObj !== undefined && Object.keys(errorObj).length > 0)
    call.status = isError ? "error" : "ok"
    if (isError) {
      this.errorResults += 1
      if (call.inner) this.innerFailures += 1
    }
    return true
  }

  /** Results that named no call of this session. */
  get orphans(): number {
    return this.orphanResults
  }

  /** Results that reported a confirmed execution error or permission denial. */
  get errors(): number {
    return this.errorResults
  }

  /** Calls that received a result. */
  get paired(): number {
    let count = 0
    for (const call of this.calls) if (call.endedAt !== undefined) count += 1
    return count
  }

  /** Calls recorded so far. */
  get size(): number {
    return this.calls.length
  }

  /** Structured DSH 0.2.1/0.2.2+ tool outcome stats. */
  stats(): ToolLedgerStats {
    return {
      recoveryOutcomeUnknown: this.recoveryOutcomeUnknown,
      recoveryNotStarted: this.recoveryNotStarted,
      cancelledCalls: this.cancelledCalls,
      approvalCancelled: this.approvalCancelled,
      approvalUnavailable: this.approvalUnavailable,
      permissionDenied: this.permissionDenied,
      deniedApprovals: this.deniedApprovals,
      innerCalls: this.innerCalls,
      innerFailures: this.innerFailures,
    }
  }

  /** Materialize one call, or undefined when the id is unknown. */
  get(id: string): ToolCall | undefined {
    const call = this.byId.get(id)
    if (call === undefined) return undefined
    const out: ToolCall = {
      id: call.id,
      name: call.name,
      input: call.input,
      status: call.status,
      startedAt: call.startedAt,
    }
    if (call.output !== undefined) out.output = call.output
    if (call.endedAt !== undefined) out.endedAt = call.endedAt
    if (call.outcomeDetail !== undefined) out.outcomeDetail = call.outcomeDetail
    if (call.errorCode !== undefined) out.errorCode = call.errorCode
    if (call.inner === true) out.inner = true
    return out
  }

  /** Materialize the calls one turn issued, in call order. */
  callsOf(ids: readonly string[]): ToolCall[] {
    const out: ToolCall[] = []
    for (const id of ids) {
      const call = this.get(id)
      if (call !== undefined) out.push(call)
    }
    return out
  }
}
