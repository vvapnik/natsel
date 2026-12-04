// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  aggregate,
  deviceOf,
  dimsOf,
  knownGenes,
  langOf,
  parseBeacon,
  pathOf,
  rowsFor,
  sourceOf,
  utcHour,
  utmOf,
} from "../src/events-core.js";
import { linkMetric, scrollMetrics, timeMetrics } from "../docs/assets/js/natsel-events.js";
import breeder from "../src/breeder.js";

const secret = "test-secret";
const snapshot = {
  population: "default",
  version: 3,
  species: [
    { id: "sp-a", share_bp: 5000, dna: "hero.cta=0;hero.headline=0" },
    { id: "sp-b", share_bp: 5000, dna: "hero.cta=1;hero.headline=0" },
  ],
};

// ---------- dimensions ----------

test("dimensions keep only derived values", () => {
  assert.equal(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148"), "mobile");
  assert.equal(deviceOf("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), "tablet");
  assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari"), "mobile");
  assert.equal(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)"), "desktop");
  assert.equal(sourceOf("", "natsel.vapnik.de"), "direct");
  assert.equal(sourceOf("https://natsel.vapnik.de/concept/", "natsel.vapnik.de"), "internal");
  assert.equal(sourceOf("https://www.Google.com/search?q=secret", "natsel.vapnik.de"), "google.com");
  assert.equal(sourceOf("not a url", "natsel.vapnik.de"), "other");
  assert.equal(utmOf(""), "none");
  assert.equal(utmOf("LinkedIn"), "linkedin");
  assert.equal(utmOf("<script>"), "other");
  assert.equal(langOf("de-DE,de;q=0.9,en;q=0.8"), "de");
  assert.equal(langOf("*"), "unknown");
  assert.equal(pathOf("/concept/index.html"), "/concept/");
  assert.equal(pathOf("/a b"), "other");
  const d = dimsOf({ cf: { country: "DE", city: "Berlin" }, userAgent: "x", path: "/", siteHost: "natsel.test" });
  assert.deepEqual(Object.keys(d).sort(), ["country", "device", "lang", "path", "source", "utm"]);
  assert.equal(d.country, "DE");
  assert.ok(!JSON.stringify(d).includes("Berlin"));
});

test("utcHour is the only time resolution", () => {
  assert.equal(utcHour(Date.parse("2026-12-03T17:59:59.999Z")), "2026-12-03T17");
});

test("rowsFor: total plus dimensions; views and clicks by every dimension, the rest by path", () => {
  const dims = { country: "DE", device: "mobile", source: "direct", utm: "none", lang: "de", path: "/" };
  const base = { hour: "2026-12-03T17", population: "default", species: "sp-a", genotype: "hero.cta=0" };
  const view = rowsFor({ ...base, metrics: ["view"], dims });
  assert.equal(view.length, 7);
  assert.ok(view.some((r) => r.dim === "" && r.value === "" && r.n === 1));
  assert.ok(view.some((r) => r.dim === "country" && r.value === "DE"));
  const other = rowsFor({ ...base, metrics: ["scroll:50", "time:10", "bogus"], dims });
  assert.equal(other.length, 4);
  assert.deepEqual(new Set(other.map((r) => r.dim)), new Set(["", "path"]));
});

test("parseBeacon drops unknown metrics and genes, dedupes, caps size", () => {
  const genes = knownGenes(snapshot);
  assert.deepEqual([...genes].sort(), ["hero.cta", "hero.headline"]);
  const b = parseBeacon(
    JSON.stringify({ p: "/", r: "", u: "", e: ["click:github", "click:github", "gene:hero.cta", "gene:evil.gene", "view", "scroll:33"] }),
    genes,
  );
  assert.deepEqual(b.metrics, ["click:github", "gene:hero.cta"]); // a client cannot send views
  assert.equal(parseBeacon("not json", genes), null);
  assert.equal(parseBeacon(JSON.stringify({ e: ["view"] }), genes), null);
  assert.equal(parseBeacon("x".repeat(5000), genes), null);
});

test("aggregate: per species and per allele; gene:<name> becomes shown under that gene only", () => {
  const rows = [
    { species: "sp-a", genotype: "hero.cta=0;hero.headline=0", metric: "view", value: "", n: 10 },
    { species: "sp-b", genotype: "hero.cta=1;hero.headline=0", metric: "view", value: "", n: 6 },
    { species: "sp-b", genotype: "hero.cta=1;hero.headline=0", metric: "click:github", value: "", n: 2 },
    { species: "sp-b", genotype: "hero.cta=1;hero.headline=0", metric: "gene:hero.cta", value: "", n: 5 },
    { species: "control", genotype: "", metric: "view", value: "", n: 1 },
  ];
  const { species, alleles } = aggregate(rows);
  assert.deepEqual(species["sp-b"], { view: 6, "click:github": 2, "gene:hero.cta": 5 });
  assert.equal(species.control.view, 1);
  assert.deepEqual(alleles["hero.cta"]["1"], { view: 6, "click:github": 2, shown: 5 });
  assert.deepEqual(alleles["hero.headline"]["0"], { view: 16, "click:github": 2 });
  const byCountry = aggregate([{ ...rows[0], value: "DE" }], "country");
  assert.equal(byCountry.species["sp-a"].DE.view, 10);
  assert.equal(byCountry.alleles["hero.cta"]["0"].DE.view, 10);
});

// ---------- client helpers ----------

test("client: link, scroll and time metrics", () => {
  const origin = "https://natsel.vapnik.de";
  assert.equal(linkMetric("https://github.com/vvapnik/natsel", origin), "click:github");
  assert.equal(linkMetric("https://example.com/x", origin), "click:outbound");
  assert.equal(linkMetric("/concept/model/", origin), "click:concept");
  assert.equal(linkMetric("https://natsel.vapnik.de/", origin), "click:home");
  assert.equal(linkMetric("mailto:a@b.c", origin), null);
  assert.deepEqual(scrollMetrics(60), ["scroll:25", "scroll:50"]);
  assert.deepEqual(scrollMetrics(100), ["scroll:25", "scroll:50", "scroll:75", "scroll:100"]);
  assert.deepEqual(timeMetrics(9.9), []);
  assert.deepEqual(timeMetrics(45), ["time:10", "time:30"]);
});

// ---------- Worker: D1 on node:sqlite ----------

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_stats.sql", import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return {
    db,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      db.exec("BEGIN");
      try {
        for (const s of list) await s.run();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

function fakeEnv(extra = {}) {
  const kv = new Map([["population:all", snapshot]]);
  return {
    DISTRIBUTIONS: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) },
    DNA_SECRET: secret,
    EVENTS: fakeD1(),
    STATS_TOKEN: "stats-token",
    ASSETS: {
      fetch: async () =>
        new Response('<html><head></head><body><div data-gene="hero.cta"><a data-allele>A</a><a data-allele hidden>B</a></div></body></html>', {
          headers: { "content-type": "text/html" },
        }),
    },
    ...extra,
  };
}

function fakeCtx() {
  const waits = [];
  return { waits, waitUntil: (p) => waits.push(p), done: () => Promise.all(waits) };
}

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)";
const page = (path = "/", headers = {}) =>
  new Request(`https://natsel.test${path}`, {
    headers: { "User-Agent": UA, "CF-Connecting-IP": "1.2.3.4", "Accept-Language": "de-DE", ...headers },
  });
const post = (body, headers = {}) =>
  new Request("https://natsel.test/natsel/e", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "User-Agent": UA, "CF-Connecting-IP": "1.2.3.4", Origin: "https://natsel.test", "Sec-Fetch-Site": "same-origin", ...headers },
  });
