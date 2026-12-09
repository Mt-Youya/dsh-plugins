/**
 * Wire contract for the cross-session retrospective view.
 *
 * The Host aggregates across all configured sources using the unified IR and
 * returns a bounded, pre-computed report; the browser decodes it through the
 * guard below and renders interactive charts and drill-downs.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/protocol/retrospective
 */

import { browserUrl } from "@cyrusdoyle/dsh-plugin-kit"
import { CONTEXT_SOURCES, isContextSource, type Source, type SourceProblem } from "@cyrusdoyle/dsh-session-contract"

import { API_ROOT } from "./paths.ts"
import {
  type DshTelemetrySummary,
  type FrictionSummary,
  isDshTelemetrySummary,
  isFrictionSummary,
} from "./retrospective-friction.ts"

export * from "./retrospective-friction.ts"

/** GET retrospective report across sources. */
export const RETROSPECTIVE_PATH = `${API_ROOT}/retrospective`
/** Browser-relative URL for the retrospective route. */
export const RETROSPECTIVE_URL: string = browserUrl(RETROSPECTIVE_PATH)

/** Default wall-clock budget for scanning session bodies in one retrospective request. */
export const RETROSPECTIVE_DEADLINE_MS = 10_000

/** Maximum sessions parsed in a single retrospective request. */
export const RETROSPECTIVE_MAX_SESSIONS = 1000

/** Heuristic work area categories. */
export const WORK_AREAS = [
  "software_engineering",
  "research_writing",
  "experiments_data",
  "documents_presentations",
  "skills_configuration",
  "web_sites",
  "general",
] as const

export type WorkArea = (typeof WORK_AREAS)[number]

/** Heuristic session shape categories. */
export const SESSION_TYPES = ["quick_check", "multi_agent", "tool_driven", "research", "conversation"] as const

export type SessionType = (typeof SESSION_TYPES)[number]

/** Decoded query parameters for `GET /retrospective`. */
export interface RetrospectiveQuery {
  /** Number of trailing days; `0` means all recorded history. */
  days: number
  /** Sources in scope; defaults to all announced sources. */
  sources: Source[]
  /** Optional workdir prefix/exact filter. */
  workdir?: string
  /** Client timezone offset in minutes west-positive (`new Date().getTimezoneOffset()`). */
  tzOffsetMinutes: number
}

export interface RetrospectiveTokens {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  total: number
  coveredSessions: number
}

export interface RetrospectiveTotals {
  sessions: number
  turns: number
  toolCalls: number
  toolErrors: number
  compactions: number
  activeMs: number
  tokens: RetrospectiveTokens
}

export interface PeriodSummary {
  since: number
  until: number
  sessions: number
  turns: number
  toolCalls: number
  activeMs: number
  totalTokens: number
}

export interface PeriodComparison {
  prior: PeriodSummary
  current: PeriodSummary
}

export interface DailyPoint {
  date: string
  sessions: number
  turns: number
  toolCalls: number
  tokens: number
}

export interface CountBucket {
  key: string
  count: number
}

export interface ToolRankEntry {
  name: string
  count: number
  errors: number
}

export interface SkillRankEntry {
  name: string
  count: number
  sessions: number
}

export interface ProjectBreakdown {
  workdir: string
  label: string
  sessions: number
  turns: number
  activeMs: number
  toolCalls: number
  toolErrors: number
  totalTokens: number
  topTools: string[]
  sources: Source[]
}

export interface WorkAreaBreakdown {
  area: WorkArea
  sessions: number
  turns: number
  activeMs: number
  toolCalls: number
}

export interface SessionTypeBreakdown {
  type: SessionType
  count: number
}

export interface ConcurrencyMetrics {
  overlappingSessions: number
  overlapPairs: number
  maxConcurrent: number
}

export interface RetrospectiveSessionRow {
  source: Source
  id: string
  workdir: string
  projectLabel: string
  title: string
  date: string
  startedAt: number
  updatedAt: number
  turns: number
  toolCalls: number
  toolErrors: number
  activeMs: number
  totalTokens: number
  workArea: WorkArea
  sessionType: SessionType
}

/** Complete payload returned by `GET /retrospective`. */
export interface RetrospectiveValue {
  generatedAt: number
  days: number
  since: number | null
  until: number
  workdir?: string
  sources: Source[]
  scanned: number
  remaining: number
  elapsedMs: number
  truncated: boolean
  failures: SourceProblem[]
  totals: RetrospectiveTotals
  comparison: PeriodComparison | null
  daily: DailyPoint[]
  hours: number[]
  weekdays: number[]
  concurrency: ConcurrencyMetrics
  projects: ProjectBreakdown[]
  workAreas: WorkAreaBreakdown[]
  sessionTypes: SessionTypeBreakdown[]
  topTools: ToolRankEntry[]
  mcpServers: CountBucket[]
  skills: SkillRankEntry[]
  fileTypes: CountBucket[]
  sessions: RetrospectiveSessionRow[]
  friction: FrictionSummary
  dshTelemetry: DshTelemetrySummary
}

