/**
 * Interactive drill-down tables and cards for the retrospective dashboard:
 * project breakdown, work-area focus cards, and clickable session rows.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/client/retrospective-drilldown
 */

import type { ReactElement } from "react"

import type {
  ProjectBreakdown,
  RetrospectiveSessionRow,
  SessionType,
  WorkArea,
  WorkAreaBreakdown,
} from "../../../protocol/retrospective.ts"
import { t } from "../../locale/index.ts"
import { compactTokens, formatDuration } from "../../model/format.ts"
import { SourceIcon } from "../shared/icons.tsx"
import { Card, Chip, SectionTitle } from "../shared/primitives.tsx"

const AREA_KEYS: Record<WorkArea, `retro.area.${WorkArea}`> = {
  software_engineering: "retro.area.software_engineering",
  research_writing: "retro.area.research_writing",
  experiments_data: "retro.area.experiments_data",
  documents_presentations: "retro.area.documents_presentations",
  skills_configuration: "retro.area.skills_configuration",
  web_sites: "retro.area.web_sites",
  general: "retro.area.general",
}

const TYPE_KEYS: Record<SessionType, `retro.type.${SessionType}`> = {
  quick_check: "retro.type.quick_check",
  multi_agent: "retro.type.multi_agent",
  tool_driven: "retro.type.tool_driven",
  research: "retro.type.research",
  conversation: "retro.type.conversation",
}

export function workAreaLabel(area: WorkArea): string {
  return t(AREA_KEYS[area])
}

export function sessionTypeLabel(type: SessionType): string {
  return t(TYPE_KEYS[type])
}

/**
 * Project investment table; clicking a row filters the dashboard to that workdir.
 */