const all = (env) => env.EVENTS.db.prepare("SELECT * FROM stats").all();

// HTMLRewriter and caches.default exist only on Workers: minimal stand-ins for render().
globalThis.HTMLRewriter ??= class {
  on() {
    return this;
  }
  transform(r) {
    return r;
  }
};
globalThis.caches ??= { default: { match: async () => undefined, put: async () => {} } };

test("Worker: a page view writes the exposure; nothing about the visitor is stored", async () => {
  const env = fakeEnv();
  const ctx = fakeCtx();
  const res = await breeder.fetch(page("/?utm_source=Newsletter", { Referer: "https://news.example.org/a?b=c" }), env, ctx);
  assert.equal(res.status, 200);
  await ctx.done();
  const rows = all(env);
  assert.equal(rows.length, 8);
  assert.ok(rows.some((r) => r.dim === "match" && r.value === "none")); // no populations index: only `all`
  const species = res.headers.get("X-Natsel-Species");
  assert.ok(rows.every((r) => r.species === species && r.metric === "view" && r.n === 1));
  assert.ok(rows.some((r) => r.dim === "utm" && r.value === "newsletter"));
  assert.ok(rows.some((r) => r.dim === "source" && r.value === "news.example.org"));
  const dump = JSON.stringify(rows);
  for (const secretish of ["1.2.3.4", "Macintosh", "b=c", "de-DE"]) assert.ok(!dump.includes(secretish), secretish);

  const again = fakeCtx();
  await breeder.fetch(page("/"), env, again);
  await again.done();
  assert.equal(env.EVENTS.db.prepare("SELECT n FROM stats WHERE dim = '' AND metric = 'view'").get().n, 2);
});

