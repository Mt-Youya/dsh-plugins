/**
 * Friction diagnostics, failure root-cause breakdown, copyable recommendations
 * with browser-local progress tracking, and DSH 0.2.1/0.2.2+ telemetry panel.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/client/retrospective-friction
 */

import { useState } from "react"
import type { ReactElement } from "react"

import type {
  DshTelemetrySummary,
  FailureCause,
  FrictionSignalKind,
  FrictionSummary,
  RecommendationId,
  RecommendationItem,
} from "../../../protocol/retrospective.ts"
import { t } from "../../locale/index.ts"
import { Card, Chip, SectionTitle, Stat } from "../shared/primitives.tsx"
import { RankBars } from "./retrospective-charts.tsx"

type TrackStatus = "todo" | "trying" | "done"

const STORAGE_KEY = "dsh-sessions-insight:rec-status:v1"

const CAUSE_KEYS: Record<FailureCause, `retro.cause.${FailureCause}`> = {
  permission_boundary: "retro.cause.permission_boundary",
  timeout: "retro.cause.timeout",
  missing_dependency: "retro.cause.missing_dependency",
  encoding_locale: "retro.cause.encoding_locale",
  shell_syntax: "retro.cause.shell_syntax",
  missing_path: "retro.cause.missing_path",
  network_auth: "retro.cause.network_auth",
  test_validation: "retro.cause.test_validation",
  other: "retro.cause.other",
}

const SIGNAL_KEYS: Record<FrictionSignalKind, `retro.signal.${FrictionSignalKind}`> = {
  tool_failures: "retro.signal.tool_failures",
  unchanged_retries: "retro.signal.unchanged_retries",
  state_change_retries: "retro.signal.state_change_retries",
  polling_retries: "retro.signal.polling_retries",
  permission_blocks: "retro.signal.permission_blocks",
  user_corrections: "retro.signal.user_corrections",
  llm_retries: "retro.signal.llm_retries",
}

export function failureCauseLabel(cause: string): string {
  return cause in CAUSE_KEYS ? t(CAUSE_KEYS[cause as FailureCause]) : cause
}

export function frictionSignalLabel(kind: string): string {
  return kind in SIGNAL_KEYS ? t(SIGNAL_KEYS[kind as FrictionSignalKind]) : kind
}

export function formatRecommendation(rec: RecommendationItem): {
  title: string
  why: string
  prompt: string
  priority: string
} {
  const id: RecommendationId = rec.id
  const params: Record<string, string | number> = rec.evidence
  return {
    title: t(`retro.rec.${id}.title`, params),
    why: t(`retro.rec.${id}.why`, params),
    prompt: t(`retro.rec.${id}.prompt`, params),
    priority: t(`retro.rec.priority.${rec.priority}`),
  }
}

function readTracking(): Partial<Record<RecommendationId, TrackStatus>> {
  try {
    if (typeof window === "undefined" || window.localStorage === undefined) return {}
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === "object"
      ? (parsed as Partial<Record<RecommendationId, TrackStatus>>)
      : {}
  } catch {
    return {}
  }
}

function saveTracking(next: Partial<Record<RecommendationId, TrackStatus>>): void {
  try {
    if (typeof window !== "undefined" && window.localStorage !== undefined) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Storage quota / private mode: ignore silently.
  }
}

/**
 * Friction summary tiles, 8-category failure root-cause bars, and signal list.
 */
