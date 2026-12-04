// Populations (TASK-70.20): which population a visitor belongs to. natsel-control writes the KV key `populations`,
// a list [{ id, priority, rule }] already in the order to try, `all` last. A rule is { device?: [...], country?: [...] }:
// AND between conditions, OR within a list; an empty rule matches everybody.

export const ALL = "all";
/** Statistics of the fallback when no snapshot names the base species. */
export const BASE_ID = "wildtype";
export const INDEX_KEY = "populations";

/** Whether a visitor `{ device, country }` matches a rule. */
export function matchRule(rule, visitor) {
  if (!rule || typeof rule !== "object") return false;
  return Object.entries(rule).every(([k, values]) => Array.isArray(values) && values.includes(visitor[k]));
}

const valid = (index) => Array.isArray(index) && index.every((p) => p && typeof p.id === "string");

/** The first population whose rule matches; `fallback` without a usable index. */
export function choosePopulation(index, visitor, fallback = ALL) {
  if (!valid(index)) return fallback;
  return index.find((p) => matchRule(p.rule, visitor))?.id ?? ALL;
}

/**
 * Value of the `match` dimension: every population other than `all` whose rule the visitor matches, sorted and
 * joined by "+", or "none". Populations are exclusive for traffic, so only this shows how their rules overlap.
 */
export function matchOf(index, visitor) {
  if (!valid(index)) return "none";
  const ids = index.filter((p) => p.id !== ALL && matchRule(p.rule, visitor)).map((p) => p.id).sort();
  return ids.length ? ids.join("+") : "none";
}
