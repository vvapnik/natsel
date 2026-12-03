// natsel client events (POC, TASK-70.9).
//
// Sends what only the browser knows to the Breeder Worker: conversions (link clicks), which genes were actually on
// screen, scroll depth and visible time, as threshold metrics. No ids, no timestamps, nothing stored on the device;
// the species is decided by the server, never sent from here. Runs only behind the Breeder and never in a preview.

export const ENDPOINT = "/natsel/e";
export const SCROLL_STEPS = [25, 50, 75, 100];
export const TIME_STEPS = [10, 30, 60];

/** Conversion metric of a link click, or null. github / outbound / first path segment of the site ("click:concept"). */
export function linkMetric(href, origin) {
  try {
    const url = new URL(href, origin);
    if (!/^https?:$/.test(url.protocol)) return null;
    const host = url.hostname.replace(/^www\./, "");
    if (url.origin !== new URL(origin).origin) return host === "github.com" ? "click:github" : "click:outbound";
    const seg = url.pathname.split("/").filter(Boolean)[0] ?? "home";
    return /^[a-z0-9-]{1,24}$/.test(seg) ? `click:${seg}` : null;
  } catch {
    return null;
  }
}

/** Scroll metrics reached at `percent` of the page. */
export const scrollMetrics = (percent) => SCROLL_STEPS.filter((s) => percent >= s).map((s) => `scroll:${s}`);

/** Visible-time metrics reached after `seconds`. */
export const timeMetrics = (seconds) => TIME_STEPS.filter((s) => seconds >= s).map((s) => `time:${s}`);

/** Beacon body for a batch of metrics of the current page. */
export function beacon(win, metrics) {
  const url = new URL(win.location.href);
  return JSON.stringify({
    p: url.pathname,
    r: win.document.referrer || "",
    u: url.searchParams.get("utm_source") || "",
    e: metrics,
  });
}

function start(win) {
  const doc = win.document;
  const sent = new Set();
  const queue = [];
  const add = (m) => {
    if (m && !sent.has(m)) {
      sent.add(m);
      queue.push(m);
    }
  };
  const flush = () => {
    if (queue.length === 0) return;
    const body = beacon(win, queue.splice(0));
    try {
      if (!win.navigator.sendBeacon?.(ENDPOINT, body)) {
        win.fetch(ENDPOINT, { method: "POST", body, keepalive: true, credentials: "same-origin" }).catch(() => {});
      }
    } catch {
      // statistics never break the page
    }
  };

  // Visible time: only while the tab is visible.
  let visibleMs = 0;
  let since = doc.visibilityState === "visible" ? Date.now() : null;
  const seconds = () => (visibleMs + (since === null ? 0 : Date.now() - since)) / 1000;
  const tick = () => timeMetrics(seconds()).forEach(add);
  win.setInterval(tick, 5000);

  const scroll = () => {
    const el = doc.documentElement;
    const height = Math.max(el.scrollHeight, 1);
    scrollMetrics(((win.scrollY + win.innerHeight) / height) * 100).forEach(add);
  };
  let pending = false;
  win.addEventListener(
    "scroll",
    () => {
      if (pending) return;
      pending = true;
      win.requestAnimationFrame(() => {
        pending = false;
        scroll();
      });
    },
    { passive: true },
  );

  // Conversions are sent at once: the click may take the reader away.
  doc.addEventListener(
    "click",
    (e) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!a) return;
      add(linkMetric(a.href, win.location.origin));
      flush();
    },
    { capture: true },
  );

  // A gene counts as shown when at least half of its visible allele is on screen.
  const observeGenes = () => {
    if (!("IntersectionObserver" in win)) return;
    const io = new win.IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          add(`gene:${entry.target.getAttribute("data-gene")}`);
          io.unobserve(entry.target);
        }
      },
      { threshold: 0.5 },
    );
    doc.querySelectorAll("[data-gene]").forEach((el) => io.observe(el));
  };

  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") {
      if (since !== null) visibleMs += Date.now() - since;
      since = null;
      tick();
      flush();
    } else if (since === null) {
      since = Date.now();
    }
  });
  win.addEventListener("pagehide", () => {
    tick();
    flush();
  });

  scroll();
  observeGenes();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  try {
    const n = window.natsel;
    if (n && n.breeder === true && !n.preview) start(window);
  } catch {
    // statistics never break the page
  }
}