const WORK_AREA_SET = new Set<string>(WORK_AREAS)
const SESSION_TYPE_SET = new Set<string>(SESSION_TYPES)

/**
 * Parse query parameters for `GET /retrospective`.
 * Returns `undefined` when any supplied value is malformed.
 */
export function parseRetrospectiveQuery(
  params: URLSearchParams,
  defaultTzOffsetMinutes = new Date().getTimezoneOffset(),
): RetrospectiveQuery | undefined {
  const rawDays = params.get("days")
  let days = 30
  if (rawDays !== null && rawDays !== "") {
    if (!/^\d+$/.test(rawDays)) return undefined
    days = Number(rawDays)
    if (!Number.isSafeInteger(days) || days < 0 || days > 3650) return undefined
  }

  const rawSources = params.getAll("source").flatMap((item) =>
    item
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
  )
  let sources: Source[]
  if (rawSources.length === 0) {
    sources = [...CONTEXT_SOURCES]
  } else {
    const picked: Source[] = []
    for (const item of rawSources) {
      if (!isContextSource(item)) return undefined
      if (!picked.includes(item)) picked.push(item)
    }
    sources = picked
  }

  const rawWorkdir = params.get("workdir")
  const workdir = rawWorkdir !== null && rawWorkdir.trim() !== "" ? rawWorkdir.trim() : undefined

  const rawTz = params.get("tzOffset")
  let tzOffsetMinutes = defaultTzOffsetMinutes
  if (rawTz !== null && rawTz !== "") {
    if (!/^-?\d+$/.test(rawTz)) return undefined
    const parsed = Number(rawTz)
    if (!Number.isSafeInteger(parsed) || parsed < -840 || parsed > 840) return undefined
    tzOffsetMinutes = parsed
  }

  return {
    days,
    sources,
    ...(workdir === undefined ? {} : { workdir }),
    tzOffsetMinutes,
  }
}

