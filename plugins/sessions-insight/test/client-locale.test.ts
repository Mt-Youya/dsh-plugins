import { afterEach, describe, expect, it } from "vitest"

import { en, fillParams, flattenMessages, setRuntimeTranslate, t, zh } from "../src/client/locale/index.ts"

function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).toSorted()
}

afterEach(() => {
  setRuntimeTranslate(() => "")
})

describe("client locale dictionaries", () => {
  it("flattens nested JSON message trees into dot-joined keys", () => {
    expect(
      flattenMessages({
        entry: { label: "Label" },
        handoff: { state: { running: "Running" } },
      }),
    ).toEqual({
      "entry.label": "Label",
      "handoff.state.running": "Running",
    })
  })

  it("keeps zh and en keys, non-empty strings, and placeholders aligned", () => {
    const zhKeys = Object.keys(zh).toSorted()
    const enKeys = Object.keys(en).toSorted()
    expect(enKeys).toEqual(zhKeys)
    expect(zhKeys.length).toBeGreaterThan(500)

    for (const key of zhKeys as (keyof typeof zh)[]) {
      expect(zh[key], `empty zh value for ${key}`).not.toBe("")
      expect(en[key], `empty en value for ${key}`).not.toBe("")
      expect(placeholders(en[key]), `placeholder mismatch for ${key}`).toEqual(placeholders(zh[key]))
    }
  })

  it("resolves nested keys through the runtime translator and falls back to English", () => {
    expect(t("settings.sessionOverview.label")).toBe("Session overview")
    expect(t("handoff.state.running")).toBe("The model is running")
    setRuntimeTranslate((key, params) => fillParams(zh[key as keyof typeof zh], params))
    expect(t("settings.sessionOverview.label")).toBe("会话概览")
    expect(t("stats.peakAt", { index: 7 })).toBe("出现在第 7 轮")
  })
})
