import enInsights from "./en/insights.json"
import { type FlattenKeys, flattenMessages, t } from "./index.ts"
import zhInsights from "./zh/insights.json"

export type InsightKey = FlattenKeys<{ insights: typeof zhInsights }>

export const INSIGHT_ZH: Record<InsightKey, string> = flattenMessages({ insights: zhInsights })
export const INSIGHT_EN: Record<InsightKey, string> = flattenMessages({ insights: enInsights })

/** All insight text follows the plugin's registered locale. */
export function insightLabel(key: InsightKey, params?: Record<string, unknown>): string {
  return t(key, params)
}
