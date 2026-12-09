/**
 * Cross-source retrospective aggregation.
 *
 * Scans candidates across all configured sources, applies time/workdir/source
 * filters, parses sessions through each source's existing LRU inside a bounded
 * wall-clock budget, and projects a complete retrospective report.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/host/retrospective
 */

import type { Source } from "@cyrusdoyle/dsh-session-contract"

import type { SourceProblem } from "../../protocol.ts"
import {
  type CountBucket,
  type DailyPoint,
  emptyDshTelemetry,
  type PeriodComparison,
  type PeriodSummary,
  type ProjectBreakdown,
  RETROSPECTIVE_DEADLINE_MS,
  RETROSPECTIVE_MAX_SESSIONS,
  type RetrospectiveQuery,
  type RetrospectiveValue,
  type SessionType,
  type SessionTypeBreakdown,
  type SkillRankEntry,
  type ToolRankEntry,
  type WorkArea,
  type WorkAreaBreakdown,
} from "../../protocol/retrospective.ts"
import type { MetadataStore } from "../management/store.ts"
import type { SearchCandidate, SessionSource } from "../sources/source.ts"
import { computeConcurrency, matchesWorkdir } from "./retrospective-classify.ts"
import { aggregateFriction } from "./retrospective-friction.ts"
import { type AnalyzedSession, analyzeSession } from "./retrospective-session.ts"

const DAY_MS = 86_400_000
const TOP_TOOLS_LIMIT = 12
const TOP_MCP_LIMIT = 10
const TOP_SKILLS_LIMIT = 12
const TOP_FILES_LIMIT = 12
const MAX_SESSION_ROWS = 200

export interface RetrospectiveDeps {
  sources: readonly SessionSource[]
  metadata?: MetadataStore
  /** Override wall-clock scan budget (tests). */
  deadlineMs?: number
  /** Override max sessions scanned (tests). */
  maxSessions?: number
  /** Override current timestamp (tests). */
  now?: () => number
}

interface QueuedCandidate {
  source: SessionSource
  candidate: SearchCandidate
}

interface ProjectAcc {
  workdir: string
  label: string
  sessions: number
  turns: number
  activeMs: number
  toolCalls: number
  toolErrors: number
  totalTokens: number
  tools: Map<string, number>
  sources: Set<Source>
}

function problemOf(source: SessionSource, error: unknown): SourceProblem {
  const message = error instanceof Error ? error.message : String(error)
  return { source: source.id, error: "adapter-error", detail: message.slice(0, 200) }
}

function inc(map: Map<string, number>, key: string, delta = 1): void {
  map.set(key, (map.get(key) ?? 0) + delta)
}

function topBuckets(map: Map<string, number>, limit: number): CountBucket[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({ key, count }))
}

function summarizePeriod(since: number, until: number, items: readonly AnalyzedSession[]): PeriodSummary {
  let turns = 0
  let toolCalls = 0
  let activeMs = 0
  let totalTokens = 0
  for (const item of items) {
    turns += item.row.turns
    toolCalls += item.row.toolCalls
    activeMs += item.row.activeMs
    totalTokens += item.row.totalTokens
  }
  return { since, until, sessions: items.length, turns, toolCalls, activeMs, totalTokens }
}

function buildComparison(
  items: readonly AnalyzedSession[],
  since: number | null,
  until: number,
): PeriodComparison | null {
  let start = since
  if (start === null) {
    if (items.length < 2) return null
    let min = Number.POSITIVE_INFINITY
    for (const item of items) {
      if (item.startedAt < min) min = item.startedAt
    }
    if (!Number.isFinite(min) || until - min < DAY_MS) return null
    start = min
  }
  if (until <= start) return null
  const mid = Math.floor((start + until) / 2)
  const priorItems: AnalyzedSession[] = []
  const currentItems: AnalyzedSession[] = []
  for (const item of items) {
    if (item.row.updatedAt < mid) priorItems.push(item)
    else currentItems.push(item)
  }
  return {
    prior: summarizePeriod(start, mid, priorItems),
    current: summarizePeriod(mid, until, currentItems),
  }
}

/**
 * Build a cross-session retrospective report across the requested sources.
 */
