/**
 * Independent DSH slash command `/sessions-insight`.
 *
 * Kept distinct from `/session-insights` so users who install other plugins
 * never hit a command-name collision. Runs purely in memory over the plugin's
 * multi-source readers and never writes files to disk.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/host/retrospective-command
 */

import { CONTEXT_SOURCES, isContextSource, type Source } from "@cyrusdoyle/dsh-session-contract"

import type { FailureCause, RetrospectiveValue, SessionType, WorkArea } from "../../protocol/retrospective.ts"
import { buildRetrospective, type RetrospectiveDeps } from "../views/retrospective.ts"

/** Structural face of DSH's `commands` service. */
export interface CommandsServiceFace {
  register(spec: {
    name: string
    description: string
    input?: { hint?: string }
    handler: (invocation: {
      rawInput?: string
      signal?: AbortSignal
    }) => Promise<{ kind: "success" | "error"; text: string }>
  }): unknown
}

export const COMMAND_NAME = "sessions-insight"

export const COMMAND_HINT = "[--days N | --all] [--project PATH] [--source NAME] [--locale zh|en] [--help]"

export type CommandLocale = "zh" | "en"

export interface ParsedCommandArgs {
  help: boolean
  days: number
  sources: Source[]
  workdir?: string
  locale: CommandLocale
}

const AREA_LABELS: Record<CommandLocale, Record<WorkArea, string>> = {
  zh: {
    software_engineering: "软件工程",
    research_writing: "研究写作",
    experiments_data: "实验与数据",
    documents_presentations: "文档与演示",
    skills_configuration: "技能与配置",
    web_sites: "前端与网页",
    general: "通用",
  },
  en: {
    software_engineering: "Software engineering",
    research_writing: "Research & writing",
    experiments_data: "Experiments & data",
    documents_presentations: "Docs & slides",
    skills_configuration: "Skills & config",
    web_sites: "Web & frontend",
    general: "General",
  },
}

const CAUSE_LABELS: Record<CommandLocale, Record<FailureCause, string>> = {
  zh: {
    permission_boundary: "权限边界",
    timeout: "超时",
    missing_dependency: "缺依赖/命令",
    encoding_locale: "编码/Locale",
    shell_syntax: "语法错误",
    missing_path: "路径缺失",
    network_auth: "网络/鉴权",
    test_validation: "测试/校验失败",
    other: "其他",
  },
  en: {
    permission_boundary: "Permission",
    timeout: "Timeout",
    missing_dependency: "Missing dep",
    encoding_locale: "Encoding",
    shell_syntax: "Syntax",
    missing_path: "Missing path",
    network_auth: "Network/auth",
    test_validation: "Test/validation",
    other: "Other",
  },
}

const SESSION_TYPE_LABELS: Record<CommandLocale, Record<SessionType, string>> = {
  zh: {
    quick_check: "快问快答",
    multi_agent: "多智能体",
    tool_driven: "工具密集",
    research: "检索调研",
    conversation: "对话交流",
  },
  en: {
    quick_check: "Quick check",
    multi_agent: "Multi-agent",
    tool_driven: "Tool-driven",
    research: "Research",
    conversation: "Conversation",
  },
}

function tokenize(raw: string): string[] {
  const matches = raw.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)
  if (matches === null) return []
  return matches.map((token) => token.replace(/^["']|["']$/g, ""))
}

/** Parse raw slash command arguments into validated retrospective options. */
export function parseCommandArgs(rawInput = ""): { ok: true; value: ParsedCommandArgs } | { ok: false; error: string } {
  const tokens = tokenize(rawInput)
  let help = false
  let days = 30
  let workdir: string | undefined
  let locale: CommandLocale = "zh"
  const pickedSources: Source[] = []

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token === "--help" || token === "-h") {
      help = true
      continue
    }
    if (token === "--all") {
      days = 0
      continue
    }
    if (token === "--days") {
      const value = tokens[++i]
      if (value === undefined || !/^\d+$/.test(value)) {
        return { ok: false, error: "--days requires a non-negative integer (0 for all history)" }
      }
      const parsed = Number(value)
      if (!Number.isSafeInteger(parsed) || parsed > 3650) {
        return { ok: false, error: "--days must be between 0 and 3650" }
      }
      days = parsed
      continue
    }
    if (token === "--project" || token === "--workdir") {
      const value = tokens[++i]
      if (value === undefined || value.trim() === "") {
        return { ok: false, error: `${token} requires a path value` }
      }
      workdir = value.trim()
      continue
    }
    if (token === "--source") {
      const value = tokens[++i]
      if (value === undefined || value.trim() === "") {
        return { ok: false, error: "--source requires one or more comma-separated source names" }
      }
      for (const part of value.split(",")) {
        const trimmed = part.trim().toLowerCase()
        if (trimmed === "") continue
        if (!isContextSource(trimmed)) {
          return {
            ok: false,
            error: `unknown source "${trimmed}"; available: ${CONTEXT_SOURCES.join(", ")}`,
          }
        }
        if (!pickedSources.includes(trimmed)) pickedSources.push(trimmed)
      }
      continue
    }
    if (token === "--locale") {
      const value = tokens[++i]?.trim().toLowerCase()
      if (value === "en" || value === "en-us") locale = "en"
      else if (value === "zh" || value === "zh-cn") locale = "zh"
      else return { ok: false, error: "--locale must be zh or en" }
      continue
    }
    return { ok: false, error: `unknown option: ${token}` }
  }

  return {
    ok: true,
    value: {
      help,
      days,
      sources: pickedSources.length === 0 ? [...CONTEXT_SOURCES] : pickedSources,
      ...(workdir === undefined ? {} : { workdir }),
      locale,
    },
  }
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function formatHours(ms: number, locale: CommandLocale): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return locale === "zh" ? `${minutes} 分钟` : `${minutes}m`
  const hours = ms / 3_600_000
  return locale === "zh" ? `${hours.toFixed(1)} 小时` : `${hours.toFixed(1)}h`
}

