/**
 * Heuristic classifiers and pure metric helpers for cross-session retrospectives.
 *
 * Kept pure (no filesystem or host state) so both the retrospective builder and
 * unit tests can exercise every rule deterministically.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/host/retrospective-classify
 */

import type { Session } from "@cyrusdoyle/dsh-session-contract"

import type { ConcurrencyMetrics, SessionType, WorkArea } from "../../protocol/retrospective.ts"

const WORK_AREA_RULES: readonly (readonly [WorkArea, readonly string[]])[] = [
  [
    "research_writing",
    ["paper", "manuscript", "reviewer", "latex", "abstract", "introduction", "论文", "稿件", "投稿", "审稿", "章节"],
  ],
  [
    "experiments_data",
    ["experiment", "dataset", "analysis", "metric", "csv", "benchmark", "实验", "数据", "分析", "指标", "结果"],
  ],
  ["skills_configuration", ["skill", "plugin", "mcp", "agents.md", "dsh", "config", "技能", "插件", "配置", "同步"]],
  [
    "documents_presentations",
    ["docx", "document", "ppt", "slide", "pdf", "report", "文档", "报告", "幻灯片", "演示", "验收", "合同", "材料"],
  ],
  [
    "software_engineering",
    ["code", "bug", "test", "implement", "refactor", "build", "api", "代码", "实现", "修复", "测试", "重构", "开发"],
  ],
  ["web_sites", ["website", "html", "css", "jekyll", "frontend", "page", "网页", "网站", "前端", "页面", "主页"]],
]

const COMMON_FILE_EXTENSIONS = new Set([
  "bib",
  "c",
  "cc",
  "cpp",
  "css",
  "csv",
  "docx",
  "go",
  "gradle",
  "h",
  "hpp",
  "html",
  "java",
  "jpeg",
  "jpg",
  "js",
  "json",
  "jsonl",
  "jsx",
  "kt",
  "log",
  "md",
  "pdf",
  "png",
  "pptx",
  "properties",
  "ps1",
  "py",
  "rs",
  "sh",
  "sql",
  "svg",
  "swift",
  "tex",
  "toml",
  "ts",
  "tsx",
  "txt",
  "xlsx",
  "xml",
  "yaml",
  "yml",
  "zip",
  "zsh",
])

const FILE_EXTENSION_RE = /(?:^|[\\/\s"'])[^\s"']+\.([a-z0-9]{1,10})(?=$|[\s"',:;)}\]])/gi

const MULTI_AGENT_TOOLS = new Set([
  "spawn_agent",
  "create_agent",
  "subagent",
  "subagent_fork",
  "workflow",
  "spawn_teammate",
  "invoke_subagent",
  "agent",
  "task",
])

const WEB_TOOL_RE = /web.*(run|search|query|fetch)|search_web/i

/** Project local date, 0-23 hour and Mon=0..Sun=6 weekday using an explicit offset. */
export function localCalendar(
  epochMs: number,
  tzOffsetMinutes: number,
): { date: string; hour: number; weekday: number } {
  const shifted = new Date(epochMs - tzOffsetMinutes * 60_000)
  const year = shifted.getUTCFullYear()
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0")
  const day = String(shifted.getUTCDate()).padStart(2, "0")
  const hour = shifted.getUTCHours()
  const weekday = (shifted.getUTCDay() + 6) % 7
  return { date: `${year}-${month}-${day}`, hour, weekday }
}

/** Normalize a workdir string for consistent prefix/exact matching. */
export function normalizeWorkdir(value: string): string {
  const unified = value.replaceAll("\\", "/").replace(/\/+$/, "")
  return unified === "" ? "/" : unified
}

/** Whether `workdir` falls under `filter` (exact or child path). */
export function matchesWorkdir(workdir: string, filter: string): boolean {
  if (workdir === "") return false
  const actual = normalizeWorkdir(workdir)
  const target = normalizeWorkdir(filter)
  if (target === "/") return actual.startsWith("/")
  return actual === target || actual.startsWith(`${target}/`)
}

/** Short display label for a workdir path. */
export function projectLabelOf(workdir: string): string {
  if (workdir.trim() === "") return "(unknown)"
  const trimmed = workdir.replace(/[\\/]+$/, "")
  const parts = trimmed.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? (trimmed || "(unknown)")
}