export async function buildRetrospective(
  deps: RetrospectiveDeps,
  query: RetrospectiveQuery,
): Promise<RetrospectiveValue> {
  const now = deps.now?.() ?? Date.now()
  const started = Date.now()
  const deadline = started + (deps.deadlineMs ?? RETROSPECTIVE_DEADLINE_MS)
  const maxSessions = deps.maxSessions ?? RETROSPECTIVE_MAX_SESSIONS
  const since = query.days > 0 ? now - query.days * DAY_MS : null

  const inScope = deps.sources.filter((source) => query.sources.includes(source.id))
  const failures: SourceProblem[] = []
  const failed = new Set<string>()

  const listings = await Promise.all(
    inScope.map(async (source) => {
      try {
        return { source, candidates: await source.candidates() }
      } catch (error) {
        if (!failed.has(source.id)) {
          failed.add(source.id)
          failures.push(problemOf(source, error))
        }
        return { source, candidates: [] as SearchCandidate[] }
      }
    }),
  )

  const metadata = await deps.metadata?.read()
  const aliases = new Map(metadata?.entries.map((entry) => [`${entry.source}:${entry.id}`, entry.title]))

  const queue: QueuedCandidate[] = []
  for (const listing of listings) {
    for (const candidate of listing.candidates) {
      if (since !== null && candidate.updatedAt < since) continue
      if (query.workdir !== undefined && !matchesWorkdir(candidate.workdir, query.workdir)) continue
      const manualTitle = aliases.get(`${listing.source.id}:${candidate.id}`)
      queue.push({
        source: listing.source,
        candidate: manualTitle === undefined ? candidate : { ...candidate, manualTitle },
      })
    }
  }
  queue.sort((a, b) => b.candidate.updatedAt - a.candidate.updatedAt)

  const analyzed: AnalyzedSession[] = []
  let cursor = 0
  let truncated = false

  while (cursor < queue.length) {
    if (cursor >= maxSessions || Date.now() >= deadline) {
      truncated = true
      break
    }
    const item = queue[cursor]!
    cursor += 1
    let parsed
    try {
      parsed = await item.source.detail(item.candidate.id)
    } catch (error) {
      if (!failed.has(item.source.id)) {
        failed.add(item.source.id)
        failures.push(problemOf(item.source, error))
      }
      continue
    }
    if (!parsed.ok) continue
    analyzed.push(analyzeSession(parsed.session, item.source.id, item.candidate, query.tzOffsetMinutes))
  }

  const remaining = Math.max(0, queue.length - cursor)
  if (remaining > 0) truncated = true

  const hours = Array.from({ length: 24 }, () => 0)
  const weekdays = Array.from({ length: 7 }, () => 0)
  const dailyMap = new Map<string, DailyPoint>()
  const projectMap = new Map<string, ProjectAcc>()
  const workAreaMap = new Map<WorkArea, WorkAreaBreakdown>()
  const sessionTypeMap = new Map<SessionType, number>()
  const toolMap = new Map<string, { count: number; errors: number }>()
  const mcpMap = new Map<string, number>()
  const skillMap = new Map<string, { count: number; sessions: number }>()
  const fileMap = new Map<string, number>()
  const intervals: [number, number][] = []
  const dshTelemetry = emptyDshTelemetry()

  let totalTurns = 0
  let totalToolCalls = 0
  let totalToolErrors = 0
  let totalCompactions = 0
  let totalActiveMs = 0
  let inputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let coveredSessions = 0

  for (const item of analyzed) {
    const { row } = item
    totalTurns += row.turns
    totalToolCalls += row.toolCalls
    totalToolErrors += row.toolErrors
    totalCompactions += item.compactions
    totalActiveMs += row.activeMs
    if (item.hasUsage) {
      coveredSessions += 1
      inputTokens += item.inputTokens
      cacheReadTokens += item.cacheReadTokens
      cacheWriteTokens += item.cacheWriteTokens
      outputTokens += item.outputTokens
    }

    hours[item.hour] = (hours[item.hour] ?? 0) + 1
    weekdays[item.weekday] = (weekdays[item.weekday] ?? 0) + 1
    intervals.push([item.startedAt, item.endedAt])

    const day = dailyMap.get(row.date) ?? { date: row.date, sessions: 0, turns: 0, toolCalls: 0, tokens: 0 }
    day.sessions += 1
    day.turns += row.turns
    day.toolCalls += row.toolCalls
    day.tokens += row.totalTokens
    dailyMap.set(row.date, day)

    const projKey = row.workdir || "(unknown)"
    const proj = projectMap.get(projKey) ?? {
      workdir: row.workdir,
      label: row.projectLabel,
      sessions: 0,
      turns: 0,
      activeMs: 0,
      toolCalls: 0,
      toolErrors: 0,
      totalTokens: 0,
      tools: new Map<string, number>(),
      sources: new Set<Source>(),
    }
    proj.sessions += 1
    proj.turns += row.turns
    proj.activeMs += row.activeMs
    proj.toolCalls += row.toolCalls
    proj.toolErrors += row.toolErrors
    proj.totalTokens += row.totalTokens
    proj.sources.add(row.source)
    for (const [toolName, stat] of item.tools) inc(proj.tools, toolName, stat.count)
    projectMap.set(projKey, proj)

    const area = workAreaMap.get(row.workArea) ?? {
      area: row.workArea,
      sessions: 0,
      turns: 0,
      activeMs: 0,
      toolCalls: 0,
    }
    area.sessions += 1
    area.turns += row.turns
    area.activeMs += row.activeMs
    area.toolCalls += row.toolCalls
    workAreaMap.set(row.workArea, area)

    sessionTypeMap.set(row.sessionType, (sessionTypeMap.get(row.sessionType) ?? 0) + 1)

    for (const [toolName, stat] of item.tools) {
      const acc = toolMap.get(toolName) ?? { count: 0, errors: 0 }
      acc.count += stat.count
      acc.errors += stat.errors
      toolMap.set(toolName, acc)
    }
    for (const [server, count] of item.mcpServers) inc(mcpMap, server, count)
    for (const [skill, count] of item.skills) {
      const acc = skillMap.get(skill) ?? { count: 0, sessions: 0 }
      acc.count += count
      acc.sessions += 1
      skillMap.set(skill, acc)
    }
    for (const [ext, count] of item.fileTypes) inc(fileMap, ext, count)
    if (item.dshEvents !== undefined) {
      for (const key of Object.keys(dshTelemetry) as (keyof typeof dshTelemetry)[]) {
        dshTelemetry[key] += item.dshEvents[key]
      }
    }
  }

  const daily = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date))
  const projects: ProjectBreakdown[] = [...projectMap.values()]
    .map((proj) => ({
      workdir: proj.workdir,
      label: proj.label,
      sessions: proj.sessions,
      turns: proj.turns,
      activeMs: proj.activeMs,
      toolCalls: proj.toolCalls,
      toolErrors: proj.toolErrors,
      totalTokens: proj.totalTokens,
      topTools: [...proj.tools.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 5)
        .map(([name]) => name),
      sources: [...proj.sources],
    }))
    .sort((a, b) => b.sessions - a.sessions || b.toolCalls - a.toolCalls || a.workdir.localeCompare(b.workdir))

  const workAreas: WorkAreaBreakdown[] = [...workAreaMap.values()].sort(
    (a, b) => b.sessions - a.sessions || b.toolCalls - a.toolCalls,
  )
  const sessionTypes: SessionTypeBreakdown[] = [...sessionTypeMap.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count)

  const topTools: ToolRankEntry[] = [...toolMap.entries()]
    .map(([name, stat]) => ({ name, count: stat.count, errors: stat.errors }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, TOP_TOOLS_LIMIT)

  const skills: SkillRankEntry[] = [...skillMap.entries()]
    .map(([name, stat]) => ({ name, count: stat.count, sessions: stat.sessions }))
    .sort((a, b) => b.count - a.count || b.sessions - a.sessions || a.name.localeCompare(b.name))
    .slice(0, TOP_SKILLS_LIMIT)

  const sessions = analyzed
    .map((item) => item.row)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSION_ROWS)

  return {
    generatedAt: now,
    days: query.days,
    since,
    until: now,
    ...(query.workdir === undefined ? {} : { workdir: query.workdir }),
    sources: query.sources,
    scanned: cursor,
    remaining,
    elapsedMs: Date.now() - started,
    truncated,
    failures,
    totals: {
      sessions: analyzed.length,
      turns: totalTurns,
      toolCalls: totalToolCalls,
      toolErrors: totalToolErrors,
      compactions: totalCompactions,
      activeMs: totalActiveMs,
      tokens: {
        input: inputTokens,
        cacheRead: cacheReadTokens,
        cacheWrite: cacheWriteTokens,
        output: outputTokens,
        total: inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
        coveredSessions,
      },
    },
    comparison: buildComparison(analyzed, since, now),
    daily,
    hours,
    weekdays,
    concurrency: computeConcurrency(intervals),
    projects,
    workAreas,
    sessionTypes,
    topTools,
    mcpServers: topBuckets(mcpMap, TOP_MCP_LIMIT),
    skills,
    fileTypes: topBuckets(fileMap, TOP_FILES_LIMIT),
    sessions,
    friction: aggregateFriction(
      analyzed.map((item) => item.friction),
      projects,
      dshTelemetry,
    ),
    dshTelemetry,
  }
}
