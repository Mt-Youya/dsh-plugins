/**
 * The panel's top bar: product mark, view switch, per-source availability,
 * search and refresh.
 *
 * Available sources render inline as clickable filter pills inside a bounded
 * container so they never collide with the right-hand controls. Unavailable
 * sources are filtered out and folded into a compact dropdown trigger whose
 * popover lists each source's unavailability reason.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/client/toolbar
 */

import { useEffect, useRef, useState } from "react"
import type { ReactElement } from "react"

import type { ContextSource, SourceStatus } from "../../../protocol.ts"
import { t } from "../../locale/index.ts"
import { BrandMark, Glyph, SOURCE_MARKS, SourceIcon } from "../shared/icons.tsx"
import { Kbd } from "../shared/primitives.tsx"

/** Primary view modes selectable from the toolbar. */
export type PanelView = "sessions" | "retrospective"

/**
 * Human text for a source's unavailability reason.
 * @param reason - the Host's reason tag.
 * @returns the sentence, or the raw tag when it is unknown.
 */
export function reasonText(reason: string | undefined): string | undefined {
  if (reason === undefined) return undefined
  if (reason === "root-missing") return t("sources.reason.root-missing")
  if (reason === "root-unreadable") return t("sources.reason.root-unreadable")
  if (reason === "adapter-error") return t("sources.reason.adapter-error")
  return reason
}

function sourceLabel(source: ContextSource): string {
  const mark = SOURCE_MARKS[source]
  return t("handoff.language") === "zh" ? mark.label.zh : mark.label.en
}

/**
 * Compact dropdown holding every unavailable source and its reason.
 */
