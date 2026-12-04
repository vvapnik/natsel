// Events core (POC, TASK-70.9): pure functions for the statistics the Breeder collects without consent.
//
// Only hourly aggregates are stored: a counter per (hour, population, species, genotype, metric, dimension, value).
// No row per visitor, no IP, no User-Agent, no visitor id, no full URL, no timestamps finer than an hour.
// Server dimensions are derived from the request and only the derived value is kept. Conversion is counted per
// exposure (page view of a species), not per visitor.
//
// Metrics:
//   view            page served by the Breeder (server, the exposure of a species)
//   gene:<name>     the gene's block was actually on screen (client, the honest exposure of a gene)
//   click:<goal>    conversion: click on a link (client): github, outbound, or the first path segment of the site
//   scroll:<pct>    scroll depth reached: 25, 50, 75, 100 (client)
//   time:<sec>      visible time on the page reached: 10, 30, 60 s (client)

export const ENDPOINT = "/natsel/e";
export const STATS_PATH = "/natsel/stats";
export const LAB_PATH = "/natsel/lab";
export const MAX_BODY = 4096; // bytes of one client beacon
export const MAX_EVENTS = 40; // metrics in one beacon

export const SERVER_DIMS = ["country", "device", "source", "utm", "lang", "path"];
const METRIC = /^(view|gene:[a-z0-9-]+\.[a-z0-9-]+|click:[a-z0-9-]{1,24}|scroll:(25|50|75|100)|time:(10|30|60))$/;
const CLIENT_METRIC = /^(gene:[a-z0-9-]+\.[a-z0-9-]+|click:[a-z0-9-]{1,24}|scroll:(25|50|75|100)|time:(10|30|60))$/;
const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}$/;

/** UTC hour "YYYY-MM-DDTHH" of a timestamp (ms): the only time resolution that is stored. */
export const utcHour = (ms) => new Date(ms).toISOString().slice(0, 13);
export const isHour = (s) => typeof s === "string" && HOUR.test(s);
export const isMetric = (s) => typeof s === "string" && METRIC.test(s);

// ---------- dimensions: derived from the request, the raw value is never stored ----------

export function countryOf(cf) {
  const c = cf?.country;
  return typeof c === "string" && /^[A-Z0-9]{2}$/.test(c) ? c : "unknown";
}

export function deviceOf(ua) {
  const s = ua ?? "";
  if (/iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(s)) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(s)) return "mobile";
  return "desktop";
}

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Referrer -> "direct", "internal", a bare domain (no path, no query) or "other". */
export function sourceOf(referrer, siteHost) {
  try {
    if (!referrer) return "direct";
    const host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, "");
    if (host === (siteHost ?? "").toLowerCase().replace(/^www\./, "")) return "internal";
    return HOST.test(host) && host.length <= 64 ? host : "other";
  } catch {
    return "other";
  }
}

export function utmOf(value) {
  const s = (value ?? "").trim().toLowerCase();
  if (!s) return "none";
  return /^[a-z0-9._-]{1,32}$/.test(s) ? s : "other";
}

/** Primary language of Accept-Language: "de" of "de-DE,de;q=0.9,en;q=0.8". */
export function langOf(header) {
  const m = /^\s*([A-Za-z]{2,3})(?:[-_][A-Za-z0-9]+)*\s*(?:[;,]|$)/.exec(header ?? "");
  return m ? m[1].toLowerCase() : "unknown";
}

/** Page path without query: "/concept/model/". Unexpected shapes collapse into "other". */
export function pathOf(pathname) {
  const p = String(pathname ?? "").toLowerCase().replace(/index\.html$/, "");
  return /^\/[a-z0-9/_.-]{0,63}$/.test(p) ? p : "other";
}

/** Dimensions of a request. Page requests pass the page URL; client beacons pass the referrer, utm and path they sent. */
export function dimsOf({ cf, userAgent, acceptLanguage, referrer, utm, path, siteHost }) {
  return {
    country: countryOf(cf),
    device: deviceOf(userAgent),
    source: sourceOf(referrer, siteHost),
    utm: utmOf(utm),
    lang: langOf(acceptLanguage),
    path: pathOf(path),
  };
}

/** Request should not count as an exposure: a prefetch/prerender, not a visitor looking at the page. */
export function isPrefetch(headers) {
  const purpose = `${headers.get("Sec-Purpose") ?? ""} ${headers.get("Purpose") ?? ""}`;
  return /prefetch|prerender/i.test(purpose);
}

// ---------- rows ----------

/** Which dimensions a metric is broken down by. Every metric also gets the total (dim ""). */
/** `match` (TASK-70.20): the populations whose rules the visitor matches; on views only, it is what the map needs. */
export const MATCH_DIM = "match";
export const STATS_DIMS = [...SERVER_DIMS, MATCH_DIM];
export const dimsFor = (metric) =>
  metric === "view" ? [...SERVER_DIMS, MATCH_DIM] : metric.startsWith("click:") ? SERVER_DIMS : ["path"];

/**
 * Counter rows for one request. `metrics` is a list of metric names (each counted once), `dims` from dimsOf.
 * Returns [{ hour, population, species, genotype, metric, dim, value, n }].
 */
export function rowsFor({ hour, population, species, genotype, metrics, dims }) {
  const rows = new Map();
  const add = (metric, dim, value) => {
    const key = `${metric}\u0000${dim}\u0000${value}`;
    const row = rows.get(key);
    if (row) row.n += 1;
    else rows.set(key, { hour, population, species, genotype, metric, dim, value, n: 1 });
  };
  for (const metric of metrics) {
    if (!isMetric(metric)) continue;
    add(metric, "", "");
    for (const dim of dimsFor(metric)) if (dims[dim] != null) add(metric, dim, dims[dim]);
  }
  return [...rows.values()];
}

