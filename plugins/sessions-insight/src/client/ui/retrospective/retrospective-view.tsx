/**
 * Cross-session retrospective dashboard view.
 *
 * Fetches `/api/dsh-sessions-insight/retrospective` with the selected time
 * range, optional project filter, and shared toolbar source filter, then renders
 * KPI tiles, period-over-period comparison, daily trend, 24-hour / weekday
 * distributions, project/tool/MCP/skill/file rankings, and clickable session
 * drill-downs.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/client/retrospective-view
 */

import { useEffect, useMemo, useState } from "react"
import type { ReactElement } from "react"

import type { ContextSource, WorkdirEntry } from "../../../protocol.ts"
import type {
  PeriodComparison,
  RetrospectiveSessionRow,
  RetrospectiveValue,
  WorkArea,
} from "../../../protocol/retrospective.ts"
import type { PrivacyMode } from "../../../shared/privacy-redact.ts"
import type { Api, ApiFailure } from "../../api.ts"
import { failureText } from "../../api.ts"
import { t } from "../../locale/index.ts"
import { compactTokens, formatDuration } from "../../model/format.ts"
import {
  buildOfflineReportHtml,
  buildOfflineReportJson,
  triggerBrowserDownload,
} from "../../model/retrospective-export.ts"
import { Card, Chip, SectionTitle, Stat } from "../shared/primitives.tsx"
import { EmptyBlock, ErrorBlock, Notice, SessionSkeleton } from "../shared/states.tsx"
import { HourBars, RankBars, TrendChart, WeekdayBars } from "./retrospective-charts.tsx"
import { ProjectTable, SessionDrilldown, sessionTypeLabel, WorkAreaGrid } from "./retrospective-drilldown.tsx"
import {
  DshTelemetrySection,
  failureCauseLabel,
  formatRecommendation,
  FrictionSection,
  frictionSignalLabel,
  RecommendationsSection,
} from "./retrospective-friction.tsx"

const RANGE_OPTIONS = [
  { days: 7, key: "retro.range.7" },
  { days: 14, key: "retro.range.14" },
  { days: 30, key: "retro.range.30" },
  { days: 90, key: "retro.range.90" },
  { days: 0, key: "retro.range.0" },
] as const

type LoadState =
  | { kind: "loading" }
  | { kind: "failed"; failure: ApiFailure }
  | { kind: "ready"; data: RetrospectiveValue }

function formatDelta(current: number, prior: number): { text: string; tone: "ok" | "warn" | "neutral" } {
  const diff = current - prior
  if (diff === 0) return { text: "0%", tone: "neutral" }
  const sign = diff > 0 ? "+" : ""
  if (prior === 0) return { text: `${sign}${current}`, tone: diff > 0 ? "ok" : "neutral" }
  const pct = Math.round((diff / prior) * 100)
  return { text: `${sign}${pct}%`, tone: diff > 0 ? "ok" : "warn" }
}

