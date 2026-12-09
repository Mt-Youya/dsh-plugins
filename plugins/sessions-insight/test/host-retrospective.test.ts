import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import type { Session, Source } from "@cyrusdoyle/dsh-session-contract"
import { describe, expect, it } from "vitest"

import {
  COMMAND_NAME,
  formatRetrospectiveMarkdown,
  parseCommandArgs,
  registerRetrospectiveCommand,
} from "../src/host/commands/retrospective-command.ts"
import { createRoutes } from "../src/host/http/routes.ts"
import type { SearchCandidate, SessionSource } from "../src/host/sources/source.ts"
import { analyzeSessionFriction } from "../src/host/views/retrospective-friction.ts"
import { buildRetrospective } from "../src/host/views/retrospective.ts"
import { isRetrospectiveValue, parseRetrospectiveQuery, RETROSPECTIVE_PATH } from "../src/protocol/retrospective.ts"
import { redactText, sanitizeRetrospectiveForExport } from "../src/shared/privacy-redact.ts"

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0)

function makeSession(input: {
  id: string
  source: Source
  workdir: string
  title?: string
  startedAt: number
  endedAt: number
  userInput: string
  toolCalls?: Session["turns"][number]["toolCalls"]
  usage?: Session["turns"][number]["usage"]
  subagents?: string[]
}): Session {
  return {
    id: input.id,
    source: input.source,
    workdir: input.workdir,
    ...(input.title === undefined ? {} : { title: input.title }),
    createdAt: input.startedAt,
    updatedAt: input.endedAt,
    segments: [],
    dataQuality: [],
    turns: [
      {
        index: 1,
        startedAt: input.startedAt,
        endedAt: input.endedAt,
        userInput: [input.userInput],
        assistantText: ["done"],
        toolCalls: input.toolCalls ?? [],
        compactions: [],
        subagents: input.subagents ?? [],
        ...(input.usage === undefined ? {} : { usage: input.usage }),
        attribution: {
          total: { tokens: input.usage?.totalContext ?? 0, precision: "exact", basis: "usage" },
          parts: [],
        },
      },
    ],
  }
}

function fakeSource(id: Source, sessions: Session[], failList = false): SessionSource {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  return {
    id,
    status: async () => ({ source: id, available: !failList, sessions: sessions.length }),
    workdirs: async () => [],
    list: async () => [],
    detail: async (sessionId) => {
      const found = byId.get(sessionId)
      if (found === undefined) return { ok: false, error: "not-found", detail: "missing" }
      return { ok: true, session: found, bytes: 100, elapsedMs: 1, cached: true }
    },
    segmentInfo: async () => [],
    invalidate() {},
    candidates: async (): Promise<SearchCandidate[]> => {
      if (failList) throw new Error("disk error")
      return sessions.map((session) => ({
        id: session.id,
        workdir: session.workdir,
        updatedAt: session.updatedAt,
        ...(session.title === undefined ? {} : { title: session.title }),
      }))
    },
  }
}