function formatDelta(current: number, prior: number): string {
  const diff = current - prior
  const sign = diff > 0 ? "+" : ""
  if (prior === 0) return current === 0 ? "0%" : `${sign}${current}`
  const pct = Math.round((diff / prior) * 100)
  return `${sign}${pct}%`
}

function usageText(locale: CommandLocale): string {
  if (locale === "en") {
    return [
      `**/${COMMAND_NAME}** ${COMMAND_HINT}`,
      "",
      "Summarize cross-source session activity across all configured sources (Claude, DSH, Codex, Cursor, Pi, Antigravity, VS Code, Cline/Roo).",
      "- `--days N`: trailing N days (default 30; 0 = all history)",
      "- `--all`: include all recorded history",
      "- `--project PATH`: filter to a workdir (exact or prefix)",
      `- \`--source NAME\`: filter sources (${CONTEXT_SOURCES.join(", ")})`,
      "- `--locale zh|en`: report language (default zh)",
    ].join("\n")
  }
  return [
    `**/${COMMAND_NAME}** ${COMMAND_HINT}`,
    "",
    "汇总全部已配置来源（Claude / DSH / Codex / Cursor / Pi / Antigravity / VS Code 系 / Cline·Roo）的跨会话回顾统计：",
    "- `--days N`：统计最近 N 天（默认 30；填 0 表示全部历史）",
    "- `--all`：统计全部历史",
    "- `--project PATH`：按工作目录筛选（支持路径前缀）",
    `- \`--source NAME\`：按来源筛选（可选：${CONTEXT_SOURCES.join(", ")}）`,
    "- `--locale zh|en`：输出语言（默认 zh）",
  ].join("\n")
}

