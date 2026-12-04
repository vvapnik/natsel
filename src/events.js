// Events in the Breeder Worker (POC, TASK-70.9): the exposure written when a page is served, the client beacon
// endpoint and the export of aggregates. Storage: D1 (binding EVENTS), hourly counters only (see events-core.js).
//
// Fail safe: statistics never break a page. Without the EVENTS binding nothing is recorded.

import { isBot } from "./breeder-core.js";
import { ALL, BASE_ID } from "./populations-core.js";
import {
  DEFAULT_GOAL,
  STATS_DIMS,
  aggregate,
  dimsOf,
  isGoal,
  isHour,
  isPrefetch,
  knownGenes,
  leaderboard,
  parseBeacon,
  rowsFor,
  alleleSeries,
  series,
  speciesTotals,
  utcHour,
} from "./events-core.js";

const UPSERT =
  "INSERT INTO stats (hour, population, species, genotype, metric, dim, value, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
  "ON CONFLICT (population, hour, species, genotype, metric, dim, value) DO UPDATE SET n = n + excluded.n";

/** Species and genotype columns of an assignment decision; no species means the base species (Wildtype). */
const who = (decision) => ({
  species: decision.species?.id ?? decision.base ?? BASE_ID,
  genotype: decision.species?.dna ?? "",
});

export async function writeRows(env, rows) {
  if (!env.EVENTS || rows.length === 0) return;
  const stmt = env.EVENTS.prepare(UPSERT);
  await env.EVENTS.batch(
    rows.map((r) => stmt.bind(r.hour, r.population, r.species, r.genotype, r.metric, r.dim, r.value, r.n)),
  );
}

/** Whether a served page counts as an exposure: a real visitor, not a preview, bot or prefetch. */
export function countsAsView(request, decision, status) {
  return (
    request.method === "GET" &&
    status === 200 &&
    !decision.preview &&
    !isBot(request.headers.get("User-Agent")) &&
    !isPrefetch(request.headers)
  );
}

/** Exposure of a species: called by the Breeder after it served an HTML page. */
export async function recordView(request, env, { population, decision, match }, now = Date.now()) {
  try {
    const url = new URL(request.url);
    const dims = dimsOf({
      cf: request.cf,
      userAgent: request.headers.get("User-Agent"),
      acceptLanguage: request.headers.get("Accept-Language"),
      referrer: request.headers.get("Referer"),
      utm: url.searchParams.get("utm_source"),
      path: url.pathname,
      siteHost: url.hostname,
    });
    if (match) dims.match = match;
    await writeRows(env, rowsFor({ hour: utcHour(now), population, ...who(decision), metrics: ["view"], dims }));
  } catch (e) {
    console.error("events: view not recorded", e?.message);
  }
}

const empty = (status) => new Response(null, { status });

/** Same-origin only. No CORS headers are ever sent, so other sites can neither read nor preflight this endpoint. */
function sameOrigin(request) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin !== url.origin) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  return !site || site === "same-origin";
}

async function limited(request, env) {
  if (!env.EVENTS_LIMIT) return false;
  try {
    // Key: a hash of the IP, held only by the rate limiter's short counter, never stored by us.
    const ip = request.headers.get("CF-Connecting-IP") ?? "";
    const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`natsel-events\n${ip}`));
    const key = [...new Uint8Array(h).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { success } = await env.EVENTS_LIMIT.limit({ key });
    return !success;
  } catch {
    return false;
  }
}

/**
 * POST /natsel/e: client events of one page view. The species is decided by the server exactly as for the page
 * (`assign`), the client never sends it. Answers 204 even when the beacon is dropped, except for obvious misuse.
 */
export async function handleBeacon(request, env, ctx, assign, now = Date.now()) {
  if (request.method !== "POST") return empty(405);
  if (!sameOrigin(request)) return empty(403);
  const ua = request.headers.get("User-Agent");
  if (isBot(ua)) return empty(204);
  if (await limited(request, env)) return empty(429);
  const text = await request.text();
  const { population, snapshot, decision } = await assign(request, env);
  if (decision.preview) return empty(204);
  const beacon = parseBeacon(text, knownGenes(snapshot));
  if (!beacon) return empty(400);
  const url = new URL(request.url);
  const dims = dimsOf({
    cf: request.cf,
    userAgent: ua,
    acceptLanguage: request.headers.get("Accept-Language"),
    referrer: beacon.referrer,
    utm: beacon.utm,
    path: beacon.path,
    siteHost: url.hostname,
  });
  const rows = rowsFor({ hour: utcHour(now), population, ...who(decision), metrics: beacon.metrics, dims });
  ctx.waitUntil(writeRows(env, rows).catch((e) => console.error("events: beacon not recorded", e?.message)));
  return empty(204);
}

async function authorized(request, env) {
  const token = env.STATS_TOKEN;
  if (!token) return false;
  const given = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, token].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

