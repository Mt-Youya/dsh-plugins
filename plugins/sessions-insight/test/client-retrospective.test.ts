import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import enRetrospective from "../src/client/locale/en/retrospective.json"
import { flattenMessages } from "../src/client/locale/index.ts"
import zhRetrospective from "../src/client/locale/zh/retrospective.json"
import { buildOfflineReportHtml, buildOfflineReportJson } from "../src/client/model/retrospective-export.ts"
import { Toolbar } from "../src/client/ui/chrome/toolbar.tsx"
import { HourBars, RankBars, TrendChart, WeekdayBars } from "../src/client/ui/retrospective/retrospective-charts.tsx"
import {
  ProjectTable,
  SessionDrilldown,
  WorkAreaGrid,
} from "../src/client/ui/retrospective/retrospective-drilldown.tsx"
import {
  DshTelemetrySection,
  failureCauseLabel,
  formatRecommendation,
  FrictionSection,
  frictionSignalLabel,
  RecommendationsSection,
} from "../src/client/ui/retrospective/retrospective-friction.tsx"
import { ToolCalls } from "../src/client/ui/turns/tool-detail.tsx"
import type { SourceStatus } from "../src/protocol.ts"
import {
  emptyDshTelemetry,
  type ProjectBreakdown,
  type RetrospectiveSessionRow,
  type RetrospectiveValue,
  type WorkAreaBreakdown,
} from "../src/protocol/retrospective.ts"

describe("retrospective dictionary", () => {
  it("keeps Chinese and English keys aligned", () => {
    expect(Object.keys(flattenMessages(enRetrospective)).sort()).toEqual(
      Object.keys(flattenMessages(zhRetrospective)).sort(),
    )
  })
})

describe("toolbar source folding and view switch", () => {
  const sources: SourceStatus[] = [
    { source: "claude", available: false, reason: "root-missing" },
    { source: "dsh", available: true, sessions: 3 },
    { source: "codex", available: false, reason: "root-missing" },
    { source: "cursor", available: false, reason: "root-missing" },
    { source: "pi", available: false, reason: "root-missing" },
    { source: "antigravity", available: true, sessions: 36 },
    { source: "vscode", available: false, reason: "root-missing" },
    { source: "cline", available: false, reason: "root-missing" },
  ]

  it("shows only available source pills inline and folds unavailable sources into one summary button", () => {
    const html = renderToStaticMarkup(
      createElement(Toolbar, {
        sources,
        activeSources: [],
        onToggleSource() {},
        busy: false,
        sidebarOpen: true,
        onToggleSidebar() {},
        onSearch() {},
        onRefresh() {},
        view: "sessions",
        onChangeView() {},
      }),
    )

    // Available sources appear inline as filter toggles.
    expect(html).toContain("DSH")
    expect(html).toContain("Antigravity")
    expect(html).toContain(">36<")

    // Unavailable sources are folded into a single summary trigger instead of inline pills.
    expect(html).toContain("6 unavailable")
    expect(html).not.toContain("Claude")
    expect(html).not.toContain("Codex")
    expect(html).not.toContain("Cline / Roo")

    // View switcher renders Sessions and Retrospective buttons.
    expect(html).toContain("Sessions")
    expect(html).toContain("Retrospective")
  })

  it("omits the unavailable menu when all sources are available", () => {
    const html = renderToStaticMarkup(
      createElement(Toolbar, {
        sources: [{ source: "dsh", available: true, sessions: 5 }],
        activeSources: [],
        onToggleSource() {},
        busy: false,
        sidebarOpen: true,
        onToggleSidebar() {},
        onSearch() {},
        onRefresh() {},
      }),
    )
    expect(html).toContain("DSH")
    expect(html).not.toContain("unavailable")
  })
})