test("Worker: population by rule (first by priority, all last) and the match dimension of every matching rule", async () => {
  const env = fakeEnv();
  const index = [
    { id: "de", priority: 10, rule: { country: ["DE"] } },
    { id: "mobile", priority: 100, rule: { device: ["mobile", "tablet"] } },
    { id: "all", priority: 1000000, rule: {} },
  ];
  await env.DISTRIBUTIONS.put("populations", index);
  await env.DISTRIBUTIONS.put("population:mobile", { ...snapshot, population: "mobile" });
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148";
  const visit = async (headers, cf) => {
    const req = page("/", headers);
    if (cf) Object.defineProperty(req, "cf", { value: cf });
    const ctx = fakeCtx();
    const res = await breeder.fetch(req, env, ctx);
    await ctx.done();
    return res;
  };
  await visit({ "User-Agent": iphone }, { country: "DE" }); // de wins by priority, matches both
  await visit({ "User-Agent": iphone }, { country: "FR" }); // mobile
  await visit({}, { country: "FR" }); // desktop elsewhere: all
  const views = env.EVENTS.db
    .prepare("SELECT population, value, n FROM stats WHERE metric = 'view' AND dim = 'match' ORDER BY population")
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(views, [
    { population: "all", value: "none", n: 1 },
    { population: "de", value: "de+mobile", n: 1 },
    { population: "mobile", value: "mobile", n: 1 },
  ]);

  // The population map: every population together, by the match dimension.
  const auth = { headers: { Authorization: "Bearer stats-token" } };
  const map = await (await breeder.fetch(new Request("https://natsel.test/natsel/stats?population=*&dim=match", auth), env, fakeCtx())).json();
  const sum = (v) => Object.values(map.species).reduce((t, byValue) => t + (byValue[v]?.view ?? 0), 0);
  assert.deepEqual([sum("none"), sum("de+mobile"), sum("mobile")], [1, 1, 1]);
  const onlyAll = await (await breeder.fetch(new Request("https://natsel.test/natsel/stats?dim=match", auth), env, fakeCtx())).json();
  assert.equal(Object.values(onlyAll.species).reduce((t, b) => t + Object.keys(b).length, 0), 1);
});

test("Worker: without a decided species the visitor sees Wildtype and its statistics go to Wildtype", async () => {
  const withBase = { ...snapshot, base: { id: "sp-wild", name: "Wildtype", dna: "hero.cta=0" } };
  for (const [env, expected] of [
    [fakeEnv({ DNA_SECRET: undefined }), "wildtype"], // no secret, no base in the snapshot
    [fakeEnv({ DNA_SECRET: undefined, DISTRIBUTIONS: { get: async (k) => (k === "population:all" ? withBase : null) } }), "sp-wild"],
    [fakeEnv({ DISTRIBUTIONS: { get: async () => { throw new Error("kv down"); } } }), "wildtype"],
  ]) {
    const ctx = fakeCtx();
    const res = await breeder.fetch(page("/"), env, ctx);
    await ctx.done();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Natsel-Species"), expected);
    // The page itself is the one as built (every allele A); HTMLRewriter is a pass-through in these tests.
    assert.deepEqual([...new Set(all(env).map((r) => `${r.population}/${r.species}`))], [`all/${expected}`]);
  }
});

test("Worker: previews, bots and prefetches are not exposures", async () => {
  const env = fakeEnv();
  for (const r of [page("/?dna=sp-b"), page("/", { "User-Agent": "Googlebot/2.1" }), page("/", { "Sec-Purpose": "prefetch" })]) {
    const ctx = fakeCtx();
    await breeder.fetch(r, env, ctx);
    await ctx.done();
  }
  assert.equal(all(env).length, 0);
});

test("Worker: beacon is counted for the server-side species, not a client-sent one", async () => {
  const env = fakeEnv();
  const ctx = fakeCtx();
  const view = await breeder.fetch(page("/"), env, ctx);
  const species = view.headers.get("X-Natsel-Species");
  const res = await breeder.fetch(post({ p: "/", r: "", u: "", e: ["click:github", "gene:hero.cta", "scroll:50"], species: "sp-x" }), env, ctx);
  assert.equal(res.status, 204);
  await ctx.done();
  const clicks = all(env).filter((r) => r.metric === "click:github");
  assert.equal(clicks.length, 7);
  assert.ok(clicks.every((r) => r.species === species));
  assert.ok(all(env).some((r) => r.metric === "gene:hero.cta" && r.dim === ""));
});