/** Genes any species of the snapshot carries: a client may report only these as shown. */
export function knownGenes(snapshot) {
  const genes = new Set();
  for (const s of snapshot?.species ?? []) {
    for (const part of String(s.dna ?? "").split(";")) {
      const eq = part.indexOf("=");
      if (eq > 0) genes.add(part.slice(0, eq));
    }
  }
  return genes;
}

/**
 * Parses a client beacon. Returns { path, referrer, utm, metrics } or null when it is not acceptable.
 * Unknown metrics and genes are dropped, duplicates counted once, at most MAX_EVENTS.
 */
export function parseBeacon(text, genes) {
  try {
    if (typeof text !== "string" || text.length === 0 || text.length > MAX_BODY) return null;
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || !Array.isArray(body.e)) return null;
    const metrics = [];
    for (const m of new Set(body.e)) {
      if (metrics.length >= MAX_EVENTS) break;
      if (typeof m !== "string" || !CLIENT_METRIC.test(m)) continue;
      if (m.startsWith("gene:") && !genes.has(m.slice(5))) continue;
      metrics.push(m);
    }
    if (metrics.length === 0) return null;
    const str = (v) => (typeof v === "string" ? v.slice(0, 512) : "");
    return { path: str(body.p), referrer: str(body.r), utm: str(body.u), metrics };
  } catch {
    return null;
  }
}

// ---------- export ----------

const bump = (obj, keys, n) => {
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  const last = keys.at(-1);
  o[last] = (o[last] ?? 0) + n;
};

/**
 * Sums rows of one population over a time range into the export shape:
 *   species[id][metric] (with a dim: species[id][value][metric])
 *   alleles[gene][allele][metric] (with a dim: alleles[gene][allele][value][metric])
 * Per-allele numbers come from the genotype stored with each row: a row counts for every allele of its genotype.
 * `gene:<name>` turns into `shown` under that gene only. Rows of the control (no genotype) count only per species.
 */
export function aggregate(rows, dim = "") {
  const species = {};
  const alleles = {};
  for (const r of rows) {
    const n = Number(r.n) || 0;
    const tail = dim ? [r.value, r.metric] : [r.metric];
    bump(species, [r.species, ...tail], n);
    const shownGene = r.metric.startsWith("gene:") ? r.metric.slice(5) : null;
    for (const part of String(r.genotype ?? "").split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const gene = part.slice(0, eq);
      const allele = part.slice(eq + 1);
      if (shownGene && shownGene !== gene) continue;
      const metric = shownGene ? "shown" : r.metric;
      bump(alleles, [gene, allele, ...(dim ? [r.value, metric] : [metric])], n);
    }
  }
  return { species, alleles };
}

// ---------- leaderboard ----------

export const DEFAULT_GOAL = "click:github";
export const isGoal = (s) => typeof s === "string" && /^click:[a-z0-9-]{1,24}$/.test(s);

/** 95% Wilson score interval of x successes in n trials: honest with the small numbers of a POC. */
export function wilson(x, n, z = 1.96) {
  if (!(n > 0)) return { rate: null, low: null, high: null };
  const p = x / n;
  const z2 = z * z;
  const d = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / d;
  return { rate: p, low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/**
 * Allele leaderboard from aggregate().alleles (without a dim): conversion = goal clicks per view of the species
 * carrying the allele. `lift` is relative to allele 0 (the default) of the same gene. Sorted by gene, then allele.
 */
export function leaderboard(alleles, goal = DEFAULT_GOAL) {
  const out = [];
  for (const gene of Object.keys(alleles).sort()) {
    const byAllele = alleles[gene];
    const base = byAllele["0"];
    const baseRate = base?.view ? (base[goal] ?? 0) / base.view : null;
    for (const allele of Object.keys(byAllele).sort((a, b) => a - b)) {
      const m = byAllele[allele];
      const views = m.view ?? 0;
      const conversions = m[goal] ?? 0;
      const w = wilson(conversions, views);
      out.push({
        gene,
        allele: Number(allele),
        views,
        shown: m.shown ?? 0,
        conversions,
        ...w,
        lift: allele !== "0" && baseRate > 0 && w.rate !== null ? w.rate / baseRate - 1 : null,
      });
    }
  }
  return out;
}

/** Species totals from aggregate().species (without a dim) with the goal's conversion rate. */
export function speciesTotals(species, goal = DEFAULT_GOAL) {
  return Object.entries(species)
    .map(([id, m]) => ({ id, views: m.view ?? 0, conversions: m[goal] ?? 0, ...wilson(m[goal] ?? 0, m.view ?? 0) }))
    .sort((a, b) => b.views - a.views);
}

/** Time series from rows with a `bucket` column: series[species][bucket][metric]. */
export function series(rows) {
  const out = {};
  for (const r of rows) bump(out, [r.species, r.bucket, r.metric], Number(r.n) || 0);
  return out;
}

/**
 * Per-allele series for the gene modal of the panel (TASK-70.21): `out[gene][allele][bucket]` with `view`, the goal
 * and `shown` (the gene's block on screen). Rows carry `genotype`, like those of aggregate().
 */
export function alleleSeries(rows, goal) {
  const out = {};
  for (const r of rows) {
    const shownGene = r.metric.startsWith("gene:") ? r.metric.slice(5) : null;
    if (!shownGene && r.metric !== "view" && r.metric !== goal) continue;
    for (const part of String(r.genotype ?? "").split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const gene = part.slice(0, eq);
      if (shownGene && shownGene !== gene) continue;
      bump(out, [gene, part.slice(eq + 1), r.bucket, shownGene ? "shown" : r.metric], Number(r.n) || 0);
    }
  }
  return out;
}
