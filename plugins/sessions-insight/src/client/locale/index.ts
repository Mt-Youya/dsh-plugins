/** Runtime locale binding; dictionaries live as per-module nested JSON files. */
import enCommon from "./en/common.json"
import enInsights from "./en/insights.json"
import enManagement from "./en/management.json"
import enRetrospective from "./en/retrospective.json"
import enSettings from "./en/settings.json"
import zhCommon from "./zh/common.json"
import zhInsights from "./zh/insights.json"
import zhManagement from "./zh/management.json"
import zhRetrospective from "./zh/retrospective.json"
import zhSettings from "./zh/settings.json"

/** Recursive dictionary tree stored in JSON locale files. */
export interface MessageTree {
  readonly [key: string]: string | MessageTree
}

/** Dot-joined leaf paths derived from a nested message tree. */
export type FlattenKeys<T, Prefix extends string = ""> = T extends string
  ? Prefix
  : string extends keyof T
    ? string
    : {
        [K in keyof T & string]: FlattenKeys<T[K], Prefix extends "" ? K : `${Prefix}.${K}`>
      }[keyof T & string]

type ExactShape<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : ExactShape<T[K]>
}

function collectMessages(tree: MessageTree, prefix: string, out: Record<string, string>): void {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix === "" ? key : `${prefix}.${key}`
    if (typeof value === "string") {
      out[path] = value
    } else {
      collectMessages(value, path, out)
    }
  }
}

/** Flatten a nested message tree into dot-joined keys for the Host locale service. */
export function flattenMessages<const T extends MessageTree>(tree: T): Record<FlattenKeys<T>, string> {
  const out: Record<string, string> = {}
  collectMessages(tree, "", out)
  return out as Record<FlattenKeys<T>, string>
}

function pairLocales<Primary extends MessageTree, Secondary extends ExactShape<Primary>>(
  primary: Primary,
  secondary: Secondary,
  ..._extra: [Exclude<FlattenKeys<Secondary>, FlattenKeys<Primary>>] extends [never]
    ? []
    : ["extra-keys-in-secondary-locale"]
): {
  zh: Record<FlattenKeys<Primary>, string>
  en: Record<FlattenKeys<Primary>, string>
} {
  const zhOut: Record<string, string> = {}
  const enOut: Record<string, string> = {}
  collectMessages(primary, "", zhOut)
  collectMessages(secondary, "", enOut)
  return {
    zh: zhOut as Record<FlattenKeys<Primary>, string>,
    en: enOut as Record<FlattenKeys<Primary>, string>,
  }
}

const zhTree = {
  ...zhCommon,
  insights: zhInsights,
  management: zhManagement,
  retro: zhRetrospective,
  settings: zhSettings,
}

const enTree = {
  ...enCommon,
  insights: enInsights,
  management: enManagement,
  retro: enRetrospective,
  settings: enSettings,
}

export type ContextInsightKey = FlattenKeys<typeof zhTree>

export const { zh, en } = pairLocales(zhTree, enTree)

export const LOCALE_NS = "sessions-insight"

let runtimeTranslate: ((key: string, params?: Record<string, unknown>) => string) | undefined

/** Bind the Host's live locale before rendering labels. */
export function setRuntimeTranslate(translate: (key: string, params?: Record<string, unknown>) => string): void {
  runtimeTranslate = translate
}

/** Fill placeholders, leaving unknown values visible. */
export function fillParams(template: string, params?: Record<string, unknown>): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (whole: string, name: string) => {
    const value = params[name]
    return value === undefined ? whole : String(value)
  })
}

export function t(key: ContextInsightKey, params?: Record<string, unknown>): string {
  const translated = runtimeTranslate?.(key, params)
  if (translated !== undefined && translated !== "") return translated
  return fillParams(en[key], params)
}