describe("retrospective visual components", () => {
  it("renders trend, hour, weekday, rank, project, work area and session drilldown views", () => {
    const projects: ProjectBreakdown[] = [
      {
        workdir: "/work/alpha",
        label: "alpha",
        sessions: 4,
        turns: 12,
        activeMs: 600_000,
        toolCalls: 25,
        toolErrors: 2,
        totalTokens: 15_000,
        topTools: ["read_file", "edit_file"],
        sources: ["claude", "dsh"],
      },
    ]
    const areas: WorkAreaBreakdown[] = [
      { area: "software_engineering", sessions: 4, turns: 12, activeMs: 600_000, toolCalls: 25 },
    ]
    const sessions: RetrospectiveSessionRow[] = [
      {
        source: "dsh",
        id: "s1",
        workdir: "/work/alpha",
        projectLabel: "alpha",
        title: "Refactor toolbar",
        date: "2026-12-09",
        startedAt: 1_700_000_000_000,
        updatedAt: 1_700_000_100_000,
        turns: 3,
        toolCalls: 5,
        toolErrors: 1,
        activeMs: 100_000,
        totalTokens: 4200,
        workArea: "software_engineering",
        sessionType: "tool_driven",
      },
    ]

    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(TrendChart, {
          daily: [{ date: "2026-12-08", sessions: 2, turns: 6, toolCalls: 10, tokens: 5000 }],
        }),
        createElement(HourBars, { hours: Array.from({ length: 24 }, (_, h) => (h === 14 ? 5 : 0)) }),
        createElement(WeekdayBars, { weekdays: [1, 2, 3, 4, 2, 0, 1] }),
        createElement(RankBars, { title: "Top Tools", items: [{ label: "read_file", value: 12, warn: "1 err" }] }),
        createElement(ProjectTable, { projects, selectedWorkdir: null, onSelectWorkdir() {} }),
        createElement(WorkAreaGrid, { areas, focusedArea: null, onToggleArea() {} }),
        createElement(SessionDrilldown, {
          sessions,
          focusedArea: null,
          onClearFocus() {},
          onOpenSession() {},
        }),
      ),
    )

    expect(html).toContain("2026-12-08")
    expect(html).toContain("Peak 14:00 (5)")
    expect(html).toContain("read_file")
    expect(html).toContain("alpha")
    expect(html).toContain("Refactor toolbar")
  })

  it("renders friction diagnostics, recommendations, DSH telemetry, fine tool badges, and escapes offline HTML export", () => {
    const telemetry = {
      ...emptyDshTelemetry(),
      recoveryOutcomeUnknown: 2,
      cancelledCalls: 1,
      llmRetries: 3,
      llmRetryChains: 1,
    }
    const friction = {
      structuredFailures: 4,
      diagnosticNonZero: 2,
      permissionBlocks: 1,
      userCorrections: 2,
      userMessages: 10,
      correctionRate: 0.2,
      retries: { unchanged: 2, afterStateChange: 1, polling: 0 },
      failureCauses: [{ cause: "timeout" as const, count: 3 }],
      signals: [{ kind: "tool_failures" as const, count: 4, affectedSessions: 2, topTools: ["shell"] }],
      recommendations: [
        { id: "verification" as const, priority: "high" as const, evidence: { failures: 4, retries: 2 } },
      ],
    }

    const html = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(FrictionSection, { friction }),
        createElement(RecommendationsSection, { recommendations: friction.recommendations }),
        createElement(DshTelemetrySection, { telemetry }),
        createElement(ToolCalls, {
          calls: [
            {
              id: "c1",
              name: "shell",
              input: { command: "build" },
              status: "unknown",
              outcomeDetail: "recovery_outcome_unknown",
              inner: true,
              startedAt: 1000,
              endedAt: 2000,
            },
          ],
          expanded: true,
          onToggleExpanded() {},
        }),
      ),
    )

    expect(html).toContain("Timeout")
    expect(html).toContain("Copy prompt")
    expect(html).toContain("Host recovery")
    expect(html).toContain("recovery · unknown")
    expect(html).toContain("inner")

    const report: RetrospectiveValue = {
      generatedAt: 1_700_000_000_000,
      days: 30,
      since: 1_697_408_000_000,
      until: 1_700_000_000_000,
      sources: ["dsh"],
      scanned: 1,
      remaining: 0,
      elapsedMs: 10,
      truncated: false,
      failures: [],
      totals: {
        sessions: 1,
        turns: 2,
        toolCalls: 4,
        toolErrors: 1,
        compactions: 0,
        activeMs: 60_000,
        tokens: { input: 100, cacheRead: 0, cacheWrite: 0, output: 50, total: 150, coveredSessions: 1 },
      },
      comparison: null,
      daily: [{ date: "2026-12-09", sessions: 1, turns: 2, toolCalls: 4, tokens: 150 }],
      hours: Array.from({ length: 24 }, () => 0),
      weekdays: Array.from({ length: 7 }, () => 0),
      concurrency: { overlappingSessions: 0, overlapPairs: 0, maxConcurrent: 1 },
      projects: [],
      workAreas: [],
      sessionTypes: [],
      topTools: [],
      mcpServers: [],
      skills: [],
      fileTypes: [],
      sessions: [
        {
          source: "dsh",
          id: "s1",
          workdir: "/Users/alice/app",
          projectLabel: "app",
          title: "</script><img onerror=alert(1)> sk-1234567890abcdef123456",
          date: "2026-12-09",
          startedAt: 1_700_000_000_000,
          updatedAt: 1_700_000_060_000,
          turns: 2,
          toolCalls: 4,
          toolErrors: 1,
          activeMs: 60_000,
          totalTokens: 150,
          workArea: "software_engineering",
          sessionType: "tool_driven",
        },
      ],
      friction,
      dshTelemetry: telemetry,
    }

    const offlineHtml = buildOfflineReportHtml(report, "redacted", "en", {
      title: "Retrospective",
      privacyLabel: "Redacted",
      windowLabel: "Last 30 days",
      recommendations: friction.recommendations.map(formatRecommendation),
      causeName: failureCauseLabel,
      signalName: frictionSignalLabel,
    })
    expect(offlineHtml).toContain("<!doctype html>")
    expect(offlineHtml).not.toContain("sk-1234567890")
    expect(offlineHtml).not.toContain("<img onerror=alert(1)>")
    expect(offlineHtml).toContain("&lt;img onerror=alert(1)&gt;")

    const offlineJson = JSON.parse(buildOfflineReportJson(report, "metrics")) as {
      privacyMode: string
      sessions: unknown[]
    }
    expect(offlineJson.privacyMode).toBe("metrics")
    expect(offlineJson.sessions).toEqual([])
  })
})