function isObj(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isNonNegNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function isNonNegInt(value: unknown): value is number {
  return isNonNegNum(value) && Number.isInteger(value)
}

function isTokens(value: unknown): value is RetrospectiveTokens {
  return (
    isObj(value) &&
    isNonNegNum(value.input) &&
    isNonNegNum(value.cacheRead) &&
    isNonNegNum(value.cacheWrite) &&
    isNonNegNum(value.output) &&
    isNonNegNum(value.total) &&
    isNonNegInt(value.coveredSessions)
  )
}

function isTotals(value: unknown): value is RetrospectiveTotals {
  return (
    isObj(value) &&
    isNonNegInt(value.sessions) &&
    isNonNegInt(value.turns) &&
    isNonNegInt(value.toolCalls) &&
    isNonNegInt(value.toolErrors) &&
    isNonNegInt(value.compactions) &&
    isNonNegNum(value.activeMs) &&
    isTokens(value.tokens)
  )
}

function isPeriodSummary(value: unknown): value is PeriodSummary {
  return (
    isObj(value) &&
    typeof value.since === "number" &&
    Number.isFinite(value.since) &&
    typeof value.until === "number" &&
    Number.isFinite(value.until) &&
    isNonNegInt(value.sessions) &&
    isNonNegInt(value.turns) &&
    isNonNegInt(value.toolCalls) &&
    isNonNegNum(value.activeMs) &&
    isNonNegNum(value.totalTokens)
  )
}

function isComparison(value: unknown): value is PeriodComparison {
  return isObj(value) && isPeriodSummary(value.prior) && isPeriodSummary(value.current)
}

function isDailyPoint(value: unknown): value is DailyPoint {
  return (
    isObj(value) &&
    typeof value.date === "string" &&
    isNonNegInt(value.sessions) &&
    isNonNegInt(value.turns) &&
    isNonNegInt(value.toolCalls) &&
    isNonNegNum(value.tokens)
  )
}

function isCountBucket(value: unknown): value is CountBucket {
  return isObj(value) && typeof value.key === "string" && isNonNegInt(value.count)
}

function isToolRank(value: unknown): value is ToolRankEntry {
  return isObj(value) && typeof value.name === "string" && isNonNegInt(value.count) && isNonNegInt(value.errors)
}

function isSkillRank(value: unknown): value is SkillRankEntry {
  return isObj(value) && typeof value.name === "string" && isNonNegInt(value.count) && isNonNegInt(value.sessions)
}

function isProject(value: unknown): value is ProjectBreakdown {
  return (
    isObj(value) &&
    typeof value.workdir === "string" &&
    typeof value.label === "string" &&
    isNonNegInt(value.sessions) &&
    isNonNegInt(value.turns) &&
    isNonNegNum(value.activeMs) &&
    isNonNegInt(value.toolCalls) &&
    isNonNegInt(value.toolErrors) &&
    isNonNegNum(value.totalTokens) &&
    Array.isArray(value.topTools) &&
    value.topTools.every((item) => typeof item === "string") &&
    Array.isArray(value.sources) &&
    value.sources.every(isContextSource)
  )
}

function isWorkAreaBreakdown(value: unknown): value is WorkAreaBreakdown {
  return (
    isObj(value) &&
    typeof value.area === "string" &&
    WORK_AREA_SET.has(value.area) &&
    isNonNegInt(value.sessions) &&
    isNonNegInt(value.turns) &&
    isNonNegNum(value.activeMs) &&
    isNonNegInt(value.toolCalls)
  )
}

function isSessionTypeBreakdown(value: unknown): value is SessionTypeBreakdown {
  return isObj(value) && typeof value.type === "string" && SESSION_TYPE_SET.has(value.type) && isNonNegInt(value.count)
}

function isConcurrency(value: unknown): value is ConcurrencyMetrics {
  return (
    isObj(value) &&
    isNonNegInt(value.overlappingSessions) &&
    isNonNegInt(value.overlapPairs) &&
    isNonNegInt(value.maxConcurrent)
  )
}

function isSessionRow(value: unknown): value is RetrospectiveSessionRow {
  return (
    isObj(value) &&
    isContextSource(value.source) &&
    typeof value.id === "string" &&
    typeof value.workdir === "string" &&
    typeof value.projectLabel === "string" &&
    typeof value.title === "string" &&
    typeof value.date === "string" &&
    isNonNegNum(value.startedAt) &&
    isNonNegNum(value.updatedAt) &&
    isNonNegInt(value.turns) &&
    isNonNegInt(value.toolCalls) &&
    isNonNegInt(value.toolErrors) &&
    isNonNegNum(value.activeMs) &&
    isNonNegNum(value.totalTokens) &&
    typeof value.workArea === "string" &&
    WORK_AREA_SET.has(value.workArea) &&
    typeof value.sessionType === "string" &&
    SESSION_TYPE_SET.has(value.sessionType)
  )
}

function isProblem(value: unknown): value is SourceProblem {
  return (
    isObj(value) &&
    isContextSource(value.source) &&
    typeof value.error === "string" &&
    (value.detail === undefined || typeof value.detail === "string")
  )
}

/** Runtime type guard for `RetrospectiveValue`. */
export function isRetrospectiveValue(value: unknown): value is RetrospectiveValue {
  if (!isObj(value)) return false
  return (
    isNonNegNum(value.generatedAt) &&
    isNonNegInt(value.days) &&
    (value.since === null || isNonNegNum(value.since)) &&
    isNonNegNum(value.until) &&
    (value.workdir === undefined || typeof value.workdir === "string") &&
    Array.isArray(value.sources) &&
    value.sources.every(isContextSource) &&
    isNonNegInt(value.scanned) &&
    isNonNegInt(value.remaining) &&
    isNonNegNum(value.elapsedMs) &&
    typeof value.truncated === "boolean" &&
    Array.isArray(value.failures) &&
    value.failures.every(isProblem) &&
    isTotals(value.totals) &&
    (value.comparison === null || isComparison(value.comparison)) &&
    Array.isArray(value.daily) &&
    value.daily.every(isDailyPoint) &&
    Array.isArray(value.hours) &&
    value.hours.length === 24 &&
    value.hours.every(isNonNegInt) &&
    Array.isArray(value.weekdays) &&
    value.weekdays.length === 7 &&
    value.weekdays.every(isNonNegInt) &&
    isConcurrency(value.concurrency) &&
    Array.isArray(value.projects) &&
    value.projects.every(isProject) &&
    Array.isArray(value.workAreas) &&
    value.workAreas.every(isWorkAreaBreakdown) &&
    Array.isArray(value.sessionTypes) &&
    value.sessionTypes.every(isSessionTypeBreakdown) &&
    Array.isArray(value.topTools) &&
    value.topTools.every(isToolRank) &&
    Array.isArray(value.mcpServers) &&
    value.mcpServers.every(isCountBucket) &&
    Array.isArray(value.skills) &&
    value.skills.every(isSkillRank) &&
    Array.isArray(value.fileTypes) &&
    value.fileTypes.every(isCountBucket) &&
    Array.isArray(value.sessions) &&
    value.sessions.every(isSessionRow) &&
    isFrictionSummary(value.friction) &&
    isDshTelemetrySummary(value.dshTelemetry)
  )
}
