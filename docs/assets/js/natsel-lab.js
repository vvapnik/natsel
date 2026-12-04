// natsel /lab/ page (POC, TASK-70.11): the visitor's species, the current distribution and the allele leaderboard.
// Data: GET /natsel/lab (public aggregates). The visitor's species comes from window.natsel, set by the Breeder.

const COLORS = 5; // species colour slots s1..s5; s0 is the control

/** Tiny DOM builder; text is never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.setAttribute("style", v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export const pct = (x, digits = 1) => (x == null ? "–" : `${(x * 100).toFixed(digits)}%`);
const int = (n) => new Intl.NumberFormat("en").format(n ?? 0);

/** Species colour slot by position in the distribution (sorted by id): the same species keeps its colour. */
export function colorSlots(distribution) {
  const ids = distribution.map((s) => s.id).sort();
  return new Map(ids.map((id, i) => [id, (i % COLORS) + 1]));
}

export function parseGenotype(dna) {
  const out = {};
  for (const part of String(dna ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && /^\d+$/.test(part.slice(eq + 1))) out[part.slice(0, eq)] = Number(part.slice(eq + 1));
  }
  return out;
}

/** Alleles are named by letters, as in the control panel: A (the first, Wildtype's), C, G, T. */
export const letter = (allele) => "ACGT"[allele] ?? String(allele);
const chip = (allele, title) => h("span", { class: `ns-lab-chip a${allele % 4}`, title }, letter(allele));
const label = (genes, gene, allele) => genes?.[gene]?.[allele] || "";
const name = (s) => s?.name || s?.id || "Wildtype";

function you(data, slots) {
  const n = window.natsel ?? {};
  const mine = data.distribution.find((s) => s.id === n.species);
  const genotype = mine ? parseGenotype(mine.dna) : n.genes ?? {};
  const genes = Object.keys(genotype).sort();
  return h(
    "div",
    { class: "ns-lab-card ns-lab-you" },
    h("h3", {}, "You are seeing"),
    mine
      ? h("div", {}, h("span", { class: `ns-lab-dot s${slots.get(mine.id)}` }), h("strong", {}, name(mine)),
          " ", h("span", { class: "ns-lab-muted" }, `· ${pct(mine.share_bp / 10000, 0)} of traffic`))
      : h("div", {}, h("strong", {}, n.preview ? "A preview" : "Wildtype"), " ",
          h("span", { class: "ns-lab-muted" }, n.preview ? "(a preview link)" : "(the base species: every gene shows its first allele)")),
    genes.length > 0 &&
      h("div", { class: "ns-lab-genes" },
        genes.map((g) => h("span", { class: "ns-lab-gene" }, chip(genotype[g], label(data.genes, g, genotype[g])),
          h("code", {}, g), label(data.genes, g, genotype[g]) && h("span", { class: "ns-lab-muted" }, label(data.genes, g, genotype[g]))))),
    n.assignment === "hash" && h("p", { class: "ns-lab-muted", style: "margin:0;font-size:.8rem" },
      "You stay in this species until the end of the day (UTC). Nothing is stored on your device."),
  );
}

function distribution(data, slots) {
  const mine = window.natsel?.species;
  const list = [...data.distribution].sort((a, b) => (a.id < b.id ? -1 : 1));
  const totals = new Map(data.totals.map((t) => [t.id, t]));
  return h(
    "div",
    { class: "ns-lab-card" },
    h("h3", {}, "Traffic between species, now"),
    list.length === 0
      ? h("p", { class: "ns-lab-muted" }, "No species have traffic yet: everybody sees Wildtype, the base species.")
      : [
          h("div", { class: "ns-lab-stack", role: "img", "aria-label": list.map((s) => `${name(s)} ${pct(s.share_bp / 10000, 0)}`).join(", ") },
            list.map((s) => h("div", {
              class: `ns-lab-seg s${slots.get(s.id)}${s.id === mine ? " you" : ""}`,
              style: `flex: ${s.share_bp} 1 0`,
              title: `${name(s)}: ${pct(s.share_bp / 10000, 1)} of traffic`,
            }, s.share_bp >= 1200 ? pct(s.share_bp / 10000, 0) : ""))),
          h("div", { class: "ns-lab-legend" },
            list.map((s) => {
              const t = totals.get(s.id);
              return h("span", {}, h("span", { class: `ns-lab-dot s${slots.get(s.id)}` }), h("strong", {}, name(s)),
                ` ${pct(s.share_bp / 10000, 0)}`, s.id === mine ? " · you" : "",
                t ? h("span", { class: "ns-lab-muted" }, ` · ${pct(t.rate)} conversion of ${int(t.views)} views`) : "");
            })),
        ],
  );
}

