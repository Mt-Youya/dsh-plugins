import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zstdCompressSync } from "node:zlib"

import { readDshSession } from "@cyrusdoyle/dsh-session-readers"
import { afterEach, describe, expect, it } from "vitest"

let scratch: string | undefined

afterEach(() => {
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
  scratch = undefined
})

let clock = 0
function at(): number {
  clock += 1
  return Date.UTC(2026, 6, 1, 10, 0, clock)
}

function event(seq: number, type: string, data: Record<string, unknown>): unknown {
  return { type, seq, time: at(), data }
}

function writeLog(lines: unknown[]): string {
  scratch = mkdtempSync(join(tmpdir(), "dsh-ext-"))
  const dir = join(scratch, "s-ext")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "session.v4.jsonl.zstd")
  const text = `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`
  writeFileSync(file, zstdCompressSync(Buffer.from(text)))
  return file
}

describe("DSH 0.2.1/0.2.2+ extended event parsing", () => {
  it("classifies recovery, cancellation, approval non-grant, permission denial, PTC, jobs, cwd, retries and team", async () => {
    const file = writeLog([
      {
        type: "session",
        version: 4,
        id: "s-ext",
        createdAt: at(),
        cwd: "/work/repo",
        isSeeded: false,
        delegationDepth: 0,
      },
      event(1, "turn/start", { turn: 1 }),
      event(2, "user/message", {
        turn: 1,
        step: 1,
        role: "user",
        content: [{ type: "text", text: "run checks" }],
        source: { kind: "user" },
      }),
      // 1. Host recovery: TOOL_OUTCOME_UNKNOWN -> status unknown, not error.
      event(3, "tool/call", { callId: "c-rec", name: "shell", arguments: '{"command":"build"}' }),
      event(4, "tool/result", {
        message: { toolCallId: "c-rec", isError: true, content: [{ type: "text", text: "outcome missing" }] },
        error: { code: "TOOL_OUTCOME_UNKNOWN" },
      }),
      // 2. Caller cancellation: ABORTED -> status unknown, not error.
      event(5, "tool/call", { callId: "c-abort", name: "shell", arguments: '{"command":"long"}' }),
      event(6, "tool/result", {
        message: { toolCallId: "c-abort", isError: true, content: [{ type: "text", text: "cancelled" }] },
        error: { info: { code: "ABORTED" } },
      }),
      // 3. Approval unavailable -> status unknown, not error.
      event(7, "tool/call", { callId: "c-apv", name: "shell", arguments: '{"command":"rm -rf"}' }),
      event(8, "tool/result", {
        message: { toolCallId: "c-apv", isError: true, content: [{ type: "text", text: "no channel" }] },
        error: { code: "APPROVAL_UNAVAILABLE" },
      }),
      // 4. Approval rejected via approval/asked + approval/decided -> permission_denied error.
      event(9, "tool/call", { callId: "c-rej", name: "shell", arguments: '{"command":"sudo"}' }),
      event(10, "approval/asked", { id: "apv-1", callId: "c-rej" }),
      event(11, "approval/decided", { id: "apv-1", outcome: "rejected" }),
      event(12, "tool/result", {
        message: { toolCallId: "c-rej", isError: true, content: [{ type: "text", text: "user rejected" }] },
      }),
      // 5. Inner PTC dispatch call + result.
      event(13, "tool/ptc-dispatch-start", {
        subCallId: "sub-1",
        rootCallId: "c-rec",
        parentCallId: "c-rec",
        name: "read_file",
        arguments: '{"path":"a.ts"}',
      }),
      event(14, "tool/ptc-dispatch", {
        subCallId: "sub-1",
        rootCallId: "c-rec",
        parentCallId: "c-rec",
        name: "read_file",
        isError: true,
        content: [{ type: "text", text: "ENOENT" }],
      }),
      // 6. LLM retries, background jobs, cwd change, and team roster/tasks.
      event(15, "llm/retry", { retryId: "r-1" }),
      event(16, "llm/retry", { retryId: "r-1" }),
      event(17, "job/registered", { jobId: "j-1", kind: "shell" }),
      event(18, "job/settled", { jobId: "j-1", status: "completed" }),
      event(19, "job/registered", { jobId: "j-2", kind: "shell" }),
      event(20, "working-directory/change", { cwd: "/work/repo/sub" }),
      event(21, "working-directory/change", { cwd: "/work/repo/sub" }),
      event(22, "team/member", { member: { id: "m-1", phase: "active" } }),
      event(23, "team/task", { task: { id: "tk-1", status: "completed" } }),
      event(24, "turn/end", { turn: 1, reason: { kind: "completed" } }),
    ])

    const { session } = await readDshSession(file, { projection: { absent: "missing" } })
    const calls = session.turns[0]!.toolCalls
    const byId = new Map(calls.map((c) => [c.id, c]))

    expect(byId.get("c-rec")).toMatchObject({
      status: "unknown",
      outcomeDetail: "recovery_outcome_unknown",
      errorCode: "TOOL_OUTCOME_UNKNOWN",
    })
    expect(byId.get("c-abort")).toMatchObject({
      status: "unknown",
      outcomeDetail: "cancelled",
      errorCode: "ABORTED",
    })
    expect(byId.get("c-apv")).toMatchObject({
      status: "unknown",
      outcomeDetail: "approval_unavailable",
      errorCode: "APPROVAL_UNAVAILABLE",
    })
    expect(byId.get("c-rej")).toMatchObject({
      status: "error",
      outcomeDetail: "permission_denied",
    })
    expect(byId.get("sub-1")).toMatchObject({
      status: "error",
      inner: true,
    })

    expect(session.dshEvents).toEqual({
      recoveryOutcomeUnknown: 1,
      recoveryNotStarted: 0,
      cancelledCalls: 1,
      approvalCancelled: 0,
      approvalUnavailable: 1,
      permissionDenied: 1,
      deniedApprovals: 1,
      innerCalls: 1,
      innerFailures: 1,
      llmRetries: 2,
      llmRetryChains: 1,
      jobsRegistered: 2,
      jobsCompleted: 1,
      jobsFailed: 0,
      jobsKilled: 0,
      jobsPending: 1,
      cwdChanges: 1,
      teamMembers: 1,
      teamTasks: 1,
    })
  })
})