/**
 * GET /natsel/stats?population=all&from=YYYY-MM-DDTHH&to=YYYY-MM-DDTHH&dim=country&group=day&goal=click:github
 * Bearer STATS_TOKEN. `from` inclusive (default: 7 days ago), `to` exclusive (default: next hour), `dim` optional.
 * `group` (day|hour) adds `series[species][bucket][metric]` of the totals and `allele_series[gene][allele][bucket]`
 * (view, goal, shown). Without a dim the answer also has the
 * allele `leaderboard` and species `totals` for `goal` (default: the GOAL variable, else click:github).
 * `population=*` sums every population (with dim=match: the population map, TASK-70.20).
 * For the selection Cron (TASK-70.10) and the panel (TASK-70.11).
 */
export async function handleStats(request, env, now = Date.now()) {
  if (request.method !== "GET") return empty(405);
  if (!(await authorized(request, env))) return json({ error: "unauthorized" }, 401);
  if (!env.EVENTS) return json({ error: "no storage" }, 503);
  const q = new URL(request.url).searchParams;
  const population = q.get("population") || ALL;
  const every = population === "*";
  const from = q.get("from") || utcHour(now - 7 * 24 * 3600 * 1000);
  const to = q.get("to") || utcHour(now + 3600 * 1000);
  const dim = q.get("dim") || "";
  if (!isHour(from) || !isHour(to)) return json({ error: "from/to must be YYYY-MM-DDTHH (UTC)" }, 400);
  if (dim && !STATS_DIMS.includes(dim)) {
    return json({ error: "unknown dim" }, 400);
  }
  const group = q.get("group") || "";
  if (group && group !== "day" && group !== "hour") return json({ error: "group must be day or hour" }, 400);
  const goal = q.get("goal") || env.GOAL || DEFAULT_GOAL;
  if (!isGoal(goal)) return json({ error: "goal must be click:<name>" }, 400);
  const { results } = await env.EVENTS.prepare(
    "SELECT species, genotype, metric, value, SUM(n) AS n FROM stats " +
      "WHERE (population = ? OR ?) AND hour >= ? AND hour < ? AND dim = ? GROUP BY species, genotype, metric, value",
  )
    .bind(population, every ? 1 : 0, from, to, dim)
    .all();
  const agg = aggregate(results, dim);
  const out = { population, from, to, dim: dim || null, goal, ...agg };
  if (!dim) Object.assign(out, { leaderboard: leaderboard(agg.alleles, goal), totals: speciesTotals(agg.species, goal) });
  if (group) {
    const len = group === "day" ? 10 : 13;
    const { results: rows } = await env.EVENTS.prepare(
      `SELECT species, genotype, substr(hour, 1, ${len}) AS bucket, metric, SUM(n) AS n FROM stats ` +
        "WHERE (population = ? OR ?) AND hour >= ? AND hour < ? AND dim = '' GROUP BY species, genotype, bucket, metric",
    )
      .bind(population, every ? 1 : 0, from, to)
      .all();
    out.group = group;
    out.series = series(rows);
    out.allele_series = alleleSeries(rows, goal);
  }
  return json(out);
}

const LAB_DAYS = 30;
const LAB_TTL = 300; // seconds the public lab summary stays in the edge cache

/**
 * GET /natsel/lab: public, read-only summary for the /lab/ page. Aggregates of the last 30 days (allele leaderboard,
 * species totals) and the current distribution from KV. Never per visitor; the page itself knows the visitor's species.
 */
export async function handleLab(request, env, ctx, now = Date.now()) {
  if (request.method !== "GET") return empty(405);
  const population = ALL; // the public page shows the base population
  const goal = isGoal(env.GOAL) ? env.GOAL : DEFAULT_GOAL;
  const key = new Request(`${new URL(request.url).origin}/natsel/lab?__p=${encodeURIComponent(population)}`);
  const hit = await caches.default.match(key);
  if (hit) return hit;

  const snapshot = await env.DISTRIBUTIONS.get(`population:${population}`, { type: "json", cacheTtl: 30 }).catch(() => null);
  const from = utcHour(now - LAB_DAYS * 24 * 3600 * 1000);
  const to = utcHour(now + 3600 * 1000);
  let agg = { species: {}, alleles: {} };
  if (env.EVENTS) {
    const { results } = await env.EVENTS.prepare(
      "SELECT species, genotype, metric, value, SUM(n) AS n FROM stats " +
        "WHERE population = ? AND hour >= ? AND hour < ? AND dim = '' AND (metric IN ('view', ?) OR metric LIKE 'gene:%') " +
        "GROUP BY species, genotype, metric, value",
    )
      .bind(population, from, to, goal)
      .all();
    agg = aggregate(results);
  }
  const body = {
    population,
    goal,
    days: LAB_DAYS,
    updated_at: new Date(now).toISOString(),
    distribution: (snapshot?.species ?? []).map((s) => ({ id: s.id, name: s.name ?? null, share_bp: s.share_bp, dna: s.dna })),
    genes: snapshot?.genes ?? {},
    totals: speciesTotals(agg.species, goal),
    leaderboard: leaderboard(agg.alleles, goal),
  };
  const res = new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=60, s-maxage=${LAB_TTL}` },
  });
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}
