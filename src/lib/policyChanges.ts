/**
 * How the Credit Policy changed after a given version (IH feedback 2026-12-04: read an old event or
 * proposal against the rules in force when it fired). An event and a proposal carry the version
 * (company_settings_history id) that was live; the rows after it are what changed since.
 */
import { POLICY_DEFAULTS } from "../../supabase/functions/_shared/policy/defaults";
import { ONBOARDING_DEFAULTS } from "../../supabase/functions/_shared/onboarding/settings";
import { fieldInfo, flatten, toShown } from "./policyFields";

export interface HistoryRow { id: number; key: string; value: unknown; changed_at: string }
export interface PolicyChange { label: string; before: string; after: string; changed_at: string }

function defaultsFor(key: string): unknown {
  const [ns, section] = key.split(".");
  if (ns === "policy") return (POLICY_DEFAULTS as Record<string, unknown>)[section];
  if (ns === "onboarding") return (ONBOARDING_DEFAULTS as unknown as Record<string, unknown>)[section];
  return undefined;
}

function merge(base: unknown, over: unknown): unknown {
  if (!over || typeof over !== "object" || Array.isArray(over)) return over === undefined ? base : over;
  if (!base || typeof base !== "object" || Array.isArray(base)) return over;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) out[k] = merge(out[k], v);
  return out;
}

/** A stored value over the starting values ({} after a reset means the starting values). */
const effective = (key: string, row: HistoryRow | undefined) => merge(defaultsFor(key), row?.value ?? {});

/** Every numeric rule that differs now from what it was at `version`, with when it last changed. */
export function policyChangesSince(history: HistoryRow[], version: number): PolicyChange[] {
  const rows = history.filter((r) => r.key.startsWith("policy.") || r.key.startsWith("onboarding.")).sort((a, b) => a.id - b.id);
  const keys = [...new Set(rows.filter((r) => r.id > version).map((r) => r.key))];
  const out: PolicyChange[] = [];
  for (const key of keys) {
    const thenRow = [...rows].reverse().find((r) => r.key === key && r.id <= version);
    const keyRows = rows.filter((r) => r.key === key);
    const nowRow = keyRows[keyRows.length - 1];
    const before = new Map(flatten(effective(key, thenRow)));
    const after = new Map(flatten(effective(key, nowRow)));
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const b = before.get(path), a = after.get(path);
      if (b === a) continue;
      const info = fieldInfo(key, path);
      const show = (v: number | undefined) => v === undefined ? "not set" : `${toShown(v, info.kind)}${info.kind === "fraction" ? "%" : info.unit ? ` ${info.unit}` : ""}`;
      out.push({ label: info.label, before: show(b), after: show(a), changed_at: nowRow.changed_at });
    }
  }
  return out;
}
