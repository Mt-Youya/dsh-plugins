/**
 * SVG and bar visualizations for the cross-session retrospective dashboard.
 *
 * Uses the plugin's own theme tokens so light and dark themes stay consistent
 * without external chart libraries.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/client/retrospective-charts
 */

import { useState } from "react"
import type { ReactElement } from "react"

import type { DailyPoint } from "../../../protocol/retrospective.ts"
import { t } from "../../locale/index.ts"
import { compactTokens } from "../../model/format.ts"
import { Card, SectionTitle } from "../shared/primitives.tsx"

type TrendMetric = "sessions" | "turns" | "toolCalls" | "tokens"

const TREND_METRICS: readonly {
  key: TrendMetric
  labelKey: "retro.trend.sessions" | "retro.trend.turns" | "retro.trend.tools" | "retro.trend.tokens"
}[] = [
  { key: "sessions", labelKey: "retro.trend.sessions" },
  { key: "turns", labelKey: "retro.trend.turns" },
  { key: "toolCalls", labelKey: "retro.trend.tools" },
  { key: "tokens", labelKey: "retro.trend.tokens" },
]

function formatMetric(metric: TrendMetric, value: number): string {
  return metric === "tokens" ? compactTokens(value) : String(value)
}

/**
 * Interactive daily activity line chart with metric switcher.
 */
