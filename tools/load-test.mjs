#!/usr/bin/env node
/* Measures the live deployment from where CI runs and prints one JSON object.
   The status workflow feeds the p95 into status.json, so the number on the portfolio card is a
   measurement of the deployed app, not a figure typed into a file.

   Run: node tools/load-test.mjs https://hares-incident-desk.vercel.app [--requests=200] [--concurrency=8]
   Exit 1 when a request fails, so a broken deployment never publishes a status file. */
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.slice(name.length + 3)) : fallback;
};
const BASE = (argv.find((a) => !a.startsWith("--")) || process.env.HARES_BASE_URL || "").replace(/\/$/, "");
const REQUESTS = flag("requests", 200);
const CONCURRENCY = flag("concurrency", 8);
const EMAIL = process.env.DEMO_EMAIL || "layla@hares.app";
const PASSWORD = process.env.DEMO_PASSWORD || "Hares-demo-2026";

if (!BASE) {
  console.error("no base url: pass it as the first argument or set HARES_BASE_URL");
  process.exit(2);
}

const percentile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

async function main() {
  const login = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD })
  });
  if (!login.ok) {
    console.error(`login failed with ${login.status}`);
    process.exit(1);
  }
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];

  const paths = Array.from({ length: REQUESTS }, (_, i) => (i % 4 === 3 ? "/api/dashboard" : "/api/incidents?limit=50"));
  // One warm request per endpoint so a cold start does not land in the sample.
  for (const p of ["/api/incidents?limit=50", "/api/dashboard"]) {
    const r = await fetch(BASE + p, { headers: { cookie } });
    await r.arrayBuffer();
  }

  const latencies = [];
  const statuses = {};
  let next = 0;
  async function worker() {
    while (next < paths.length) {
      const p = paths[next++];
      const started = Date.now();
      try {
        const r = await fetch(BASE + p, { headers: { cookie } });
        statuses[r.status] = (statuses[r.status] || 0) + 1;
        await r.arrayBuffer();
      } catch (e) {
        statuses.error = (statuses.error || 0) + 1;
      }
      latencies.push(Date.now() - started);
    }
  }

  const wallStart = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const wallMs = Date.now() - wallStart;
  const sorted = latencies.slice().sort((a, b) => a - b);
  const failures = Object.entries(statuses).filter(([code]) => code !== "200").reduce((n, [, c]) => n + c, 0);

  console.log(JSON.stringify({
    target: BASE,
    at: new Date().toISOString(),
    requests: sorted.length,
    concurrency: CONCURRENCY,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs: sorted[sorted.length - 1],
    requestsPerSecond: Math.round((sorted.length / (wallMs / 1000)) * 10) / 10,
    statuses,
    failures
  }, null, 2));

  if (failures > 0) {
    console.error(`${failures} of ${sorted.length} requests did not answer 200`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