function UnavailableSourcesMenu({ entries }: { entries: readonly SourceStatus[] }): ReactElement {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: MouseEvent): void {
      if (containerRef.current !== null && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onPointerDown)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onPointerDown)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-dashed border-line bg-bg-1/60 px-2 text-[11px] whitespace-nowrap text-fg-dim transition-colors hover:border-line hover:bg-bg-2 hover:text-fg"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${t("sources.unavailableList")} (${entries.length})`}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="tabular-nums">{t("sources.unavailableSummary", { count: entries.length })}</span>
        <Glyph name="chevron" size={11} className={open ? "rotate-90 transition-transform" : "transition-transform"} />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={t("sources.unavailableList")}
          className="absolute start-0 top-[calc(100%+6px)] z-40 w-64 rounded-[10px] border border-line bg-bg-1 p-2 shadow-xl"
        >
          <div className="mb-1.5 flex items-center justify-between px-1.5 text-[11px] font-medium text-fg-dim">
            <span>{t("sources.unavailableList")}</span>
            <span className="tabular-nums">{entries.length}</span>
          </div>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {entries.map((entry) => {
              const reason = entry.errorDetail ?? reasonText(entry.reason) ?? t("sources.unavailable")
              return (
                <li
                  key={entry.source}
                  className="flex items-start gap-2 rounded-[7px] px-2 py-1.5 text-[11px] opacity-80"
                >
                  <span className="mt-0.5 shrink-0">
                    <SourceIcon source={entry.source} size={12} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-fg">{sourceLabel(entry.source)}</div>
                    <div className="truncate text-[10.5px] text-fg-dim" title={reason}>
                      {reason}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Per-source availability pills; available pills filter the view, unavailable
 * sources fold into a single popover trigger.
 */
function SourceStrip({
  sources,
  activeSources,
  onToggleSource,
}: {
  sources: SourceStatus[]
  activeSources: readonly ContextSource[]
  onToggleSource: (source: ContextSource) => void
}): ReactElement | null {
  if (sources.length === 0) return null
  const available = sources.filter((entry) => entry.available)
  const unavailable = sources.filter((entry) => !entry.available)

  return (
    <div className="hidden min-w-0 flex-1 items-center gap-1.5 @3xl:flex">
      {available.length > 0 ? (
        <ul
          className="ci-scroll m-0 flex min-w-0 list-none items-center gap-1.5 overflow-x-auto p-0"
          aria-label={t("sources.title")}
        >
          {available.map((entry) => {
            const mark = SOURCE_MARKS[entry.source]
            const active = activeSources.includes(entry.source)
            const action = active ? t("sources.filterActive") : t("sources.filterHint")
            const label = sourceLabel(entry.source)
            return (
              <li key={entry.source} className="shrink-0">
                <button
                  type="button"
                  className="ci-src-toggle"
                  style={{ ["--ci-src-brand" as string]: mark.brand }}
                  aria-pressed={active}
                  aria-label={`${label} · ${action}`}
                  title={`${label} · ${action} · ${entry.root ?? ""}`}
                  onClick={() => onToggleSource(entry.source)}
                >
                  <SourceIcon source={entry.source} size={12} />
                  <span className="ci-src-toggle__label font-medium">{label}</span>
                  <span className="text-fg-dim tabular-nums">{String(entry.sessions ?? "—")}</span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
      {unavailable.length > 0 ? <UnavailableSourcesMenu entries={unavailable} /> : null}
    </div>
  )
}

/**
 * The bar.
 */
export function Toolbar({
  sources,
  activeSources,
  onToggleSource,
  busy,
  sidebarOpen,
  onToggleSidebar,
  onSearch,
  onRefresh,
  onSettings,
  view = "sessions",
  onChangeView,
}: {
  sources: SourceStatus[]
  activeSources: readonly ContextSource[]
  onToggleSource: (source: ContextSource) => void
  busy: boolean
  sidebarOpen: boolean
  onToggleSidebar: () => void
  onSearch: () => void
  onRefresh: () => void
  onSettings?: () => void
  view?: PanelView
  onChangeView?: (next: PanelView) => void
}): ReactElement {
  return (
    <header className="flex h-12 min-w-0 shrink-0 items-center gap-2.5 border-b border-line-soft bg-bg px-3">
      {view === "sessions" ? (
        <button
          type="button"
          className="ci-icon-btn shrink-0"
          aria-pressed={sidebarOpen}
          aria-label={t("toolbar.sidebar")}
          title={t("toolbar.sidebar")}
          onClick={onToggleSidebar}
        >
          <Glyph name="sidebar" size={15} />
        </button>
      ) : null}
      <div className="flex shrink-0 items-center gap-2">
        <BrandMark size={24} />
        <h1 className="m-0 text-[13.5px] font-semibold whitespace-nowrap">{t("entry.label")}</h1>
      </div>
      {onChangeView === undefined ? null : (
        <nav
          className="inline-flex shrink-0 items-center gap-0.5 rounded-[8px] border border-line-soft bg-bg-1 p-0.5"
          aria-label={t("entry.label")}
        >
          <button
            type="button"
            className={
              view === "sessions"
                ? "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] bg-bg-3 px-2.5 text-[11.5px] font-medium whitespace-nowrap text-fg"
                : "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-fg-dim hover:text-fg"
            }
            aria-pressed={view === "sessions"}
            onClick={() => onChangeView("sessions")}
          >
            {t("nav.sessions")}
          </button>
          <button
            type="button"
            className={
              view === "retrospective"
                ? "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] bg-bg-3 px-2.5 text-[11.5px] font-medium whitespace-nowrap text-fg"
                : "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-fg-dim hover:text-fg"
            }
            aria-pressed={view === "retrospective"}
            onClick={() => onChangeView("retrospective")}
          >
            <Glyph name="chart" size={12} />
            <span>{t("nav.retrospective")}</span>
          </button>
        </nav>
      )}
      <SourceStrip sources={sources} activeSources={activeSources} onToggleSource={onToggleSource} />
      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        {onSettings === undefined ? null : (
          <button type="button" className="ci-btn active:bg-bg-3" onClick={onSettings} aria-label={t("settings.title")}>
            {t("settings.title")}
          </button>
        )}
        <button type="button" className="ci-search w-[clamp(140px,22cqw,240px)]" onClick={onSearch}>
          <Glyph name="search" size={13} />
          <span className="flex-1 truncate">{t("search.trigger")}</span>
          <Kbd>⌘K</Kbd>
        </button>
        <button
          type="button"
          className="ci-icon-btn"
          onClick={onRefresh}
          aria-label={t("panel.refresh")}
          title={t("panel.refresh")}
        >
          <span className={busy ? "inline-grid motion-safe:animate-spin" : "inline-grid"}>
            <Glyph name="refresh" size={15} />
          </span>
        </button>
      </div>
    </header>
  )
}