export function TrendChart({ daily }: { daily: readonly DailyPoint[] }): ReactElement {
  const [metric, setMetric] = useState<TrendMetric>("sessions")
  const [hovered, setHovered] = useState<number | null>(null)

  const width = 760
  const height = 160
  const padX = 14
  const padY = 16
  const innerW = width - padX * 2
  const innerH = height - padY * 2

  const values = daily.map((point) => point[metric])
  const maxValue = Math.max(1, ...values)

  const xOf = (index: number): number =>
    daily.length <= 1 ? padX + innerW / 2 : padX + (index / (daily.length - 1)) * innerW
  const yOf = (value: number): number => padY + (1 - value / maxValue) * innerH

  const line = daily
    .map((point, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)},${yOf(point[metric]).toFixed(1)}`)
    .join(" ")
  const area =
    daily.length === 0
      ? ""
      : `${line} L${xOf(daily.length - 1).toFixed(1)},${(padY + innerH).toFixed(1)} L${xOf(0).toFixed(1)},${(padY + innerH).toFixed(1)} Z`

  const activePoint = hovered !== null ? daily[hovered] : undefined

  return (
    <Card label={t("retro.trend.title")}>
      <SectionTitle
        end={
          <div className="inline-flex items-center gap-1 rounded-[7px] border border-line-soft bg-bg p-0.5">
            {TREND_METRICS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={
                  metric === item.key
                    ? "cursor-pointer rounded-[5px] bg-bg-3 px-2 py-0.5 text-[11px] font-medium text-fg"
                    : "cursor-pointer rounded-[5px] px-2 py-0.5 text-[11px] text-fg-dim hover:text-fg"
                }
                aria-pressed={metric === item.key}
                onClick={() => setMetric(item.key)}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>
        }
      >
        {t("retro.trend.title")}
      </SectionTitle>
      {daily.length === 0 ? (
        <p className="m-0 py-6 text-center text-[11.5px] text-fg-dim">{t("retro.none")}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="flex h-4 items-center justify-between text-[11px] text-fg-dim tabular-nums">
            <span>
              {activePoint === undefined
                ? `${daily[0]!.date} — ${daily.at(-1)!.date}`
                : `${activePoint.date} · ${formatMetric(metric, activePoint[metric])}`}
            </span>
            <span>max {formatMetric(metric, maxValue)}</span>
          </div>
          <svg
            viewBox={`0 0 ${String(width)} ${String(height)}`}
            className="block h-40 w-full overflow-visible"
            role="img"
            aria-label={t("retro.trend.title")}
          >
            {[0, 0.5, 1].map((ratio) => {
              const y = padY + ratio * innerH
              return (
                <line
                  key={ratio}
                  x1={padX}
                  x2={width - padX}
                  y1={y}
                  y2={y}
                  className="stroke-line-soft [vector-effect:non-scaling-stroke]"
                  strokeDasharray={ratio === 1 ? undefined : "3 3"}
                />
              )
            })}
            <path d={area} className="fill-accent opacity-[0.12]" />
            <path
              d={line}
              className="fill-none stroke-accent stroke-2 [stroke-linejoin:round] [vector-effect:non-scaling-stroke]"
            />
            {daily.map((point, index) => {
              const cx = xOf(index)
              const cy = yOf(point[metric])
              const isHot = hovered === index
              return (
                <g
                  key={point.date}
                  onMouseEnter={() => setHovered(index)}
                  onMouseLeave={() => setHovered((cur) => (cur === index ? null : cur))}
                >
                  <circle cx={cx} cy={cy} r={10} className="cursor-pointer fill-transparent">
                    <title>{`${point.date}: ${formatMetric(metric, point[metric])}`}</title>
                  </circle>
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isHot ? 4.5 : daily.length > 45 ? 2 : 3}
                    className={isHot ? "fill-accent stroke-bg stroke-2" : "fill-bg stroke-accent stroke-[1.6]"}
                  />
                </g>
              )
            })}
          </svg>
        </div>
      )}
    </Card>
  )
}

/**
 * 24-hour local activity distribution bar chart.
 */
export function HourBars({ hours }: { hours: readonly number[] }): ReactElement {
  const max = Math.max(1, ...hours)
  let peakHour = 0
  let peakCount = 0
  hours.forEach((count, hour) => {
    if (count > peakCount) {
      peakCount = count
      peakHour = hour
    }
  })

  return (
    <Card label={t("retro.hours.title")}>
      <SectionTitle
        end={
          peakCount > 0 ? (
            <span className="text-[11px] text-fg-dim tabular-nums">
              {t("retro.hours.peak", { hour: String(peakHour).padStart(2, "0"), count: peakCount })}
            </span>
          ) : undefined
        }
      >
        {t("retro.hours.title")}
      </SectionTitle>
      <div className="flex h-28 items-end gap-1 pt-2" role="img" aria-label={t("retro.hours.title")}>
        {hours.map((count, hour) => {
          const pct = count === 0 ? 0 : Math.max(8, Math.round((count / max) * 100))
          const isPeak = count > 0 && hour === peakHour
          const hourKey = `h-${String(hour).padStart(2, "0")}`
          return (
            <div
              key={hourKey}
              className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
              title={`${String(hour).padStart(2, "0")}:00 — ${count}`}
            >
              <div className="flex w-full flex-1 items-end">
                <div
                  className={
                    isPeak
                      ? "w-full rounded-t-[3px] bg-accent"
                      : count > 0
                        ? "w-full rounded-t-[3px] bg-accent/45"
                        : "h-[2px] w-full rounded-t-[2px] bg-bg-3"
                  }
                  style={count > 0 ? { blockSize: `${pct}%` } : undefined}
                />
              </div>
              <span className="text-[9.5px] text-fg-3 tabular-nums">
                {hour % 4 === 0 ? String(hour).padStart(2, "0") : ""}
              </span>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

const WEEKDAY_KEYS = [
  "retro.weekday.0",
  "retro.weekday.1",
  "retro.weekday.2",
  "retro.weekday.3",
  "retro.weekday.4",
  "retro.weekday.5",
  "retro.weekday.6",
] as const

/**
 * Monday–Sunday session distribution bar chart.
 */
export function WeekdayBars({ weekdays }: { weekdays: readonly number[] }): ReactElement {
  const max = Math.max(1, ...weekdays)
  let peakIdx = 0
  let peakCount = 0
  weekdays.forEach((count, index) => {
    if (count > peakCount) {
      peakCount = count
      peakIdx = index
    }
  })

  return (
    <Card label={t("retro.weekdays.title")}>
      <SectionTitle>{t("retro.weekdays.title")}</SectionTitle>
      <div className="flex h-28 items-end gap-2 pt-2" role="img" aria-label={t("retro.weekdays.title")}>
        {weekdays.map((count, index) => {
          const pct = count === 0 ? 0 : Math.max(10, Math.round((count / max) * 100))
          const isPeak = count > 0 && index === peakIdx
          const dayKey = WEEKDAY_KEYS[index]!
          const label = t(dayKey)
          return (
            <div
              key={dayKey}
              className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
              title={`${label}: ${count}`}
            >
              <span className="text-[10px] text-fg-dim tabular-nums">{count > 0 ? count : ""}</span>
              <div className="flex w-full flex-1 items-end">
                <div
                  className={
                    isPeak
                      ? "w-full rounded-t-[4px] bg-accent"
                      : count > 0
                        ? "w-full rounded-t-[4px] bg-accent/45"
                        : "h-[2px] w-full rounded-t-[2px] bg-bg-3"
                  }
                  style={count > 0 ? { blockSize: `${pct}%` } : undefined}
                />
              </div>
              <span className="text-[10.5px] text-fg-3">{label}</span>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

export interface RankItem {
  label: string
  value: number
  meta?: string
  warn?: string
}

/**
 * Horizontal proportional rank list (tools, MCP servers, skills, file types, session types).
 */
export function RankBars({ title, items }: { title: string; items: readonly RankItem[] }): ReactElement {
  const max = Math.max(1, ...items.map((item) => item.value))
  return (
    <Card label={title}>
      <SectionTitle count={items.length}>{title}</SectionTitle>
      {items.length === 0 ? (
        <p className="m-0 py-3 text-[11.5px] text-fg-dim">{t("retro.none")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((item) => {
            const pct = Math.max(4, Math.round((item.value / max) * 100))
            return (
              <li key={item.label} className="flex min-w-0 flex-col gap-1">
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="min-w-0 truncate font-medium text-fg" title={item.label}>
                    {item.label}
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-fg-dim tabular-nums">
                    {item.meta === undefined ? null : <span className="text-fg-3">{item.meta}</span>}
                    {item.warn === undefined ? null : <span className="text-err">{item.warn}</span>}
                    <strong className="font-semibold text-fg">{item.value}</strong>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-3" aria-hidden="true">
                  <div className="h-full rounded-full bg-accent/70" style={{ inlineSize: `${pct}%` }} />
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