export function FrictionSection({ friction }: { friction: FrictionSummary }): ReactElement {
  const ratePct = `${Math.round(friction.correctionRate * 100)}%`
  const hasAny =
    friction.structuredFailures > 0 ||
    friction.diagnosticNonZero > 0 ||
    friction.permissionBlocks > 0 ||
    friction.userCorrections > 0 ||
    friction.retries.unchanged > 0 ||
    friction.retries.afterStateChange > 0 ||
    friction.retries.polling > 0 ||
    friction.signals.length > 0

  return (
    <Card label={t("retro.friction.title")}>
      <SectionTitle end={<span className="text-[11px] text-fg-3">{t("retro.friction.subtitle")}</span>}>
        {t("retro.friction.title")}
      </SectionTitle>
      {!hasAny ? (
        <p className="m-0 py-2 text-[11.5px] text-fg-dim">{t("retro.friction.clean")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
            <Stat
              label={t("retro.friction.structuredFailures")}
              value={String(friction.structuredFailures)}
              hint={
                friction.diagnosticNonZero > 0
                  ? t("retro.friction.diagnosticFiltered", { count: friction.diagnosticNonZero })
                  : undefined
              }
            />
            <Stat
              label={t("retro.friction.unchangedRetries")}
              value={String(friction.retries.unchanged)}
              hint={t("retro.friction.retryDetail", {
                changed: friction.retries.afterStateChange,
                polling: friction.retries.polling,
              })}
            />
            <Stat label={t("retro.friction.permissionBlocks")} value={String(friction.permissionBlocks)} />
            <Stat
              label={t("retro.friction.correctionRate")}
              value={ratePct}
              hint={t("retro.friction.correctionDetail", {
                corrections: friction.userCorrections,
                messages: friction.userMessages,
              })}
            />
          </div>

          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
            <RankBars
              title={t("retro.friction.causesTitle")}
              items={friction.failureCauses.map((entry) => ({
                label: failureCauseLabel(entry.cause),
                value: entry.count,
              }))}
            />
            <Card label={t("retro.friction.signalsTitle")}>
              <SectionTitle count={friction.signals.length}>{t("retro.friction.signalsTitle")}</SectionTitle>
              {friction.signals.length === 0 ? (
                <p className="m-0 py-3 text-[11.5px] text-fg-dim">{t("retro.none")}</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {friction.signals.map((sig) => (
                    <li
                      key={sig.kind}
                      className="flex flex-col gap-1 rounded-[7px] border border-line-soft bg-bg px-2.5 py-2 text-[11.5px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-fg">{frictionSignalLabel(sig.kind)}</span>
                        <span className="flex items-center gap-2 text-[11px] tabular-nums">
                          <span className="text-fg-3">
                            {t("retro.friction.affectedSessions", { count: sig.affectedSessions })}
                          </span>
                          <strong className="font-semibold text-fg">{sig.count}</strong>
                        </span>
                      </div>
                      {sig.topTools !== undefined && sig.topTools.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {sig.topTools.map((tool) => (
                            <Chip key={tool} tone="soft">
                              {tool}
                            </Chip>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </Card>
  )
}

/**
 * Evidence-backed recommendations with copyable prompts and local status toggle.
 */
export function RecommendationsSection({
  recommendations,
}: {
  recommendations: readonly RecommendationItem[]
}): ReactElement | null {
  const [tracking, setTracking] = useState<Partial<Record<RecommendationId, TrackStatus>>>(() => readTracking())
  const [copiedId, setCopiedId] = useState<RecommendationId | null>(null)

  if (recommendations.length === 0) return null

  const cycleStatus = (id: RecommendationId): void => {
    const current = tracking[id] ?? "todo"
    const next: TrackStatus = current === "todo" ? "trying" : current === "trying" ? "done" : "todo"
    const updated = { ...tracking, [id]: next }
    setTracking(updated)
    saveTracking(updated)
  }

  const copyPrompt = (id: RecommendationId, text: string): void => {
    void navigator.clipboard?.writeText(text)
    setCopiedId(id)
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500)
  }

  return (
    <Card label={t("retro.rec.title")}>
      <SectionTitle
        count={recommendations.length}
        end={<span className="text-[11px] text-fg-3">{t("retro.rec.subtitle")}</span>}
      >
        {t("retro.rec.title")}
      </SectionTitle>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-2.5">
        {recommendations.map((rec) => {
          const copy = formatRecommendation(rec)
          const status = tracking[rec.id] ?? "todo"
          return (
            <div key={rec.id} className="flex flex-col gap-2 rounded-[9px] border border-line-soft bg-bg p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12.5px] font-semibold text-fg">{copy.title}</span>
                    <Chip tone={rec.priority === "high" ? "warn" : "accent"}>{copy.priority}</Chip>
                  </div>
                  <p className="m-0 mt-1 text-[11px] text-fg-dim">{copy.why}</p>
                </div>
                <button
                  type="button"
                  className="ci-btn h-6 shrink-0 px-2 text-[11px]"
                  onClick={() => cycleStatus(rec.id)}
                >
                  {t(`retro.rec.status.${status}`)}
                </button>
              </div>
              <pre className="ci-pre m-0 text-[11px]">{copy.prompt}</pre>
              <div className="flex justify-end">
                <button
                  type="button"
                  className="ci-btn h-7 px-2.5 text-[11px]"
                  onClick={() => copyPrompt(rec.id, copy.prompt)}
                >
                  {copiedId === rec.id ? t("retro.rec.copied") : t("retro.rec.copy")}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

/**
 * Aggregated DSH 0.2.1/0.2.2+ structured lifecycle telemetry card.
 */
export function DshTelemetrySection({ telemetry }: { telemetry: DshTelemetrySummary }): ReactElement | null {
  const hasAny = Object.values(telemetry).some((count) => count > 0)
  if (!hasAny) return null
  return (
    <Card label={t("retro.telemetry.title")}>
      <SectionTitle end={<span className="text-[11px] text-fg-3">{t("retro.telemetry.subtitle")}</span>}>
        {t("retro.telemetry.title")}
      </SectionTitle>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-2">
        <Stat
          label={t("retro.telemetry.recovery")}
          value={String(telemetry.recoveryOutcomeUnknown + telemetry.recoveryNotStarted)}
          hint={t("retro.telemetry.recoveryDetail", {
            unknown: telemetry.recoveryOutcomeUnknown,
            notStarted: telemetry.recoveryNotStarted,
          })}
        />
        <Stat label={t("retro.telemetry.cancelled")} value={String(telemetry.cancelledCalls)} />
        <Stat
          label={t("retro.telemetry.approval")}
          value={String(telemetry.approvalCancelled + telemetry.approvalUnavailable)}
          hint={t("retro.telemetry.approvalDetail", {
            cancelled: telemetry.approvalCancelled,
            unavailable: telemetry.approvalUnavailable,
          })}
        />
        <Stat
          label={t("retro.telemetry.permission")}
          value={String(telemetry.permissionDenied + telemetry.deniedApprovals)}
          hint={t("retro.telemetry.permissionDetail", {
            denied: telemetry.permissionDenied,
            rejected: telemetry.deniedApprovals,
          })}
        />
        <Stat
          label={t("retro.telemetry.ptc")}
          value={String(telemetry.innerCalls)}
          hint={t("retro.telemetry.ptcDetail", { failures: telemetry.innerFailures })}
        />
        <Stat
          label={t("retro.telemetry.llmRetries")}
          value={String(telemetry.llmRetries)}
          hint={t("retro.telemetry.llmRetriesDetail", { chains: telemetry.llmRetryChains })}
        />
        <Stat
          label={t("retro.telemetry.jobs")}
          value={String(telemetry.jobsRegistered)}
          hint={t("retro.telemetry.jobsDetail", {
            done: telemetry.jobsCompleted,
            failed: telemetry.jobsFailed,
            pending: telemetry.jobsPending,
          })}
        />
        <Stat
          label={t("retro.telemetry.cwdTeam")}
          value={String(telemetry.cwdChanges + telemetry.teamTasks)}
          hint={t("retro.telemetry.cwdTeamDetail", {
            cwd: telemetry.cwdChanges,
            members: telemetry.teamMembers,
            tasks: telemetry.teamTasks,
          })}
        />
      </div>
    </Card>
  )
}