test("Worker: beacon misuse is refused", async () => {
  const env = fakeEnv();
  const ctx = fakeCtx();
  const ok = { p: "/", e: ["click:github"] };
  assert.equal((await breeder.fetch(post(ok, { Origin: "https://evil.example" }), env, ctx)).status, 403);
  assert.equal((await breeder.fetch(post(ok, { "Sec-Fetch-Site": "cross-site" }), env, ctx)).status, 403);
  assert.equal((await breeder.fetch(post("garbage"), env, ctx)).status, 400);
  assert.equal((await breeder.fetch(post(ok, { "User-Agent": "curl bot" }), env, ctx)).status, 204);
  const limitedEnv = fakeEnv({ EVENTS_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal((await breeder.fetch(post(ok), limitedEnv, ctx)).status, 429);
  const get = new Request("https://natsel.test/natsel/e");
  assert.equal((await breeder.fetch(get, env, ctx)).status, 405);
  await ctx.done();
  assert.equal(all(env).length + all(limitedEnv).length, 0);
});

test("Worker: stats export needs the token and sums by species and allele", async () => {
  const env = fakeEnv();
  const ctx = fakeCtx();
  await breeder.fetch(page("/"), env, ctx);
  await breeder.fetch(post({ p: "/", e: ["click:github"] }), env, ctx);
  await ctx.done();
  const url = "https://natsel.test/natsel/stats";
  assert.equal((await breeder.fetch(new Request(url), env, ctx)).status, 401);
  assert.equal((await breeder.fetch(new Request(url, { headers: { Authorization: "Bearer nope" } }), env, ctx)).status, 401);
  const auth = { headers: { Authorization: "Bearer stats-token" } };
  const res = await breeder.fetch(new Request(url, auth), env, ctx);
  assert.equal(res.status, 200);
  const body = await res.json();
  const [sp] = Object.keys(body.species);
  assert.deepEqual(body.species[sp], { view: 1, "click:github": 1 });
  const allele = snapshot.species.find((s) => s.id === sp).dna.match(/hero\.cta=(\d)/)[1];
  assert.deepEqual(body.alleles["hero.cta"][allele], { view: 1, "click:github": 1 });
  const byLang = await (await breeder.fetch(new Request(`${url}?dim=lang`, auth), env, ctx)).json();
  assert.equal(byLang.species[sp].de.view, 1);
  assert.equal((await breeder.fetch(new Request(`${url}?from=yesterday`, auth), env, ctx)).status, 400);
  assert.equal((await breeder.fetch(new Request(`${url}?dim=ip`, auth), env, ctx)).status, 400);
});

test("Worker: no D1 binding -> pages still render, beacons are accepted and dropped", async () => {
  const env = fakeEnv({ EVENTS: undefined });
  const ctx = fakeCtx();
  assert.equal((await breeder.fetch(page("/"), env, ctx)).status, 200);
  assert.equal((await breeder.fetch(post({ p: "/", e: ["click:github"] }), env, ctx)).status, 204);
  await ctx.done();
});

// ---------- leaderboard, series, public lab (TASK-70.11) ----------

import { alleleSeries, leaderboard, series, speciesTotals, wilson } from "../src/events-core.js";
import { colorSlots, parseGenotype } from "../docs/assets/js/natsel-lab.js";

test("wilson: interval around the rate, null without trials", () => {
  const w = wilson(10, 100);
  assert.equal(w.rate, 0.1);
  assert.ok(w.low > 0.05 && w.low < 0.1 && w.high > 0.1 && w.high < 0.18, JSON.stringify(w));
  assert.deepEqual(wilson(0, 0), { rate: null, low: null, high: null });
  assert.equal(wilson(0, 50).low, 0);
});

test("leaderboard: conversion per view, lift against allele 0 of the same gene", () => {
  const rows = leaderboard({
    "hero.cta": { 0: { view: 100, "click:github": 2, shown: 90 }, 1: { view: 100, "click:github": 4 } },
    "a.b": { 0: { view: 0 } },
  });
  assert.deepEqual(rows.map((r) => [r.gene, r.allele]), [["a.b", 0], ["hero.cta", 0], ["hero.cta", 1]]);
  const [, base, better] = rows;
  assert.equal(base.lift, null);
  assert.equal(base.shown, 90);
  assert.equal(better.rate, 0.04);
  assert.ok(Math.abs(better.lift - 1) < 1e-9);
  assert.equal(rows[0].rate, null);
  const totals = speciesTotals({ a: { view: 10, "click:x": 1 }, b: { view: 20 } }, "click:x");
  assert.deepEqual(totals.map((t) => [t.id, t.conversions]), [["b", 0], ["a", 1]]);
  assert.deepEqual(series([{ species: "a", bucket: "2026-12-01", metric: "view", n: 3 }]), { a: { "2026-12-01": { view: 3 } } });
});

test("lab page helpers: colours follow the species id, genotype parsing", () => {
  const slots = colorSlots([{ id: "sp-b" }, { id: "sp-a" }]);
  assert.equal(slots.get("sp-a"), 1);
  assert.equal(slots.get("sp-b"), 2);
  assert.deepEqual(parseGenotype("hero.cta=1;x.y=bad;a.b=0"), { "hero.cta": 1, "a.b": 0 });
});

test("Worker: stats with group=day has series, leaderboard and totals; bad group or goal -> 400", async () => {
  const env = fakeEnv();
  const ctx = fakeCtx();
  await breeder.fetch(page("/"), env, ctx);
  await breeder.fetch(post({ p: "/", e: ["click:github", "click:concept"] }), env, ctx);
  await ctx.done();
  const auth = { headers: { Authorization: "Bearer stats-token" } };
  const url = "https://natsel.test/natsel/stats";
  const body = await (await breeder.fetch(new Request(`${url}?group=day`, auth), env, ctx)).json();
  const [sp] = Object.keys(body.species);
  assert.equal(body.goal, "click:github");
  assert.equal(Object.values(body.series[sp])[0].view, 1);
  assert.equal(body.totals[0].conversions, 1);
  const allele = snapshot.species.find((x) => x.id === sp).dna.match(/hero\.cta=(\d)/)[1];
  const [day] = Object.values(body.allele_series["hero.cta"][allele]);
  assert.deepEqual(day, { view: 1, "click:github": 1 }); // click:concept is not the goal
  assert.ok(body.leaderboard.some((r) => r.gene === "hero.cta" && r.views === 1 && r.conversions === 1));
  const concept = await (await breeder.fetch(new Request(`${url}?goal=click:concept`, auth), env, ctx)).json();
  assert.equal(concept.totals[0].conversions, 1);
  assert.equal((await breeder.fetch(new Request(`${url}?group=week`, auth), env, ctx)).status, 400);
  assert.equal((await breeder.fetch(new Request(`${url}?goal=view`, auth), env, ctx)).status, 400);
});

test("Worker: public /natsel/lab has the distribution and the leaderboard, nothing per visitor", async () => {
  const env = fakeEnv();
  const ctx = fakeCtx();
  await breeder.fetch(page("/"), env, ctx);
  await breeder.fetch(post({ p: "/", e: ["click:github", "gene:hero.cta"] }), env, ctx);
  await ctx.done();
  const res = await breeder.fetch(new Request("https://natsel.test/natsel/lab"), env, ctx);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Cache-Control"), /public/);
  const body = await res.json();
  assert.deepEqual(body.distribution.map((s) => s.id), ["sp-a", "sp-b"]);
  assert.equal(body.days, 30);
  const cta = body.leaderboard.find((r) => r.gene === "hero.cta" && r.views === 1);
  assert.equal(cta.conversions, 1);
  assert.equal(cta.shown, 1);
  assert.ok(!JSON.stringify(body).includes("1.2.3.4"));
  assert.equal((await breeder.fetch(new Request("https://natsel.test/natsel/lab", { method: "POST" }), env, ctx)).status, 405);
});

test("alleleSeries: view and goal per allele, shown only for its own gene", () => {
  const rows = [
    { species: "a", genotype: "x.y=0;z.w=1", bucket: "d1", metric: "view", n: 4 },
    { species: "b", genotype: "x.y=1;z.w=1", bucket: "d1", metric: "view", n: 2 },
    { species: "a", genotype: "x.y=0;z.w=1", bucket: "d1", metric: "click:github", n: 1 },
    { species: "a", genotype: "x.y=0;z.w=1", bucket: "d1", metric: "gene:x.y", n: 3 },
    { species: "a", genotype: "x.y=0;z.w=1", bucket: "d1", metric: "scroll:50", n: 9 },
  ];
  assert.deepEqual(alleleSeries(rows, "click:github"), {
    "x.y": { 0: { d1: { view: 4, "click:github": 1, shown: 3 } }, 1: { d1: { view: 2 } } },
    "z.w": { 1: { d1: { view: 6, "click:github": 1 } } },
  });
});
