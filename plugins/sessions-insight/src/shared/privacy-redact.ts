/**
 * Three-tier privacy redaction (`local` | `redacted` | `metrics`) for exporting
 * retrospective reports without leaking secrets, identities, or local paths.
 *
 * Pure JS (no Node APIs) so it runs in both browser exports and Node tests.
 *
 * @module @cyrusdoyle/dsh-sessions-insight/shared/privacy-redact
 */

import type { RetrospectiveValue } from "../protocol/retrospective.ts"

/** Export privacy tiers matching `GreenLv/dsh-session-insights`. */
export type PrivacyMode = "redacted" | "metrics" | "local"

const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi
const NAMED_SECRET_RE =
  /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password)\b\s*[:=]\s*['"]?[^\s'",;]{4,}/gi
const KNOWN_SECRET_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g
const LONG_TOKEN_RE = /\b(?=[A-Za-z0-9+/=]{32,}\b)(?=[A-Za-z0-9+/=]*[A-Za-z])(?=[A-Za-z0-9+/=]*\d)[A-Za-z0-9+/=]+\b/g
const URL_USERINFO_RE = /(https?:\/\/)[^\s/?#]+@/gi
const URL_QUERY_RE = /(https?:\/\/[^\s<>"'?#]+)[?#][^\s<>"']*/gi

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi
const HOME_UNIX_RE = /\/(?:Users|home)\/[^/\s]+/g
const HOME_WINDOWS_RE = /\b[A-Za-z]:\\Users\\[^\\\s]+/gi
const ABS_UNIX_PATH_RE = /(?<![:/\w])\/(?:[^/\s]+\/)+[^/\s,;:)\]]+/g
const ABS_WINDOWS_PATH_RE = /\b[A-Za-z]:\\(?:[^\\\s]+\\)+[^\\\s,;:)\]]+/g

/** Fast deterministic FNV-1a 32-bit hex digest for anonymous stable labels. */
function shortHash(value: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, "0")
}

/** Always strip likely secrets and URL credentials/queries regardless of privacy mode. */
export function stripSecrets(text: string): string {
  return text
    .replace(BEARER_RE, "Bearer <redacted-secret>")
    .replace(NAMED_SECRET_RE, "$1=<redacted-secret>")
    .replace(KNOWN_SECRET_RE, "<redacted-secret>")
    .replace(URL_QUERY_RE, "$1?<redacted-query>")
    .replace(URL_USERINFO_RE, "$1<redacted-user>@")
    .replace(LONG_TOKEN_RE, "<redacted-token>")
}

/**
 * Redact text according to `mode`:
 * - `local`: strips secrets/tokens only; keeps local paths and titles.
 * - `redacted`: also strips emails, UUIDs, home directories, and absolute paths.
 * - `metrics`: omits free text completely.
 */
export function redactText(text: string, mode: PrivacyMode): string {
  if (mode === "metrics") return ""
  const secretFree = stripSecrets(text)
  if (mode === "local") return secretFree
  return secretFree
    .replace(EMAIL_RE, "<redacted-email>")
    .replace(UUID_RE, "<redacted-uuid>")
    .replace(HOME_UNIX_RE, "<home>")
    .replace(HOME_WINDOWS_RE, "<home>")
    .replace(ABS_UNIX_PATH_RE, "<path>")
    .replace(ABS_WINDOWS_PATH_RE, "<path>")
}

function redactWorkdir(workdir: string, mode: PrivacyMode): string {
  if (workdir === "") return ""
  if (mode === "local") return stripSecrets(workdir)
  return `project-${shortHash(workdir)}`
}

function redactProjectLabel(workdir: string, label: string, mode: PrivacyMode): string {
  if (mode === "metrics") return `project-${shortHash(workdir || label)}`
  const cleaned = redactText(label, mode).trim()
  if (cleaned === "" || cleaned.startsWith("<redacted-")) return `project-${shortHash(workdir || label)}`
  return cleaned
}

export interface ExportedRetrospective extends RetrospectiveValue {
  privacyMode: PrivacyMode
  exportedAt: string
}

/** Produce a privacy-filtered copy of `report` ready for JSON or HTML export. */
export function sanitizeRetrospectiveForExport(
  report: RetrospectiveValue,
  mode: PrivacyMode,
  exportedAt = new Date().toISOString(),
): ExportedRetrospective {
  const projectLabels = new Map<string, string>()
  const projects = report.projects.map((project) => {
    const label = redactProjectLabel(project.workdir, project.label, mode)
    projectLabels.set(project.workdir, label)
    return {
      ...project,
      workdir: redactWorkdir(project.workdir, mode),
      label,
      topTools: project.topTools.map((tool) => redactText(tool, mode === "metrics" ? "redacted" : mode)),
    }
  })

  const sessions =
    mode === "metrics"
      ? []
      : report.sessions.map((row) => ({
          ...row,
          id: mode === "local" ? stripSecrets(row.id) : `session-${shortHash(`${row.source}:${row.id}`)}`,
          workdir: redactWorkdir(row.workdir, mode),
          projectLabel: projectLabels.get(row.workdir) ?? redactProjectLabel(row.workdir, row.projectLabel, mode),
          title: redactText(row.title, mode) || "Untitled",
        }))

  const recommendations = report.friction.recommendations.map((rec) => {
    const evidence: Record<string, number | string> = {}
    for (const [key, value] of Object.entries(rec.evidence)) {
      if (typeof value === "string") {
        evidence[key] =
          key === "project"
            ? (projects[0]?.label ?? redactProjectLabel(value, value, mode))
            : mode === "metrics"
              ? "<omitted>"
              : redactText(value, mode)
      } else {
        evidence[key] = value
      }
    }
    return { ...rec, evidence }
  })

  return {
    ...report,
    ...(report.workdir === undefined ? {} : { workdir: redactWorkdir(report.workdir, mode) }),
    projects,
    sessions,
    topTools: report.topTools.map((tool) => ({
      ...tool,
      name: redactText(tool.name, mode === "metrics" ? "redacted" : mode),
    })),
    mcpServers: report.mcpServers.map((item) => ({
      ...item,
      key: redactText(item.key, mode === "metrics" ? "redacted" : mode),
    })),
    skills: report.skills.map((item) => ({
      ...item,
      name: redactText(item.name, mode === "metrics" ? "redacted" : mode),
    })),
    friction: {
      ...report.friction,
      signals: report.friction.signals.map((sig) => ({
        ...sig,
        ...(sig.topTools === undefined
          ? {}
          : { topTools: sig.topTools.map((tool) => redactText(tool, mode === "metrics" ? "redacted" : mode)) }),
      })),
      recommendations,
    },
    privacyMode: mode,
    exportedAt,
  }
}
