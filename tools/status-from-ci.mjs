#!/usr/bin/env node
/* Builds status.json from what this CI run measured: the test count and coverage the suite
   printed, and the load test's own numbers. Nothing here is typed by hand, and a run with a
   failing test or a failed load test writes nothing.

   Run: node tools/status-from-ci.mjs --tests-log=/tmp/tests.log --load=/tmp/load.json --out=status.json */
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const TESTS_LOG = arg("tests-log", "/tmp/tests.log");
const LOAD_FILE = arg("load", "/tmp/load.json");
const OUT = arg("out", "status.json");

const log = await readFile(TESTS_LOG, "utf8");
const count = (label) => {
  const m = log.match(new RegExp(`^# ${label} (\\d+)$`, "m"));
  return m ? Number(m[1]) : null;
};
const tests = count("tests");
const failed = count("fail");
if (tests == null) { console.error("the test log has no '# tests' line, so there is no number to publish"); process.exit(1); }
if (failed !== 0) { console.error(`the run has ${failed} failing tests, so no status file is written`); process.exit(1); }

// The coverage table ends with an "all files" row: line %, branch %, funcs %.
const allFiles = log.split("\n").find((l) => /^#\s*all files\b/.test(l));
if (!allFiles) { console.error("the test log has no coverage row, so there is no coverage to publish"); process.exit(1); }
const cells = allFiles.split("|").map((c) => c.trim()).filter(Boolean);
const [lines, branches, funcs] = cells.slice(1, 4).map(Number);
if (![lines, branches, funcs].every((n) => Number.isFinite(n))) {
  console.error(`could not read the coverage row: ${allFiles}`);
  process.exit(1);
}

const load = JSON.parse(await readFile(LOAD_FILE, "utf8"));
if (!load || typeof load.p95Ms !== "number" || load.failures) {
  console.error("the load test did not produce a clean p95");
  process.exit(1);
}

const sha = process.env.TARGET_SHA || process.env.GITHUB_SHA || execFileSync("git", ["rev-parse", "HEAD"]).toString().trim();
const runId = process.env.GITHUB_RUN_ID;
const repo = process.env.GITHUB_REPOSITORY;

const status = {
  project: "security-incident-desk",
  commit: sha,
  runUrl: runId && repo ? `https://github.com/${repo}/actions/runs/${runId}` : null,
  generated_at: new Date().toISOString(),
  tests: { total: tests },
  coverage: { lines, branches, functions: funcs },
  load: {
    p95Ms: load.p95Ms,
    p50Ms: load.p50Ms,
    p99Ms: load.p99Ms,
    requests: load.requests,
    concurrency: load.concurrency,
    target: load.target,
    at: load.at
  }
};

await writeFile(OUT, JSON.stringify(status, null, 2) + "\n");
console.log(`status.json written for ${sha.slice(0, 7)}: ${tests} tests, ${lines}% lines, p95 ${load.p95Ms} ms`);