function ComparisonSection({ comparison }: { comparison: PeriodComparison }): ReactElement {
  const { prior, current } = comparison
  const rows: { label: string; priorText: string; currentText: string; current: number; prior: number }[] = [
    {
      label: t("retro.comparison.sessions"),
      priorText: String(prior.sessions),
      currentText: String(current.sessions),
      current: current.sessions,
      prior: prior.sessions,
    },
    {
      label: t("retro.comparison.turns"),
      priorText: String(prior.turns),
      currentText: String(current.turns),
      current: current.turns,
      prior: prior.turns,
    },
    {
      label: t("retro.comparison.tools"),
      priorText: String(prior.toolCalls),
      currentText: String(current.toolCalls),
      current: current.toolCalls,
      prior: prior.toolCalls,
    },
    {
      label: t("retro.comparison.active"),
      priorText: prior.activeMs > 0 ? formatDuration(1, prior.activeMs + 1) : "0s",
      currentText: current.activeMs > 0 ? formatDuration(1, current.activeMs + 1) : "0s",
      current: current.activeMs,
      prior: prior.activeMs,
    },
    {
      label: t("retro.comparison.tokens"),
      priorText: compactTokens(prior.totalTokens),
      currentText: compactTokens(current.totalTokens),
      current: current.totalTokens,
      prior: prior.totalTokens,
    },
  ]

  return (
    <Card label={t("retro.comparison.title")}>
      <SectionTitle end={<span className="text-[11px] text-fg-3">{t("retro.comparison.subtitle")}</span>}>
        {t("retro.comparison.title")}
      </SectionTitle>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
        {rows.map((row) => {
          const delta = formatDelta(row.current, row.prior)
          return (
            <div key={row.label} className="flex flex-col gap-1 rounded-[8px] border border-line-soft bg-bg px-3 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px] text-fg-dim">
                <span>{row.label}</span>
                <span
                  className={
                    delta.tone === "ok"
                      ? "font-medium text-ok tabular-nums"
                      : delta.tone === "warn"
                        ? "font-medium text-warn tabular-nums"
                        : "text-fg-3 tabular-nums"
                  }
                >
                  {delta.text}
                </span>
              </div>
              <div className="flex items-baseline gap-1.5 text-[12px] tabular-nums">
                <span className="text-fg-dim">{row.priorText}</span>
                <span className="text-fg-3">→</span>
                <strong className="text-[14px] font-semibold text-fg">{row.currentText}</strong>
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

export interface RetrospectiveViewProps {
  api: Api
  sourceFilter: readonly ContextSource[]
  workdirs: readonly WorkdirEntry[]
  refreshToken: number
  onOpenSession: (row: RetrospectiveSessionRow) => void
}

/**
 * Main retrospective dashboard rendered when the toolbar switches to "Retrospective".
 */
export function RetrospectiveView({
  api,
  sourceFilter,
  workdirs,
  refreshToken,
  onOpenSession,
}: RetrospectiveViewProps): ReactElement {
  const [days, setDays] = useState<number>(30)
  const [workdir, setWorkdir] = useState<string | null>(null)
  const [focusedArea, setFocusedArea] = useState<WorkArea | null>(null)
  const [privacyMode, setPrivacyMode] = useState<PrivacyMode>("redacted")
  const [state, setState] = useState<LoadState>({ kind: "loading" })
  const [retryCount, setRetryCount] = useState(0)

  const selectedSources = useMemo(
    () => (sourceFilter.length > 0 ? [...sourceFilter].toSorted() : undefined),
    [sourceFilter],
  )

  useEffect(() => {
    const controller = new AbortController()
    void api
      .retrospective(
        {
          days,
          ...(selectedSources !== undefined ? { sources: selectedSources } : {}),
          ...(workdir !== null ? { workdir } : {}),
        },
        controller.signal,
      )
      .then((result) => {
        if (controller.signal.aborted) return
        if (!result.ok) {
          if (result.error === "aborted") return
          setState({ kind: "failed", failure: result })
          return
        }
        setState({ kind: "ready", data: result.value })
      })
    return () => controller.abort()
  }, [api, days, selectedSources, workdir, refreshToken, retryCount])

  const projectOptions = useMemo(() => {
    const seen = new Set<string>()
    const out: { workdir: string; label: string }[] = []
    for (const entry of workdirs) {
      if (entry.workdir === "" || seen.has(entry.workdir)) continue
      seen.add(entry.workdir)
      const label =
        entry.workdir
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .at(-1) ?? entry.workdir
      out.push({ workdir: entry.workdir, label })
    }
    return out
  }, [workdirs])

  const handleToggleArea = (area: WorkArea): void => {
    setFocusedArea((current) => (current === area ? null : area))
  }

  const handleExport = (format: "html" | "json"): void => {
    if (state.kind !== "ready") return
    const stamp = new Date(state.data.generatedAt).toISOString().slice(0, 10)
    const baseName = `sessions-retrospective-${stamp}-${privacyMode}`
    if (format === "json") {
      triggerBrowserDownload(
        `${baseName}.json`,
        buildOfflineReportJson(state.data, privacyMode),
        "application/json;charset=utf-8",
      )
      return
    }
    const locale = t("handoff.language") === "zh" ? "zh" : "en"
    const rangeKey = RANGE_OPTIONS.find((item) => item.days === state.data.days)?.key ?? "retro.range.30"
    const html = buildOfflineReportHtml(state.data, privacyMode, locale, {
      title: t("retro.title"),
      privacyLabel: t(`retro.export.mode.${privacyMode}`),
      windowLabel: t(rangeKey),
      recommendations: state.data.friction.recommendations.map(formatRecommendation),
      causeName: failureCauseLabel,
      signalName: frictionSignalLabel,
    })
    triggerBrowserDownload(`${baseName}.html`, html, "text/html;charset=utf-8")
  }

  return (
    <div className="ci-scroll flex h-full min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h2 className="m-0 text-[15px] font-semibold text-fg">{t("retro.title")}</h2>
          <p className="m-0 mt-0.5 text-[11.5px] text-fg-dim">{t("retro.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex items-center gap-0.5 rounded-[8px] border border-line-soft bg-bg-1 p-0.5"
            role="group"
            aria-label={t("retro.title")}
          >
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.days}
                type="button"
                aria-pressed={days === option.days}
                onClick={() => {
                  setFocusedArea(null)
                  setDays(option.days)
                }}
                className={
                  days === option.days
                    ? "cursor-pointer rounded-[6px] bg-bg-3 px-2.5 py-1 text-[11.5px] font-medium whitespace-nowrap text-fg"
                    : "cursor-pointer rounded-[6px] px-2.5 py-1 text-[11.5px] whitespace-nowrap text-fg-dim hover:text-fg"
                }
              >
                {t(option.key)}
              </button>
            ))}
          </div>
          {projectOptions.length > 0 ? (
            <select
              aria-label={t("retro.projects.colProject")}
              value={workdir ?? ""}
              onChange={(event) => {
                setFocusedArea(null)
                setWorkdir(event.target.value === "" ? null : event.target.value)
              }}
              className="h-8 max-w-52 cursor-pointer rounded-[7px] border border-line bg-bg-1 px-2.5 text-[11.5px] text-fg"
            >
              <option value="">{t("retro.project.all")}</option>
              {projectOptions.map((option) => (
                <option key={option.workdir} value={option.workdir}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </div>

      {state.kind === "loading" ? (
        <SessionSkeleton label={t("retro.loading")} />
      ) : state.kind === "failed" ? (
        <ErrorBlock
          title={t("retro.error", { detail: failureText(state.failure) })}
          onRetry={() => setRetryCount((count) => count + 1)}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-dim">
            <span className="tabular-nums">
              {t("retro.meta", { scanned: state.data.scanned, elapsed: state.data.elapsedMs })}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone="soft">{t("retro.commandHint")}</Chip>
              <select
                aria-label={t("retro.export.privacy")}
                value={privacyMode}
                onChange={(event) => setPrivacyMode(event.target.value as PrivacyMode)}
                className="h-7 cursor-pointer rounded-[6px] border border-line bg-bg-1 px-2 text-[11px] text-fg"
              >
                <option value="redacted">{t("retro.export.mode.redacted")}</option>
                <option value="metrics">{t("retro.export.mode.metrics")}</option>
                <option value="local">{t("retro.export.mode.local")}</option>
              </select>
              <button type="button" className="ci-btn h-7 px-2.5 text-[11px]" onClick={() => handleExport("html")}>
                {t("retro.export.html")}
              </button>
              <button type="button" className="ci-btn h-7 px-2.5 text-[11px]" onClick={() => handleExport("json")}>
                {t("retro.export.json")}
              </button>
            </div>
          </div>

          {state.data.truncated ? (
            <Notice>{t("retro.truncated", { scanned: state.data.scanned, remaining: state.data.remaining })}</Notice>
          ) : null}

          {state.data.failures.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {state.data.failures.map((problem) => (
                <Notice key={`${problem.source}:${problem.error}`}>
                  {problem.source}: {problem.detail ?? problem.error}
                </Notice>
              ))}
            </div>
          ) : null}

          {state.data.totals.sessions === 0 ? (
            <EmptyBlock title={t("retro.empty")} hint={t("retro.emptyHint")} center />
          ) : (
            <>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2.5">
                <Stat label={t("retro.kpi.sessions")} value={String(state.data.totals.sessions)} />
                <Stat label={t("retro.kpi.turns")} value={String(state.data.totals.turns)} />
                <Stat
                  label={t("retro.kpi.tools")}
                  value={String(state.data.totals.toolCalls)}
                  hint={
                    state.data.totals.toolErrors > 0
                      ? t("retro.kpi.toolsHint", { errors: state.data.totals.toolErrors })
                      : undefined
                  }
                />
                <Stat
                  label={t("retro.kpi.active")}
                  value={state.data.totals.activeMs > 0 ? formatDuration(1, state.data.totals.activeMs + 1) : "—"}
                />
                <Stat
                  label={t("retro.kpi.tokens")}
                  value={state.data.totals.tokens.total > 0 ? compactTokens(state.data.totals.tokens.total) : "—"}
                  hint={t("retro.kpi.tokensHint", {
                    covered: state.data.totals.tokens.coveredSessions,
                    total: state.data.totals.sessions,
                  })}
                />
                <Stat
                  label={t("retro.kpi.concurrency")}
                  value={String(state.data.concurrency.maxConcurrent)}
                  hint={
                    state.data.concurrency.overlappingSessions > 0
                      ? t("retro.kpi.concurrencyHint", {
                          overlapping: state.data.concurrency.overlappingSessions,
                          pairs: state.data.concurrency.overlapPairs,
                        })
                      : t("retro.kpi.concurrencySingle")
                  }
                />
              </div>

              {state.data.comparison !== null ? <ComparisonSection comparison={state.data.comparison} /> : null}

              <TrendChart daily={state.data.daily} />

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-3">
                <HourBars hours={state.data.hours} />
                <WeekdayBars weekdays={state.data.weekdays} />
              </div>

              <ProjectTable
                projects={state.data.projects}
                selectedWorkdir={workdir}
                onSelectWorkdir={(next) => {
                  setFocusedArea(null)
                  setWorkdir(next)
                }}
              />

              <FrictionSection friction={state.data.friction} />

              <RecommendationsSection recommendations={state.data.friction.recommendations} />

              <DshTelemetrySection telemetry={state.data.dshTelemetry} />

              <WorkAreaGrid areas={state.data.workAreas} focusedArea={focusedArea} onToggleArea={handleToggleArea} />

              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
                <RankBars
                  title={t("retro.tools.title")}
                  items={state.data.topTools.map((tool) => ({
                    label: tool.name,
                    value: tool.count,
                    ...(tool.errors > 0 ? { warn: t("retro.tools.errors", { count: tool.errors }) } : {}),
                  }))}
                />
                <RankBars
                  title={t("retro.sessionTypes.title")}
                  items={state.data.sessionTypes.map((item) => ({
                    label: sessionTypeLabel(item.type),
                    value: item.count,
                  }))}
                />
                <RankBars
                  title={t("retro.mcp.title")}
                  items={state.data.mcpServers.map((item) => ({
                    label: item.key,
                    value: item.count,
                  }))}
                />
                <RankBars
                  title={t("retro.skills.title")}
                  items={state.data.skills.map((item) => ({
                    label: item.name,
                    value: item.count,
                    meta: t("retro.skills.sessions", { count: item.sessions }),
                  }))}
                />
                <RankBars
                  title={t("retro.files.title")}
                  items={state.data.fileTypes.map((item) => ({
                    label: `.${item.key}`,
                    value: item.count,
                  }))}
                />
              </div>

              <SessionDrilldown
                sessions={state.data.sessions}
                focusedArea={focusedArea}
                onClearFocus={() => setFocusedArea(null)}
                onOpenSession={onOpenSession}
              />
            </>
          )}
        </>
      )}
    </div>
  )
}
