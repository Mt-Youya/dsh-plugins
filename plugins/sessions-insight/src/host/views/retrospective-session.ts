/**
 * Single-session metric extraction for cross-session retrospectives.
 *
 * Projects one parsed IR `Session` into normalized counters, usage sums,
 * tool/MCP/skill/file tallies, and a summary row for aggregation.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/host/retrospective-session
 */

import type { DshEventTelemetry, Session, Source } from "@cyrusdoyle/dsh-session-contract"

import type { RetrospectiveSessionRow } from "../../protocol/retrospective.ts"
import { skillsOfTurns } from "../../shared/skill-evidence.ts"
import { cleanTitle, firstInputOf, type SearchCandidate } from "../sources/source.ts"
import {
  classifySessionType,
  classifyWorkArea,
  extractFileExtensions,
  extractMcpServer,
  localCalendar,
  projectLabelOf,
  toolFlags,
} from "./retrospective-classify.ts"
import { analyzeSessionFriction, type SessionFriction } from "./retrospective-friction.ts"

export interface AnalyzedSession {
  row: RetrospectiveSessionRow
  startedAt: number
  endedAt: number
  hour: number
  weekday: number
  compactions: number
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  hasUsage: boolean
  tools: Map<string, { count: number; errors: number }>
  mcpServers: Map<string, number>
  skills: Map<string, number>
  fileTypes: Map<string, number>
  friction: SessionFriction
  dshEvents?: DshEventTelemetry
}

function inc(map: Map<string, number>, key: string, delta = 1): void {
  map.set(key, (map.get(key) ?? 0) + delta)
}

function validTime(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

/** Extract retrospective signals and counters from one parsed session. */
export function analyzeSession(
  session: Session,
  source: Source,
  candidate: SearchCandidate,
  tzOffsetMinutes: number,
): AnalyzedSession {
  const tools = new Map<string, { count: number; errors: number }>()
  const mcpServers = new Map<string, number>()
  const fileTypes = new Map<string, number>()
  const seenToolIds = new Set<string>()

  let toolCalls = 0
  let toolErrors = 0
  let compactions = 0
  let completedTurnMs = 0
  let inputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let hasUsage = false
  let hasSubagents = false
  let hasWebOrMcp = false
  let firstAt = validTime(session.createdAt) ? session.createdAt : Number.POSITIVE_INFINITY
  let lastAt = validTime(session.updatedAt) ? session.updatedAt : 0

  const observe = (at: number | undefined): void => {
    if (!validTime(at)) return
    if (at < firstAt) firstAt = at
    if (at > lastAt) lastAt = at
  }

  for (const turn of session.turns) {
    observe(turn.startedAt)
    observe(turn.endedAt)
    if (validTime(turn.startedAt) && validTime(turn.endedAt) && turn.endedAt >= turn.startedAt) {
      completedTurnMs += turn.endedAt - turn.startedAt
    }
    compactions += turn.compactions.length
    if (turn.subagents.length > 0) hasSubagents = true

    if (turn.usage !== undefined) {
      const { input, cacheRead, cacheWrite, output } = turn.usage
      if ([input, cacheRead, cacheWrite, output].every((v) => Number.isFinite(v) && v >= 0)) {
        hasUsage = true
        inputTokens += input
        cacheReadTokens += cacheRead
        cacheWriteTokens += cacheWrite
        outputTokens += output
      }
    }

    turn.toolCalls.forEach((call, ordinal) => {
      observe(call.startedAt)
      observe(call.endedAt)
      const dedupeKey = call.id === "" ? `anon:${turn.index}:${ordinal}` : call.id
      if (seenToolIds.has(dedupeKey)) return
      seenToolIds.add(dedupeKey)

      toolCalls += 1
      const isError = call.status === "error"
      if (isError) toolErrors += 1
      const name = call.name.trim() || "unknown"
      const current = tools.get(name) ?? { count: 0, errors: 0 }
      current.count += 1
      if (isError) current.errors += 1
      tools.set(name, current)

      const mcp = extractMcpServer(name)
      if (mcp !== undefined) inc(mcpServers, mcp)
      const flags = toolFlags(name)
      if (flags.subagent) hasSubagents = true
      if (flags.webOrMcp) hasWebOrMcp = true

      for (const ext of extractFileExtensions(call.input)) inc(fileTypes, ext)
    })
  }

  const skills = new Map<string, number>()
  for (const skill of skillsOfTurns(session.turns, session.workdir)) {
    inc(skills, skill.name, skill.count)
  }

  const startedAt = Number.isFinite(firstAt) ? firstAt : candidate.updatedAt
  const endedAt = Math.max(startedAt, lastAt > 0 ? lastAt : candidate.updatedAt)
  const spanMs = Math.max(0, endedAt - startedAt)
  const activeMs = completedTurnMs > 0 ? completedTurnMs : spanMs
  const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens

  const title =
    candidate.manualTitle ??
    cleanTitle(candidate.title ?? session.title, session.id) ??
    candidate.firstInput ??
    firstInputOf(session) ??
    session.id

  const workArea = classifyWorkArea(title, session)
  const sessionType = classifySessionType({
    turns: session.turns.length,
    toolCalls,
    activeMs,
    hasSubagents,
    hasWebOrMcp,
  })
  const calendar = localCalendar(startedAt, tzOffsetMinutes)
  const workdir = session.workdir || candidate.workdir

  return {
    row: {
      source,
      id: session.id,
      workdir,
      projectLabel: projectLabelOf(workdir),
      title: title.slice(0, 140),
      date: calendar.date,
      startedAt,
      updatedAt: endedAt,
      turns: session.turns.length,
      toolCalls,
      toolErrors,
      activeMs,
      totalTokens,
      workArea,
      sessionType,
    },
    startedAt,
    endedAt,
    hour: calendar.hour,
    weekday: calendar.weekday,
    compactions,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    hasUsage,
    tools,
    mcpServers,
    skills,
    fileTypes,
    friction: analyzeSessionFriction(session, activeMs),
    ...(session.dshEvents === undefined ? {} : { dshEvents: session.dshEvents }),
  }
}
