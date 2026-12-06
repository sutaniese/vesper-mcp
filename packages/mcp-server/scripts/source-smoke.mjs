import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = path.resolve("build");
const { allSources, sourceStatus } = await import(
  pathToFileURL(path.join(root, "sources/registry.js")).href
);
const { withDeadline } = await import(
  pathToFileURL(path.join(root, "jobs/context.js")).href
);
const { redact } = await import(
  pathToFileURL(path.join(root, "config/keys.js")).href
);
const requested = process.argv[2];
const sources = allSources().filter(
  (s) =>
    !requested ||
    s.id === requested ||
    (requested === "hf" && s.id === "huggingface")
);
if (!sources.length) throw new Error("Unknown source ID");
const checks = [];
for (const source of sources) {
  const config = sourceStatus(source);
  if (!config.enabled) {
    checks.push({
      source: source.id,
      status: "skipped_missing_key",
      keys: config.missing_keys,
    });
    continue;
  }
  try {
    const value = await withDeadline(
      async () => {
        await source.ping();
        const rows = await source.search("iris dataset", { limit: 1 });
        if (!rows.length)
          return { search_results: 0, inspect: "skipped_no_results" };
        const card = await source.inspect(rows[0].id, { sample: 0 });
        for (const field of [
          "id",
          "source",
          "title",
          "description",
          "task",
          "languages",
          "modality",
          "license",
          "rows",
          "approximate",
          "splits",
          "size",
          "url",
          "requires_key",
          "gated",
        ])
          if (!(field in card)) throw new Error(`Contract missing ${field}`);
        return { search_results: rows.length, inspected: card.id };
      },
      Number(process.env.VESPER_SMOKE_TIMEOUT_MS) || 15000
    );
    checks.push({ source: source.id, status: "passed", ...value });
  } catch (error) {
    const message = redact(error.message);
    const skipped =
      /fetch failed|timed?\s*out|ENOTFOUND|ECONN|network|HTTP (401|403|429|503)|requires a key|gated dataset/i.test(
        message
      );
    checks.push({
      source: source.id,
      status: skipped ? "skipped_network_or_access" : "failed",
      error: message,
    });
  }
}
const report = {
  mode: "live",
  checks,
  passed: checks.filter((c) => c.status === "passed").length,
  failed: checks.filter((c) => c.status === "failed").length,
  skipped: checks.filter((c) => c.status.startsWith("skipped")).length,
};
const output =
  process.env.VESPER_SOURCE_SMOKE_OUTPUT ||
  path.resolve("artifacts/source-smoke-1.7.0.json");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.failed) process.exitCode = 1;