export function ProjectTable({
  projects,
  selectedWorkdir,
  onSelectWorkdir,
}: {
  projects: readonly ProjectBreakdown[]
  selectedWorkdir: string | null
  onSelectWorkdir: (workdir: string | null) => void
}): ReactElement {
  return (
    <Card label={t("retro.projects.title")}>
      <SectionTitle
        count={projects.length}
        end={
          selectedWorkdir !== null ? (
            <button
              type="button"
              className="ci-btn--quiet ci-btn h-6 px-2 text-[11px]"
              onClick={() => onSelectWorkdir(null)}
            >
              {t("retro.projects.clearFilter")}
            </button>
          ) : undefined
        }
      >
        {t("retro.projects.title")}
      </SectionTitle>
      {projects.length === 0 ? (
        <p className="m-0 py-3 text-[11.5px] text-fg-dim">{t("retro.none")}</p>
      ) : (
        <div className="ci-scroll overflow-x-auto">
          <table className="w-full border-collapse text-start text-[11.5px]">
            <thead>
              <tr className="border-b border-line-soft text-[10.5px] text-fg-dim">
                <th className="py-1.5 pe-3 text-start font-medium">{t("retro.projects.colProject")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.projects.colSessions")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.projects.colTurns")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.projects.colActive")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.projects.colTools")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.projects.colTokens")}</th>
                <th className="py-1.5 ps-3 text-start font-medium">{t("retro.projects.colTopTools")}</th>
              </tr>
            </thead>
            <tbody>
              {projects.slice(0, 15).map((project) => {
                const active = selectedWorkdir === project.workdir && project.workdir !== ""
                return (
                  <tr
                    key={project.workdir || project.label}
                    className={
                      active
                        ? "border-b border-line-soft bg-accent/10 last:border-b-0"
                        : "border-b border-line-soft last:border-b-0 hover:bg-hover"
                    }
                  >
                    <td className="py-2 pe-3">
                      <button
                        type="button"
                        className="flex max-w-[260px] cursor-pointer items-center gap-1.5 text-start font-medium text-fg hover:text-accent disabled:cursor-default disabled:hover:text-fg"
                        disabled={project.workdir === ""}
                        title={`${project.workdir || project.label}${project.workdir !== "" ? ` · ${t("retro.projects.filterTip")}` : ""}`}
                        onClick={() => onSelectWorkdir(active ? null : project.workdir)}
                      >
                        <span className="flex shrink-0 items-center gap-0.5">
                          {project.sources.slice(0, 3).map((src) => (
                            <SourceIcon key={src} source={src} size={11} />
                          ))}
                        </span>
                        <span className="truncate">{project.label}</span>
                      </button>
                    </td>
                    <td className="px-2 py-2 text-end font-semibold tabular-nums">{project.sessions}</td>
                    <td className="px-2 py-2 text-end text-fg-dim tabular-nums">{project.turns}</td>
                    <td className="px-2 py-2 text-end text-fg-dim tabular-nums">
                      {project.activeMs > 0 ? formatDuration(1, project.activeMs + 1) : "—"}
                    </td>
                    <td className="px-2 py-2 text-end text-fg-dim tabular-nums">
                      {project.toolCalls}
                      {project.toolErrors > 0 ? (
                        <span className="ms-1 text-[10px] text-err">({project.toolErrors})</span>
                      ) : null}
                    </td>
                    <td className="px-2 py-2 text-end text-fg-dim tabular-nums">
                      {project.totalTokens > 0 ? compactTokens(project.totalTokens) : "—"}
                    </td>
                    <td className="py-2 ps-3">
                      <div className="flex flex-wrap gap-1">
                        {project.topTools.slice(0, 3).map((tool) => (
                          <Chip key={tool} tone="soft">
                            {tool}
                          </Chip>
                        ))}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

/**
 * Clickable work-area cards that focus the session drilldown below.
 */
export function WorkAreaGrid({
  areas,
  focusedArea,
  onToggleArea,
}: {
  areas: readonly WorkAreaBreakdown[]
  focusedArea: WorkArea | null
  onToggleArea: (area: WorkArea) => void
}): ReactElement {
  return (
    <Card label={t("retro.workAreas.title")}>
      <SectionTitle
        count={areas.length}
        end={<span className="text-[11px] text-fg-3">{t("retro.workAreas.hint")}</span>}
      >
        {t("retro.workAreas.title")}
      </SectionTitle>
      {areas.length === 0 ? (
        <p className="m-0 py-3 text-[11.5px] text-fg-dim">{t("retro.none")}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12.5rem),1fr))] gap-2">
          {areas.map((item) => {
            const active = focusedArea === item.area
            return (
              <button
                key={item.area}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleArea(item.area)}
                className={
                  active
                    ? "flex cursor-pointer flex-col gap-1 rounded-[8px] border border-accent bg-accent/10 p-2.5 text-start transition-colors"
                    : "flex cursor-pointer flex-col gap-1 rounded-[8px] border border-line-soft bg-bg p-2.5 text-start transition-colors hover:border-line hover:bg-hover"
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-fg">{workAreaLabel(item.area)}</span>
                  <span className="rounded-full bg-bg-2 px-1.5 text-[10.5px] font-medium text-fg-dim tabular-nums">
                    {item.sessions}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-fg-dim tabular-nums">
                  <span>
                    {item.turns} {t("retro.projects.colTurns")}
                  </span>
                  <span>
                    {item.toolCalls} {t("retro.projects.colTools")}
                  </span>
                  <span>{item.activeMs > 0 ? formatDuration(1, item.activeMs + 1) : "—"}</span>
                </div>
              </button>
            )
          })}
        </div>
      )}
    </Card>
  )
}

/**
 * Clickable session rows that jump directly back to the session detail panel.
 */
export function SessionDrilldown({
  sessions,
  focusedArea,
  onClearFocus,
  onOpenSession,
}: {
  sessions: readonly RetrospectiveSessionRow[]
  focusedArea: WorkArea | null
  onClearFocus: () => void
  onOpenSession: (row: RetrospectiveSessionRow) => void
}): ReactElement {
  const visible = focusedArea === null ? sessions : sessions.filter((row) => row.workArea === focusedArea)
  return (
    <Card label={t("retro.drilldown.title")}>
      <SectionTitle
        count={visible.length}
        end={
          <div className="flex items-center gap-2">
            {focusedArea !== null ? (
              <>
                <Chip tone="accent">{t("retro.drilldown.filterActive", { label: workAreaLabel(focusedArea) })}</Chip>
                <button type="button" className="ci-btn--quiet ci-btn h-6 px-2 text-[11px]" onClick={onClearFocus}>
                  {t("retro.drilldown.clearFocus")}
                </button>
              </>
            ) : (
              <span className="text-[11px] text-fg-3">{t("retro.drilldown.hint")}</span>
            )}
          </div>
        }
      >
        {t("retro.drilldown.title")}
      </SectionTitle>
      {visible.length === 0 ? (
        <p className="m-0 py-3 text-[11.5px] text-fg-dim">{t("retro.none")}</p>
      ) : (
        <div className="ci-scroll max-h-96 overflow-auto">
          <table className="w-full border-collapse text-start text-[11.5px]">
            <thead className="sticky top-0 bg-bg-1">
              <tr className="border-b border-line-soft text-[10.5px] text-fg-dim">
                <th className="py-1.5 pe-3 text-start font-medium">{t("retro.drilldown.colSession")}</th>
                <th className="px-2 py-1.5 text-start font-medium">{t("retro.drilldown.colProject")}</th>
                <th className="px-2 py-1.5 text-start font-medium">{t("retro.drilldown.colDate")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.drilldown.colTurns")}</th>
                <th className="px-2 py-1.5 text-end font-medium">{t("retro.drilldown.colTools")}</th>
                <th className="py-1.5 ps-2 text-end font-medium">{t("retro.drilldown.colTokens")}</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, 60).map((row) => (
                <tr
                  key={`${row.source}:${row.id}`}
                  className="border-b border-line-soft last:border-b-0 hover:bg-hover"
                >
                  <td className="py-2 pe-3">
                    <button
                      type="button"
                      className="flex max-w-[360px] cursor-pointer items-center gap-1.5 text-start font-medium text-fg hover:text-accent"
                      title={`${row.title} · ${t("retro.drilldown.open")}`}
                      onClick={() => onOpenSession(row)}
                    >
                      <span className="shrink-0">
                        <SourceIcon source={row.source} size={12} />
                      </span>
                      <span className="truncate">{row.title}</span>
                    </button>
                  </td>
                  <td className="px-2 py-2 text-fg-dim">
                    <span className="block max-w-[160px] truncate" title={row.workdir}>
                      {row.projectLabel}
                    </span>
                  </td>
                  <td className="px-2 py-2 whitespace-nowrap text-fg-dim tabular-nums">{row.date}</td>
                  <td className="px-2 py-2 text-end tabular-nums">{row.turns}</td>
                  <td className="px-2 py-2 text-end text-fg-dim tabular-nums">
                    {row.toolCalls}
                    {row.toolErrors > 0 ? <span className="ms-1 text-[10px] text-err">({row.toolErrors})</span> : null}
                  </td>
                  <td className="py-2 ps-2 text-end text-fg-dim tabular-nums">
                    {row.totalTokens > 0 ? compactTokens(row.totalTokens) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