/** Render a concise Markdown retrospective report for chat output. */
export function formatRetrospectiveMarkdown(report: RetrospectiveValue, locale: CommandLocale): string {
  const zh = locale === "zh"
  const windowLabel =
    report.days === 0 ? (zh ? "全部历史" : "All history") : zh ? `最近 ${report.days} 天` : `Last ${report.days} days`
  const lines: string[] = []
  lines.push(zh ? `### 会话回顾（${windowLabel}）` : `### Session Retrospective (${windowLabel})`)
  if (report.workdir !== undefined) {
    lines.push(zh ? `- 筛选项目：\`${report.workdir}\`` : `- Project filter: \`${report.workdir}\``)
  }

  const { totals, comparison, concurrency } = report
  if (totals.sessions === 0) {
    lines.push("")
    lines.push(
      zh
        ? "当前筛选范围内没有找到可分析的会话。可以尝试调大 `--days` 或移除 `--project` / `--source` 筛选。"
        : "No sessions matched the selected range. Try a larger `--days` window or remove `--project` / `--source` filters.",
    )
    return lines.join("\n")
  }

  lines.push("")
  lines.push(
    zh
      ? `- **总览**：${totals.sessions} 个会话 · ${totals.turns} 轮 · ${totals.toolCalls} 次工具调用（报错 ${totals.toolErrors}） · 活跃 ${formatHours(totals.activeMs, locale)} · Token ${formatTokens(totals.tokens.total)}`
      : `- **Overview**: ${totals.sessions} sessions · ${totals.turns} turns · ${totals.toolCalls} tool calls (${totals.toolErrors} errors) · active ${formatHours(totals.activeMs, locale)} · ${formatTokens(totals.tokens.total)} tokens`,
  )

  if (comparison !== null) {
    const { prior, current } = comparison
    lines.push(
      zh
        ? `- **前后时段对比**：会话 ${prior.sessions} → ${current.sessions}（${formatDelta(current.sessions, prior.sessions)}）· 轮次 ${prior.turns} → ${current.turns}（${formatDelta(current.turns, prior.turns)}）· 工具 ${prior.toolCalls} → ${current.toolCalls}（${formatDelta(current.toolCalls, prior.toolCalls)}）· Token ${formatTokens(prior.totalTokens)} → ${formatTokens(current.totalTokens)}（${formatDelta(current.totalTokens, prior.totalTokens)}）`
        : `- **Period comparison**: sessions ${prior.sessions} → ${current.sessions} (${formatDelta(current.sessions, prior.sessions)}) · turns ${prior.turns} → ${current.turns} (${formatDelta(current.turns, prior.turns)}) · tools ${prior.toolCalls} → ${current.toolCalls} (${formatDelta(current.toolCalls, prior.toolCalls)}) · tokens ${formatTokens(prior.totalTokens)} → ${formatTokens(current.totalTokens)} (${formatDelta(current.totalTokens, prior.totalTokens)})`,
    )
  }

  if (concurrency.maxConcurrent > 1) {
    lines.push(
      zh
        ? `- **并发会话**：最高同时 ${concurrency.maxConcurrent} 个 · ${concurrency.overlappingSessions} 个会话存在时段重叠`
        : `- **Concurrency**: peak ${concurrency.maxConcurrent} concurrent · ${concurrency.overlappingSessions} overlapping sessions`,
    )
  }

  let peakHour = 0
  let peakHourCount = 0
  report.hours.forEach((count, hour) => {
    if (count > peakHourCount) {
      peakHourCount = count
      peakHour = hour
    }
  })
  if (peakHourCount > 0) {
    const hourText = `${String(peakHour).padStart(2, "0")}:00–${String((peakHour + 1) % 24).padStart(2, "0")}:00`
    lines.push(
      zh
        ? `- **高峰时段**：${hourText}（${peakHourCount} 个会话）`
        : `- **Peak hour**: ${hourText} (${peakHourCount} sessions)`,
    )
  }

  if (report.projects.length > 0) {
    lines.push("")
    lines.push(zh ? "**项目投入 Top 5**" : "**Top 5 Projects**")
    for (const proj of report.projects.slice(0, 5)) {
      const tools = proj.topTools.length > 0 ? ` · ${proj.topTools.slice(0, 3).join(", ")}` : ""
      lines.push(
        zh
          ? `- \`${proj.label}\`：${proj.sessions} 会话 · ${proj.turns} 轮 · ${formatHours(proj.activeMs, locale)} · ${formatTokens(proj.totalTokens)} tokens${tools}`
          : `- \`${proj.label}\`: ${proj.sessions} sessions · ${proj.turns} turns · ${formatHours(proj.activeMs, locale)} · ${formatTokens(proj.totalTokens)} tokens${tools}`,
      )
    }
  }

  if (report.workAreas.length > 0) {
    const areaSummary = report.workAreas
      .slice(0, 4)
      .map((item) => `${AREA_LABELS[locale][item.area]} (${item.sessions})`)
      .join(" · ")
    lines.push("")
    lines.push(zh ? `- **工作领域**：${areaSummary}` : `- **Work areas**: ${areaSummary}`)
  }

  if (report.sessionTypes.length > 0) {
    const typeSummary = report.sessionTypes
      .map((item) => `${SESSION_TYPE_LABELS[locale][item.type]} (${item.count})`)
      .join(" · ")
    lines.push(zh ? `- **会话形态**：${typeSummary}` : `- **Session types**: ${typeSummary}`)
  }

  if (report.topTools.length > 0) {
    const toolsText = report.topTools
      .slice(0, 6)
      .map((tool) => `${tool.name} (${tool.count})`)
      .join(" · ")
    lines.push(zh ? `- **高频工具**：${toolsText}` : `- **Top tools**: ${toolsText}`)
  }

  if (report.mcpServers.length > 0) {
    const mcpText = report.mcpServers
      .slice(0, 5)
      .map((item) => `${item.key} (${item.count})`)
      .join(" · ")
    lines.push(zh ? `- **MCP 服务**：${mcpText}` : `- **MCP servers**: ${mcpText}`)
  }

  if (report.skills.length > 0) {
    const skillText = report.skills
      .slice(0, 5)
      .map((item) => `${item.name} (${item.count})`)
      .join(" · ")
    lines.push(zh ? `- **常用 Skills**：${skillText}` : `- **Top skills**: ${skillText}`)
  }

  if (report.fileTypes.length > 0) {
    const filesText = report.fileTypes
      .slice(0, 6)
      .map((item) => `.${item.key} (${item.count})`)
      .join(" · ")
    lines.push(zh ? `- **涉及文件**：${filesText}` : `- **File types**: ${filesText}`)
  }

  const { friction, dshTelemetry } = report
  if (
    friction.structuredFailures > 0 ||
    friction.retries.unchanged > 0 ||
    friction.permissionBlocks > 0 ||
    friction.userCorrections > 0
  ) {
    lines.push("")
    lines.push(zh ? "**摩擦与失败诊断**" : "**Friction & Failure Diagnostics**")
    const causes = friction.failureCauses
      .slice(0, 3)
      .map((item) => `${CAUSE_LABELS[locale][item.cause]} (${item.count})`)
      .join(" · ")
    lines.push(
      zh
        ? `- 确认失败 ${friction.structuredFailures}（已过滤 ${friction.diagnosticNonZero} 次诊断性退出）· 盲目重试 ${friction.retries.unchanged} · 权限拦截 ${friction.permissionBlocks} · 用户纠偏 ${friction.userCorrections}（${Math.round(friction.correctionRate * 100)}%）`
        : `- Confirmed failures ${friction.structuredFailures} (${friction.diagnosticNonZero} diagnostic excluded) · unchanged retries ${friction.retries.unchanged} · permission blocks ${friction.permissionBlocks} · corrections ${friction.userCorrections} (${Math.round(friction.correctionRate * 100)}%)`,
    )
    if (causes !== "") {
      lines.push(zh ? `- 主要失败根因：${causes}` : `- Top failure causes: ${causes}`)
    }
  }

  if (Object.values(dshTelemetry).some((count) => count > 0)) {
    lines.push(
      zh
        ? `- **DSH 扩展事件**：恢复 ${dshTelemetry.recoveryOutcomeUnknown + dshTelemetry.recoveryNotStarted} · 取消 ${dshTelemetry.cancelledCalls} · 审批未授予 ${dshTelemetry.approvalCancelled + dshTelemetry.approvalUnavailable} · PTC 内嵌 ${dshTelemetry.innerCalls} · LLM 重试 ${dshTelemetry.llmRetries} · 后台任务 ${dshTelemetry.jobsRegistered}`
        : `- **DSH telemetry**: recovery ${dshTelemetry.recoveryOutcomeUnknown + dshTelemetry.recoveryNotStarted} · cancelled ${dshTelemetry.cancelledCalls} · approval non-grant ${dshTelemetry.approvalCancelled + dshTelemetry.approvalUnavailable} · inner PTC ${dshTelemetry.innerCalls} · LLM retries ${dshTelemetry.llmRetries} · jobs ${dshTelemetry.jobsRegistered}`,
    )
  }

  if (report.truncated) {
    lines.push("")
    lines.push(
      zh
        ? `> 预算内已扫描 ${report.scanned} 个会话，剩余 ${report.remaining} 个未扫描；可缩窄 \`--days\` 或指定 \`--project\`。`
        : `> Scanned ${report.scanned} sessions within budget (${report.remaining} remaining); narrow \`--days\` or \`--project\` for full coverage.`,
    )
  }

  lines.push("")
  lines.push(
    zh
      ? "提示：在左侧边栏打开「会话洞察」并切换到顶部「回顾」视图，可查看按日趋势图、24 小时热力分布并点击钻取到具体会话。"
      : "Tip: Open “Sessions Insight” in the sidebar and switch to the “Retrospective” view for interactive daily trends, 24-hour distribution, and session drill-down.",
  )
  return lines.join("\n")
}