describe("retrospective protocol and aggregation", () => {
  const s1 = makeSession({
    id: "s1",
    source: "claude",
    workdir: "/work/alpha",
    title: "Fix API bug and run tests",
    startedAt: NOW - 2 * DAY,
    endedAt: NOW - 2 * DAY + 30 * 60_000,
    userInput: "Please fix this bug in src/server.ts and run tests",
    usage: { input: 1000, cacheRead: 2000, cacheWrite: 0, output: 500, totalContext: 3000 },
    toolCalls: [
      {
        id: "t1",
        name: "read_file",
        input: { path: "/work/alpha/src/server.ts" },
        status: "ok",
        startedAt: NOW - 2 * DAY + 1000,
        endedAt: NOW - 2 * DAY + 2000,
      },
      {
        id: "t2",
        name: "mcp__github__list_issues",
        input: { repo: "alpha" },
        status: "error",
        startedAt: NOW - 2 * DAY + 3000,
        endedAt: NOW - 2 * DAY + 4000,
      },
      {
        id: "t3",
        name: "skill",
        input: { name: "retro-helper" },
        status: "ok",
        startedAt: NOW - 2 * DAY + 5000,
        endedAt: NOW - 2 * DAY + 6000,
      },
    ],
  })

  // Overlaps with s1 to exercise concurrency metrics, placed in another source.
  const s2 = makeSession({
    id: "s2",
    source: "dsh",
    workdir: "/work/beta",
    title: "Write latex paper abstract",
    startedAt: NOW - 2 * DAY + 10 * 60_000,
    endedAt: NOW - 2 * DAY + 40 * 60_000,
    userInput: "Draft the paper abstract in main.tex",
    usage: { input: 400, cacheRead: 0, cacheWrite: 0, output: 200, totalContext: 400 },
    subagents: ["child-1"],
    toolCalls: [
      {
        id: "t4",
        name: "edit_file",
        input: { path: "/work/beta/main.tex" },
        status: "ok",
        startedAt: NOW - 2 * DAY + 11 * 60_000,
        endedAt: NOW - 2 * DAY + 12 * 60_000,
      },
    ],
  })

  // Falls into the prior half of a 30-day window.
  const s3 = makeSession({
    id: "s3",
    source: "claude",
    workdir: "/work/alpha",
    title: "Quick check",
    startedAt: NOW - 22 * DAY,
    endedAt: NOW - 22 * DAY + 30_000,
    userInput: "hello",
    usage: { input: 100, cacheRead: 0, cacheWrite: 0, output: 50, totalContext: 100 },
  })

  it("parses valid queries and rejects invalid ones", () => {
    const ok = parseRetrospectiveQuery(
      new URLSearchParams("days=14&source=claude,dsh&workdir=/work/alpha&tzOffset=-480"),
    )
    expect(ok).toEqual({ days: 14, sources: ["claude", "dsh"], workdir: "/work/alpha", tzOffsetMinutes: -480 })
    expect(parseRetrospectiveQuery(new URLSearchParams("days=-1"))).toBeUndefined()
    expect(parseRetrospectiveQuery(new URLSearchParams("source=unknown"))).toBeUndefined()
    expect(parseRetrospectiveQuery(new URLSearchParams("tzOffset=9999"))).toBeUndefined()
  })

  it("aggregates multi-source sessions with period comparison, concurrency, MCP, skills and files", async () => {
    const report = await buildRetrospective(
      {
        sources: [fakeSource("claude", [s1, s3]), fakeSource("dsh", [s2]), fakeSource("codex", [], true)],
        now: () => NOW,
      },
      { days: 30, sources: ["claude", "dsh", "codex"], tzOffsetMinutes: 0 },
    )

    expect(isRetrospectiveValue(report)).toBe(true)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]?.source).toBe("codex")
    expect(report.totals.sessions).toBe(3)
    expect(report.totals.turns).toBe(3)
    expect(report.totals.toolCalls).toBe(4)
    expect(report.totals.toolErrors).toBe(1)
    expect(report.totals.tokens.total).toBe(4250)
    expect(report.totals.tokens.coveredSessions).toBe(3)

    // Period comparison: s3 in prior half, s1+s2 in current half.
    expect(report.comparison?.prior.sessions).toBe(1)
    expect(report.comparison?.current.sessions).toBe(2)

    // Concurrency: s1 and s2 overlap.
    expect(report.concurrency).toEqual({ overlappingSessions: 2, overlapPairs: 1, maxConcurrent: 2 })

    // Distributions and rankings.
    expect(report.projects.map((p) => p.label)).toEqual(["alpha", "beta"])
    expect(report.mcpServers).toEqual([{ key: "github", count: 1 }])
    expect(report.skills).toEqual([{ name: "retro-helper", count: 1, sessions: 1 }])
    expect(report.fileTypes.map((f) => f.key).sort()).toEqual(["tex", "ts"])
    expect(report.workAreas.map((a) => a.area)).toContain("software_engineering")
    expect(report.workAreas.map((a) => a.area)).toContain("research_writing")
    expect(report.sessionTypes.map((t) => t.type)).toContain("multi_agent")
    expect(report.sessionTypes.map((t) => t.type)).toContain("quick_check")
  })

  it("filters by workdir prefix and enforces maxSessions truncation", async () => {
    const filtered = await buildRetrospective(
      { sources: [fakeSource("claude", [s1, s3]), fakeSource("dsh", [s2])], now: () => NOW },
      { days: 30, sources: ["claude", "dsh"], workdir: "/work/beta", tzOffsetMinutes: 0 },
    )
    expect(filtered.totals.sessions).toBe(1)
    expect(filtered.sessions[0]?.id).toBe("s2")

    const capped = await buildRetrospective(
      { sources: [fakeSource("claude", [s1, s3]), fakeSource("dsh", [s2])], now: () => NOW, maxSessions: 1 },
      { days: 30, sources: ["claude", "dsh"], tzOffsetMinutes: 0 },
    )
    expect(capped.truncated).toBe(true)
    expect(capped.scanned).toBe(1)
    expect(capped.remaining).toBe(2)
  })

  it("serves GET /retrospective with origin checks and validation", async () => {
    const routes = createRoutes({
      sources: [fakeSource("claude", [s1, s3]), fakeSource("dsh", [s2])],
      version: "test",
    })
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const route = routes.find((candidate) => candidate.kind === "exact" && candidate.path === url.pathname)
      if (route === undefined) {
        res.writeHead(404)
        res.end()
        return
      }
      route.handler(req, res)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const { port } = server.address() as AddressInfo
    const base = `http://127.0.0.1:${String(port)}`
    try {
      const good = await fetch(`${base}${RETROSPECTIVE_PATH}?days=0`)
      expect(good.status).toBe(200)
      const payload = (await good.json()) as { ok: boolean; value: unknown }
      expect(payload.ok).toBe(true)
      expect(isRetrospectiveValue(payload.value)).toBe(true)

      const bad = await fetch(`${base}${RETROSPECTIVE_PATH}?days=oops`)
      expect(bad.status).toBe(400)

      const crossOrigin = await fetch(`${base}${RETROSPECTIVE_PATH}`, { headers: { origin: "http://evil.example" } })
      expect(crossOrigin.status).toBe(403)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("parses and runs the /sessions-insight slash command", async () => {
    expect(parseCommandArgs("--days 7 --project /work/alpha --source claude,dsh --locale en")).toEqual({
      ok: true,
      value: { help: false, days: 7, workdir: "/work/alpha", sources: ["claude", "dsh"], locale: "en" },
    })
    expect(parseCommandArgs("--all")).toMatchObject({ ok: true, value: { days: 0 } })
    expect(parseCommandArgs("--unknown")).toMatchObject({ ok: false })
    expect(parseCommandArgs("--source invalid")).toMatchObject({ ok: false })

    let registeredName = ""
    let handler:
      | ((inv: { rawInput?: string; signal?: AbortSignal }) => Promise<{ kind: "success" | "error"; text: string }>)
      | undefined
    registerRetrospectiveCommand(
      {
        register(spec) {
          registeredName = spec.name
          handler = spec.handler
          return () => {}
        },
      },
      { sources: [fakeSource("claude", [s1, s3]), fakeSource("dsh", [s2])], now: () => NOW },
    )
    expect(registeredName).toBe(COMMAND_NAME)
    expect(handler).toBeDefined()

    const helpRes = await handler!({ rawInput: "--help --locale zh" })
    expect(helpRes.kind).toBe("success")
    expect(helpRes.text).toContain(`/${COMMAND_NAME}`)

    const runRes = await handler!({ rawInput: "--days 30 --locale zh" })
    expect(runRes.kind).toBe("success")
    expect(runRes.text).toContain("会话回顾（最近 30 天）")
    expect(runRes.text).toContain("alpha")
    expect(runRes.text).toContain("retro-helper")

    const report = await buildRetrospective(
      { sources: [fakeSource("claude", [s1])], now: () => NOW },
      { days: 30, sources: ["claude"], tzOffsetMinutes: 0 },
    )
    const enMd = formatRetrospectiveMarkdown(report, "en")
    expect(enMd).toContain("Session Retrospective (Last 30 days)")
    expect(enMd).toContain("Top 5 Projects")
  })

  it("classifies friction root causes, filters diagnostic non-zero exits, detects retries and redacts exports", async () => {
    const frictionSession: Session = {
      id: "s-friction",
      source: "dsh",
      workdir: "/Users/alice/secret-repo",
      title: "Fix sk-1234567890abcdef123456 with alice@example.com",
      createdAt: NOW - DAY,
      updatedAt: NOW - DAY + 2_000_000,
      segments: [],
      dataQuality: [],
      dshEvents: {
        recoveryOutcomeUnknown: 1,
        recoveryNotStarted: 0,
        cancelledCalls: 1,
        approvalCancelled: 0,
        approvalUnavailable: 0,
        permissionDenied: 1,
        deniedApprovals: 1,
        innerCalls: 2,
        innerFailures: 0,
        llmRetries: 3,
        llmRetryChains: 1,
        jobsRegistered: 1,
        jobsCompleted: 1,
        jobsFailed: 0,
        jobsKilled: 0,
        jobsPending: 0,
        cwdChanges: 1,
        teamMembers: 0,
        teamTasks: 0,
      },
      turns: [
        {
          index: 1,
          startedAt: NOW - DAY,
          endedAt: NOW - DAY + 1000,
          userInput: ["Run tests"],
          assistantText: ["running"],
          compactions: [],
          subagents: [],
          attribution: { total: { tokens: 100, precision: "exact", basis: "usage" }, parts: [] },
          toolCalls: [
            {
              id: "diag-1",
              name: "shell",
              input: { command: "rg needle src/" },
              output: "",
              status: "error",
              startedAt: NOW - DAY + 10,
              endedAt: NOW - DAY + 20,
            },
            {
              id: "fail-1",
              name: "shell",
              input: { command: "pytest tests/" },
              output: "TimeoutExpired after 30s",
              status: "error",
              startedAt: NOW - DAY + 30,
              endedAt: NOW - DAY + 40,
            },
            {
              id: "retry-unchanged",
              name: "shell",
              input: { command: "pytest tests/" },
              output: "TimeoutExpired after 30s",
              status: "error",
              startedAt: NOW - DAY + 50,
              endedAt: NOW - DAY + 60,
            },
            {
              id: "edit-1",
              name: "edit_file",
              input: { path: "a.py" },
              output: "ok",
              status: "ok",
              startedAt: NOW - DAY + 70,
              endedAt: NOW - DAY + 80,
            },
            {
              id: "retry-after-change",
              name: "shell",
              input: { command: "pytest tests/" },
              output: "passed",
              status: "ok",
              startedAt: NOW - DAY + 90,
              endedAt: NOW - DAY + 100,
            },
            {
              id: "rec-1",
              name: "shell",
              input: { command: "build" },
              status: "unknown",
              outcomeDetail: "recovery_outcome_unknown",
              startedAt: NOW - DAY + 110,
              endedAt: NOW - DAY + 120,
            },
            {
              id: "perm-1",
              name: "shell",
              input: { command: "cat /etc/shadow" },
              output: "Permission denied",
              status: "error",
              outcomeDetail: "permission_denied",
              startedAt: NOW - DAY + 130,
              endedAt: NOW - DAY + 140,
            },
          ],
        },
        {
          index: 2,
          startedAt: NOW - DAY + 2000,
          endedAt: NOW - DAY + 3000,
          userInput: ["不对，不要这样改，重新来"],
          assistantText: ["ok"],
          compactions: [],
          subagents: [],
          toolCalls: [],
          attribution: { total: { tokens: 100, precision: "exact", basis: "usage" }, parts: [] },
        },
      ],
    }

    const perSession = analyzeSessionFriction(frictionSession, 2_000_000)
    expect(perSession.diagnosticNonZero).toBe(1)
    expect(perSession.structuredFailures).toBe(3)
    expect(perSession.unchangedRetries).toBe(1)
    expect(perSession.stateChangeRetries).toBe(1)
    expect(perSession.permissionBlocks).toBe(1)
    expect(perSession.userCorrections).toBe(1)
    expect(perSession.failureCauses.get("timeout")).toBe(2)
    expect(perSession.failureCauses.get("permission_boundary")).toBe(1)

    const report = await buildRetrospective(
      { sources: [fakeSource("dsh", [frictionSession])], now: () => NOW },
      { days: 30, sources: ["dsh"], tzOffsetMinutes: 0 },
    )
    expect(isRetrospectiveValue(report)).toBe(true)
    expect(report.friction.recommendations.map((r) => r.id)).toContain("verification")
    expect(report.friction.recommendations.map((r) => r.id)).toContain("permissions")
    expect(report.friction.recommendations.map((r) => r.id)).toContain("checkpoints")
    expect(report.dshTelemetry.llmRetries).toBe(3)

    const rawSample =
      "Bearer tok_1234567890 api_key=abcd1234 sk-1234567890abcdef123456 https://user:pw@host.dev/p?k=v alice@example.com /Users/alice/code"
    const localRedacted = redactText(rawSample, "local")
    expect(localRedacted).not.toContain("tok_1234567890")
    expect(localRedacted).not.toContain("abcd1234")
    expect(localRedacted).not.toContain("sk-1234567890")
    expect(localRedacted).not.toContain("user:pw@")
    expect(localRedacted).not.toContain("?k=v")
    expect(localRedacted).toContain("/Users/alice/code")

    const strictRedacted = redactText(rawSample, "redacted")
    expect(strictRedacted).not.toContain("alice@example.com")
    expect(strictRedacted).not.toContain("/Users/alice")

    const exportedRedacted = sanitizeRetrospectiveForExport(report, "redacted")
    expect(exportedRedacted.sessions[0]?.title).not.toContain("sk-1234567890")
    expect(exportedRedacted.sessions[0]?.title).not.toContain("alice@example.com")
    expect(exportedRedacted.projects[0]?.workdir).toMatch(/^project-/)

    const exportedMetrics = sanitizeRetrospectiveForExport(report, "metrics")
    expect(exportedMetrics.sessions).toEqual([])
    expect(exportedMetrics.projects[0]?.label).toMatch(/^project-/)
  })
})
