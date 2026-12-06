import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { sourceFixture, searchCases } from "./source-fixture.mjs";
const entry = process.env.VESPER_SERVER_ENTRY || path.resolve("build/index.js");
const require = createRequire(entry);
const common = require(
  path.resolve(path.dirname(entry), "../scripts/runtime-common.cjs")
);
const python = process.env.VESPER_PYTHON || common.resolvePython().command;
const live = process.argv.includes("--live");
const neural = process.argv.includes("--neural");
const fixture = live
  ? undefined
  : await sourceFixture(python, { searchEval: true });
const prior = {};
const env = {
  ...fixture?.env,
  ...(neural ? { VESPER_EMBEDDINGS: "transformer" } : {}),
  VESPER_DATA_ROOT:
    process.env.VESPER_SEARCH_EVAL_ROOT ||
    fs.mkdtempSync(path.join(os.tmpdir(), "vesper-search-eval-")),
};
for (const [k, v] of Object.entries(env)) {
  prior[k] = process.env[k];
  process.env[k] = v;
}
const { search } = await import(
  pathToFileURL(path.resolve(path.dirname(entry), "core/providers.js")).href
);
const started = performance.now(),
  cases = [];
try {
  for (const item of searchCases) {
    const begin = performance.now();
    try {
      const value = await search({
        query: item.query,
        sources: ["huggingface", "openml"],
        limit: 5,
      });
      const ids = value.results.map((r) => r.id),
        passed = item.expected.every((id) => ids.includes(id));
      cases.push({
        ...item,
        top5: ids,
        status: passed
          ? "passed"
          : live && !value.results.length
            ? "skipped_network_or_access"
            : "failed",
        ms: Math.round(performance.now() - begin),
        embedding_backend: value.embedding_backend,
        warnings: value.warnings,
      });
      console.log(
        `${cases.at(-1).status.toUpperCase()} ${item.query}: ${ids.join(", ")}`
      );
    } catch (error) {
      cases.push({
        ...item,
        status: live ? "skipped_network_or_access" : "failed",
        error: error.message,
        ms: Math.round(performance.now() - begin),
      });
    }
  }
} finally {
  await fixture?.close();
  for (const [k, v] of Object.entries(prior))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
}
const report = {
  mode: live
    ? "live"
    : "HTTP fixtures with representative dataset cards (not a live relevance certification)",
  ranker:
    "BM25 + multilingual semantic vectors + task/language/modality boosts",
  requested_embeddings: neural
    ? "transformer"
    : process.env.VESPER_EMBEDDINGS || "local fixture / transformer live",
  total: cases.length,
  passed: cases.filter((c) => c.status === "passed").length,
  failed: cases.filter((c) => c.status === "failed").length,
  skipped: cases.filter((c) => c.status.startsWith("skipped")).length,
  total_ms: Math.round(performance.now() - started),
  cases,
};
const output =
  process.env.VESPER_SEARCH_EVAL_OUTPUT ||
  path.resolve("artifacts/search-eval-1.7.0.json");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.failed) process.exitCode = 1;