function interval(row, max) {
  if (row.rate == null) return h("span", { class: "ns-lab-muted" }, "no data");
  const x = (v) => `${Math.min(100, (v / max) * 100).toFixed(2)}%`;
  return h("div", { class: "ns-lab-ci", title: `${pct(row.rate)} (95% interval ${pct(row.low)} – ${pct(row.high)})` },
    h("div", { class: "axis" }),
    h("div", { class: "range", style: `left:${x(row.low)};width:calc(${x(row.high)} - ${x(row.low)})` }),
    h("div", { class: "point", style: `left:${x(row.rate)}` }));
}

function lift(v) {
  if (v == null) return h("span", { class: "ns-lab-muted" }, "–");
  const up = v >= 0;
  return h("span", { class: up ? "up" : "down" }, `${up ? "▲" : "▼"} ${pct(Math.abs(v), 0)}`);
}

function board(data) {
  const rows = data.leaderboard;
  const goal = data.goal.replace(/^click:/, "");
  if (rows.length === 0) {
    return h("div", { class: "ns-lab-card" }, h("h3", {}, "Allele leaderboard"),
      h("p", { class: "ns-lab-muted" }, "No views counted yet. Come back after some traffic."));
  }
  const max = Math.max(0.01, ...rows.map((r) => r.high ?? 0));
  const byGene = Map.groupBy ? Map.groupBy(rows, (r) => r.gene) : rows.reduce((m, r) => m.set(r.gene, [...(m.get(r.gene) ?? []), r]), new Map());
  return h(
    "div",
    { class: "ns-lab-card" },
    h("h3", {}, `Allele leaderboard · goal: ${goal} click · last ${data.days} days`),
    h("div", { class: "ns-lab-scroll" },
      h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Allele"), h("th", { class: "num hide-sm" }, "Views"), h("th", { class: "num hide-sm" }, "Shown"),
          h("th", { class: "num hide-sm" }, "Conv."), h("th", { class: "num" }, "Rate"), h("th", { class: "hide-sm" }, "95% interval"), h("th", { class: "num" }, "Lift"))),
        h("tbody", {},
          [...byGene].map(([gene, list]) => [
            h("tr", { class: "ns-lab-gene-row" }, h("td", { colspan: 7 }, h("code", {}, gene))),
            list.map((r) => h("tr", {},
              h("td", {}, chip(r.allele), " ", label(data.genes, r.gene, r.allele) || `allele ${letter(r.allele)}`),
              h("td", { class: "num hide-sm" }, int(r.views)),
              h("td", { class: "num hide-sm" }, int(r.shown)),
              h("td", { class: "num hide-sm" }, int(r.conversions)),
              h("td", { class: "num" }, pct(r.rate), h("span", { class: "show-sm" }, `of ${int(r.views)}`)),
              h("td", { class: "hide-sm" }, interval(r, max)),
              h("td", { class: "num" }, lift(r.lift)))),
          ])))),
    h("p", { class: "ns-lab-muted", style: "margin:.6rem 0 0;font-size:.75rem" },
      `Updated ${new Date(data.updated_at).toLocaleString()}. “Shown” counts page views where the gene's block was on screen.`),
  );
}

export async function renderLab(root) {
  try {
    const res = await fetch("/natsel/lab", { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    const slots = colorSlots(data.distribution);
    root.replaceChildren(you(data, slots), distribution(data, slots), board(data));
  } catch {
    root.replaceChildren(h("p", { class: "ns-lab-muted" }, "The live numbers are not available right now."));
  }
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const run = () => {
    const root = document.getElementById("natsel-lab");
    if (root) renderLab(root);
  };
  // Material's document$ emits for the first page too, so it replaces the direct call when present.
  if (window.document$ && typeof window.document$.subscribe === "function") window.document$.subscribe(run);
  else run();
}