/** Extract an MCP server name when a tool belongs to an MCP integration. */
export function extractMcpServer(toolName: string): string | undefined {
  const lower = toolName.toLowerCase()
  if (lower.startsWith("mcp__")) {
    const server = toolName.split("__")[1]?.trim()
    return server && server.length > 0 ? server : undefined
  }
  if (lower.startsWith("mcp_") || lower.startsWith("mcp:")) {
    const rest = toolName.slice(4)
    const server = rest.split(/[_:/]/)[0]?.trim()
    return server && server.length > 0 ? server : undefined
  }
  return undefined
}

/** Extract common file extensions referenced in a tool call's input payload. */
export function extractFileExtensions(input: unknown): string[] {
  if (input === undefined || input === null) return []
  let text: string
  if (typeof input === "string") text = input.slice(0, 4000)
  else {
    try {
      text = JSON.stringify(input).slice(0, 4000)
    } catch {
      return []
    }
  }
  const found: string[] = []
  FILE_EXTENSION_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FILE_EXTENSION_RE.exec(text)) !== null) {
    const ext = match[1]?.toLowerCase()
    if (ext !== undefined && COMMON_FILE_EXTENSIONS.has(ext)) found.push(ext)
  }
  return found
}

/** Classify a session's primary work area from its title and early human prompts. */
export function classifyWorkArea(title: string | undefined, session: Session): WorkArea {
  const chunks: string[] = []
  if (title !== undefined && title !== "") chunks.push(title)
  for (const turn of session.turns.slice(0, 6)) {
    for (const input of turn.userInput) {
      if (input.trim() !== "") chunks.push(input.slice(0, 800))
    }
  }
  const haystack = chunks.join(" ").toLowerCase()
  if (haystack.trim() === "") return "general"
  let bestArea: WorkArea = "general"
  let bestScore = 0
  for (const [area, terms] of WORK_AREA_RULES) {
    let score = 0
    for (const term of terms) {
      if (haystack.includes(term)) score += haystack.split(term).length - 1
    }
    if (score > bestScore) {
      bestScore = score
      bestArea = area
    }
  }
  return bestArea
}

/** Classify a session's interaction shape from structural signals. */
export function classifySessionType(input: {
  turns: number
  toolCalls: number
  activeMs: number
  hasSubagents: boolean
  hasWebOrMcp: boolean
}): SessionType {
  if (input.turns <= 1 && input.toolCalls <= 2 && input.activeMs < 120_000) return "quick_check"
  if (input.hasSubagents) return "multi_agent"
  if (input.hasWebOrMcp && input.toolCalls < 10) return "research"
  if (input.toolCalls >= 10) return "tool_driven"
  if (input.hasWebOrMcp) return "research"
  return "conversation"
}

/** Whether a tool name indicates subagent orchestration or web/research activity. */
export function toolFlags(toolName: string): { subagent: boolean; webOrMcp: boolean } {
  const normalized = toolName.split(/[.:/]/).at(-1)?.toLowerCase() ?? toolName.toLowerCase()
  return {
    subagent: MULTI_AGENT_TOOLS.has(normalized),
    webOrMcp: WEB_TOOL_RE.test(toolName) || extractMcpServer(toolName) !== undefined,
  }
}

/** Compute overlapping session counts and peak concurrency from `[start, end]` spans. */
export function computeConcurrency(intervals: readonly (readonly [number, number])[]): ConcurrencyMetrics {
  const valid = intervals.filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
  if (valid.length === 0) return { overlappingSessions: 0, overlapPairs: 0, maxConcurrent: 0 }

  const overlapping = new Set<number>()
  let overlapPairs = 0
  for (let i = 0; i < valid.length; i += 1) {
    const [aStart, aEnd] = valid[i]!
    for (let j = i + 1; j < valid.length; j += 1) {
      const [bStart, bEnd] = valid[j]!
      if (Math.max(aStart, bStart) < Math.min(aEnd, bEnd)) {
        overlapping.add(i)
        overlapping.add(j)
        overlapPairs += 1
      }
    }
  }

  const events: [number, number][] = []
  for (const [start, end] of valid) {
    events.push([start, 1], [end, -1])
  }
  // End events (-1) settle before start events (+1) at the same timestamp.
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let active = 0
  let maxConcurrent = 0
  for (const [, delta] of events) {
    active += delta
    if (active > maxConcurrent) maxConcurrent = active
  }
  return { overlappingSessions: overlapping.size, overlapPairs, maxConcurrent }
}