/** Register `/sessions-insight` on the Host `commands` service. */
export function registerRetrospectiveCommand(commands: CommandsServiceFace, deps: RetrospectiveDeps): () => void {
  const disposer = commands.register({
    name: COMMAND_NAME,
    description: "Summarize cross-source session retrospective insights",
    input: { hint: COMMAND_HINT },
    async handler(invocation) {
      if (invocation.signal?.aborted) {
        return { kind: "error", text: "Command cancelled." }
      }
      const parsed = parseCommandArgs(invocation.rawInput ?? "")
      if (!parsed.ok) return { kind: "error", text: parsed.error }
      if (parsed.value.help) return { kind: "success", text: usageText(parsed.value.locale) }
      try {
        const report = await buildRetrospective(deps, {
          days: parsed.value.days,
          sources: parsed.value.sources,
          ...(parsed.value.workdir === undefined ? {} : { workdir: parsed.value.workdir }),
          tzOffsetMinutes: new Date().getTimezoneOffset(),
        })
        if (invocation.signal?.aborted) {
          return { kind: "error", text: "Command cancelled." }
        }
        return { kind: "success", text: formatRetrospectiveMarkdown(report, parsed.value.locale) }
      } catch (error) {
        return { kind: "error", text: error instanceof Error ? error.message : String(error) }
      }
    },
  })
  return typeof disposer === "function" ? (disposer as () => void) : (): void => {}
}
