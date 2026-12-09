/**
 * Self-contained offline HTML and JSON report exporter for retrospectives.
 *
 * All downloads happen purely in the browser via `Blob` URLs — the plugin never
 * writes report files onto the Host filesystem.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/client/retrospective-export
 */

import type { RetrospectiveValue } from "../../protocol/retrospective.ts"
import {
  type ExportedRetrospective,
  type PrivacyMode,
  sanitizeRetrospectiveForExport,
} from "../../shared/privacy-redact.ts"
import { compactTokens, formatDuration } from "./format.ts"

export type ExportLocale = "zh" | "en"

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function safeJsonEmbed(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026")
}

function formatDelta(current: number, prior: number): string {
  const diff = current - prior
  if (diff === 0) return "0%"
  const sign = diff > 0 ? "+" : ""
  if (prior === 0) return `${sign}${current}`
  return `${sign}${Math.round((diff / prior) * 100)}%`
}

function buildSectionTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return `<p class="muted">—</p>`
  const head = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")
  const body = rows.map((cells) => `<tr>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

/** Build a standalone, offline-ready HTML report from a retrospective payload. */
export function buildOfflineReportHtml(
  report: RetrospectiveValue,
  mode: PrivacyMode,
  locale: ExportLocale,
  labels: {
    title: string
    privacyLabel: string
    windowLabel: string
    recommendations: readonly { title: string; why: string; prompt: string; priority: string }[]
    causeName: (cause: string) => string
    signalName: (kind: string) => string
  },
): string {
  const sanitized: ExportedRetrospective = sanitizeRetrospectiveForExport(report, mode)
  const zh = locale === "zh"
  const { totals, comparison, friction, dshTelemetry } = sanitized

  const kpis = [
    [zh ? "会话数" : "Sessions", String(totals.sessions)],
    [zh ? "总轮次" : "Turns", String(totals.turns)],
    [zh ? "工具调用" : "Tool calls", `${totals.toolCalls} (${zh ? "报错" : "err"} ${totals.toolErrors})`],
    [zh ? "活跃时长" : "Active time", totals.activeMs > 0 ? formatDuration(1, totals.activeMs + 1) : "—"],
    [zh ? "Token 用量" : "Tokens", totals.tokens.total > 0 ? compactTokens(totals.tokens.total) : "—"],
    [zh ? "最高并发" : "Peak concurrent", String(sanitized.concurrency.maxConcurrent)],
  ]

  const comparisonHtml =
    comparison === null
      ? ""
      : `<section class="card"><h2>${zh ? "前后时段对比" : "Period Comparison"}</h2>${buildSectionTable(
          [zh ? "指标" : "Metric", zh ? "前半段" : "Prior", zh ? "后半段" : "Current", zh ? "变化" : "Delta"],
          [
            [
              zh ? "会话数" : "Sessions",
              String(comparison.prior.sessions),
              String(comparison.current.sessions),
              formatDelta(comparison.current.sessions, comparison.prior.sessions),
            ],
            [
              zh ? "轮次" : "Turns",
              String(comparison.prior.turns),
              String(comparison.current.turns),
              formatDelta(comparison.current.turns, comparison.prior.turns),
            ],
            [
              zh ? "工具调用" : "Tool calls",
              String(comparison.prior.toolCalls),
              String(comparison.current.toolCalls),
              formatDelta(comparison.current.toolCalls, comparison.prior.toolCalls),
            ],
            [
              "Token",
              compactTokens(comparison.prior.totalTokens),
              compactTokens(comparison.current.totalTokens),
              formatDelta(comparison.current.totalTokens, comparison.prior.totalTokens),
            ],
          ],
        )}</section>`

  const projectsHtml = buildSectionTable(
    [
      zh ? "项目" : "Project",
      zh ? "会话" : "Sessions",
      zh ? "轮次" : "Turns",
      zh ? "工具" : "Tools",
      "Token",
      zh ? "常用工具" : "Top tools",
    ],
    sanitized.projects
      .slice(0, 20)
      .map((p) => [
        p.label,
        String(p.sessions),
        String(p.turns),
        String(p.toolCalls),
        compactTokens(p.totalTokens),
        p.topTools.slice(0, 3).join(", "),
      ]),
  )

  const frictionHtml =
    friction.signals.length === 0 && friction.failureCauses.length === 0
      ? `<p class="muted">${zh ? "当前范围内未检测到明显摩擦信号。" : "No significant friction signals detected."}</p>`
      : `${buildSectionTable(
          [zh ? "摩擦信号" : "Friction signal", zh ? "次数" : "Count", zh ? "影响会话" : "Sessions"],
          friction.signals.map((sig) => [labels.signalName(sig.kind), String(sig.count), String(sig.affectedSessions)]),
        )}${
          friction.failureCauses.length > 0
            ? `<h3>${zh ? "失败根因分布" : "Failure Root Causes"}</h3>${buildSectionTable(
                [zh ? "根因" : "Root cause", zh ? "次数" : "Count"],
                friction.failureCauses.map((c) => [labels.causeName(c.cause), String(c.count)]),
              )}`
            : ""
        }`

  const recHtml =
    labels.recommendations.length === 0
      ? ""
      : `<section class="card"><h2>${zh ? "可执行改进建议" : "Actionable Recommendations"}</h2><div class="rec-list">${labels.recommendations
          .map(
            (rec) =>
              `<div class="rec"><div class="rec-head"><strong>${escapeHtml(rec.title)}</strong><span class="badge">${escapeHtml(rec.priority)}</span></div><p class="muted">${escapeHtml(rec.why)}</p><pre>${escapeHtml(rec.prompt)}</pre></div>`,
          )
          .join("")}</div></section>`

  const hasTelemetry = Object.values(dshTelemetry).some((count) => count > 0)
  const telemetryHtml = !hasTelemetry
    ? ""
    : `<section class="card"><h2>${zh ? "DSH 生命周期遥测" : "DSH Lifecycle Telemetry"}</h2>${buildSectionTable(
        [zh ? "事件类别" : "Category", zh ? "计数" : "Count"],
        [
          [
            zh ? "官方恢复（结果未知 / 未启动）" : "Recovery (outcome unknown / not started)",
            `${dshTelemetry.recoveryOutcomeUnknown} / ${dshTelemetry.recoveryNotStarted}`,
          ],
          [zh ? "调用方取消 (ABORTED)" : "Caller cancelled (ABORTED)", String(dshTelemetry.cancelledCalls)],
          [
            zh ? "审批未授予（取消 / 不可用）" : "Approval non-grant (cancelled / unavailable)",
            `${dshTelemetry.approvalCancelled} / ${dshTelemetry.approvalUnavailable}`,
          ],
          [
            zh ? "权限拒绝 / 审批拒绝" : "Permission denied / rejected approvals",
            `${dshTelemetry.permissionDenied} / ${dshTelemetry.deniedApprovals}`,
          ],
          [
            zh ? "PTC 内嵌子调用（总数 / 失败）" : "Inner PTC calls (total / failed)",
            `${dshTelemetry.innerCalls} / ${dshTelemetry.innerFailures}`,
          ],
          [
            zh ? "LLM 重试（次数 / 链数）" : "LLM retries (attempts / chains)",
            `${dshTelemetry.llmRetries} / ${dshTelemetry.llmRetryChains}`,
          ],
          [
            zh ? "后台任务（注册 / 完成 / 失败 / 运行中）" : "Background jobs (reg / done / fail / pending)",
            `${dshTelemetry.jobsRegistered} / ${dshTelemetry.jobsCompleted} / ${dshTelemetry.jobsFailed} / ${dshTelemetry.jobsPending}`,
          ],
          [
            zh ? "工作目录切换 / Team 成员 / 任务" : "CWD changes / Team members / Tasks",
            `${dshTelemetry.cwdChanges} / ${dshTelemetry.teamMembers} / ${dshTelemetry.teamTasks}`,
          ],
        ],
      )}</section>`

  const sessionsHtml =
    mode === "metrics"
      ? `<p class="muted">${zh ? "当前为 metrics 仅统计模式，已省略会话标题与明细。" : "Session titles and rows are omitted in metrics-only privacy mode."}</p>`
      : buildSectionTable(
          [
            zh ? "来源" : "Source",
            zh ? "会话" : "Session",
            zh ? "项目" : "Project",
            zh ? "日期" : "Date",
            zh ? "轮次" : "Turns",
            zh ? "工具" : "Tools",
            "Token",
          ],
          sanitized.sessions
            .slice(0, 100)
            .map((s) => [
              s.source,
              s.title,
              s.projectLabel,
              s.date,
              String(s.turns),
              String(s.toolCalls),
              compactTokens(s.totalTokens),
            ]),
        )

  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(labels.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#ffffff;--card:#f7f7f8;--fg:#1c1d21;--muted:#606571;--border:#e2e4e9;--accent:#4d6bfe;}
@media (prefers-color-scheme:dark){:root{--bg:#16171a;--card:#1f2126;--fg:#ecedf0;--muted:#9aa0ad;--border:#2e3139;--accent:#6f86ff;}}
*{box-sizing:border-box}body{margin:0;padding:24px;font:14px/1.55 system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg)}
.wrap{max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:16px}
h1{margin:0;font-size:20px}h2{margin:0 0 12px;font-size:15px}h3{margin:14px 0 8px;font-size:13px}
.meta{color:var(--muted);font-size:12px;display:flex;flex-wrap:wrap;gap:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.kpi,.card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:14px}
.kpi-label{font-size:12px;color:var(--muted)}.kpi-val{font-size:20px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--border)}
th{color:var(--muted);font-weight:500}.muted{color:var(--muted);margin:0}.badge{font-size:11px;padding:2px 7px;border-radius:999px;border:1px solid var(--border);color:var(--accent)}
.rec-list{display:flex;flex-direction:column;gap:10px}.rec{border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--bg)}
.rec-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:4px}
pre{margin:8px 0 0;padding:8px;border-radius:6px;background:var(--card);border:1px solid var(--border);white-space:pre-wrap;font:12px/1.45 ui-monospace,SFMono-Regular,monospace}
</style>
</head>
<body>
<main class="wrap">
  <header>
    <h1>${escapeHtml(labels.title)}</h1>
    <div class="meta">
      <span>${escapeHtml(labels.windowLabel)}</span>
      <span>${escapeHtml(labels.privacyLabel)}</span>
      <span>${escapeHtml(sanitized.exportedAt)}</span>
    </div>
  </header>
  <section class="grid">${kpis.map(([k, v]) => `<div class="kpi"><div class="kpi-label">${escapeHtml(k!)}</div><div class="kpi-val">${escapeHtml(v!)}</div></div>`).join("")}</section>
  ${comparisonHtml}
  <section class="card"><h2>${zh ? "项目投入排行" : "Projects Breakdown"}</h2>${projectsHtml}</section>
  <section class="card"><h2>${zh ? "摩擦与失败根因" : "Friction & Failure Root Causes"}</h2>${frictionHtml}</section>
  ${recHtml}
  ${telemetryHtml}
  <section class="card"><h2>${zh ? "会话明细" : "Sessions"}</h2>${sessionsHtml}</section>
</main>
<script id="retrospective-data" type="application/json">${safeJsonEmbed(sanitized)}</script>
</body>
</html>`
}

/** Build a pretty-printed privacy-sanitized JSON export string. */
export function buildOfflineReportJson(report: RetrospectiveValue, mode: PrivacyMode): string {
  return JSON.stringify(sanitizeRetrospectiveForExport(report, mode), null, 2)
}

/** Trigger a client-side file download without writing to the Host filesystem. */
export function triggerBrowserDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.rel = "noopener"
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
