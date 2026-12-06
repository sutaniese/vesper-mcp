import { sourceById, assertSourceEnabled } from "../sources/registry.js";
import { partialProblem } from "../sources/errors.js";
import { redact } from "../config/keys.js";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { Jobs } from "./jobs.js";
import { result, response, type Result, type FileResult } from "./contracts.js";
import {
  search,
  inspect,
  download,
  localCards,
  reference,
} from "./providers.js";
import { python } from "./python.js";
import {
  exportsDir,
  readJson,
  writeJson,
  dataRoot,
  safeName,
} from "./storage.js";
import { validate } from "./validation.js";
import { assertJobActive } from "../jobs/context.js";
let jobs: Jobs | undefined;
const queue = () => (jobs ??= new Jobs());
export const shutdown = () => jobs?.shutdown() || Promise.resolve();
export function localFiles(input: string): string[] {
  if (fs.existsSync(input)) {
    const stat = fs.statSync(input);
    if (stat.isFile()) return [path.resolve(input)];
    const manifest = path.join(input, "download-manifest.json");
    if (fs.existsSync(manifest))
      return readJson<any>(manifest, {}).files.map((f: any) => f.path);
    return fs
      .readdirSync(input, { recursive: true })
      .map((f) => path.join(input, String(f)))
      .filter(
        (f) =>
          fs.statSync(f).isFile() &&
          /\.(?:parquet|pq|csv|jsonl|ndjson|arrow|feather)$/.test(f)
      );
  }
  const directory = exportsDir(reference(input).id);
  const manifest = path.join(directory, "download-manifest.json");
  if (fs.existsSync(manifest))
    return readJson<any>(manifest, {}).files.map((f: any) => f.path);
  throw new Error(
    `Local dataset not found: ${input}. Use vesper_download first.`
  );
}
function pythonOptions(args: any) {
  const {
    path: _path,
    dataset,
    source,
    splits,
    configs,
    output_dir,
    confirm,
    max_bytes,
    ...options
  } = args;
  return options;
}
async function prepare(args: any): Promise<Result> {
  let sources: FileResult[];
  let warnings: string[] = [];
  let id = args.dataset;
  if (fs.existsSync(id)) {
    sources = localFiles(id).map((p) => ({
      path: p,
      rows: null,
      config: "local",
    }));
  } else {
    if (!id.includes("/") && !/^(?:hf|huggingface|kaggle):/.test(id)) {
      const found = await search({ query: id, limit: 1, source: args.source });
      warnings.push(...found.warnings);
      if (!found.results.length)
        throw new Error("No datasets match preparation query");
      id = `${found.results[0].source}:${found.results[0].id}`;
    }
    const fetched = await download({
      ...args,
      dataset: id,
      output_dir: path.join(dataRoot(), "downloads", safeName(id)),
    });
    sources = fetched.files;
    warnings.push(...fetched.warnings);
  }
  if (
    sources.some(
      (f) =>
        f.rows === null &&
        !/\.(?:parquet|csv|jsonl|ndjson|json|pq|feather|arrow)$/.test(f.path)
    )
  )
    throw new Error(
      "Preparation supports tabular files; downloaded non-tabular files require an asset workflow."
    );
  const groups = new Map<string, FileResult[]>();
  for (const file of sources) {
    const key = file.config || "default";
    groups.set(key, [...(groups.get(key) || []), file]);
  }
  if (!sources.length) throw new Error("No data files available to prepare");
  const files: FileResult[] = [];
  const reports: Record<string, unknown> = {};
  const directory = exportsDir(reference(id).id, args.output_dir);
  for (const [config, input] of groups) {
    const output = await python("prepare", {
      paths: input.map((f) => f.path),
      output_dir: path.join(
        directory,
        config.replace(/[^\p{L}\p{N}._-]/gu, "_")
      ),
      ...pythonOptions(args),
    });
    assertJobActive();
    files.push(...output.files.map((f: FileResult) => ({ ...f, config })));
    reports[config] = {
      cleaning: output.cleaning_report,
      splitting: output.split_report,
    };
    warnings.push(...output.warnings);
  }
  const manifest_path = path.join(directory, "prepare-manifest.json");
  const value = result(
    { dataset: id, source_files: sources, reports, manifest_path },
    files,
    warnings,
    "vesper_analyze"
  );
  writeJson(manifest_path, value);
  return value;
}
export async function execute(
  name: string,
  args: Record<string, any>
): Promise<Result> {
  validate(name, args);
  if (name === "vesper_job") {
    if (args.action === "list")
      return result({ jobs: queue().list(args.limit || 20) }, [], [], null);
    if (args.action === "cancel") {
      const job = queue().cancel(args.job_id);
      return {
        ...result({ job }, job.result?.files || [], [], null),
        job_id: job.id,
        state: job.state,
      };
    }
    return queue().status(args.job_id);
  }
  if (name === "vesper_search") {
    const found = await search(args);
    const value = result({ ...found }, [], found.warnings, "vesper_inspect");
    if (found.requires_keys.length) value.requires_key = found.requires_keys[0];
    return value;
  }
  if (name === "vesper_inspect") {
    if (fs.existsSync(args.dataset)) {
      const files = localFiles(args.dataset);
      const output = await python("inspect", {
        paths: files,
        sample: args.sample ?? 5,
      });
      output.num_examples = output.rows;
      output.license = { id: "unknown", category: "unknown" };
      return result(
        output,
        output.files,
        output.warnings || [],
        "vesper_analyze"
      );
    }
    const data = await inspect(args.dataset, args.sample ?? 5, args.source);
    return result(data.card, [], data.warnings, "vesper_download");
  }
  if (
    ["vesper_download", "vesper_prepare"].includes(name) &&
    !fs.existsSync(args.dataset)
  ) {
    const ref = reference(args.dataset, args.source);
    assertSourceEnabled(sourceById(ref.source));
  }
  return queue().create(name, async () => {
    if (name === "vesper_download") {
      const output = await download(args);
      return result(
        { manifest_path: output.manifest_path, card: output.card },
        output.files,
        output.warnings,
        "vesper_clean"
      );
    }
    if (name === "vesper_prepare") return prepare(args);
    const paths = localFiles(args.path);
    const action = name.replace("vesper_", "");
    const output = await python(action, {
      paths,
      ...pythonOptions(args),
      ...(action !== "analyze"
        ? {
            output_dir:
              args.output_dir || path.join(path.dirname(paths[0]), action),
          }
        : {}),
    });
    return result(
      output,
      output.files || [],
      output.warnings || [],
      action === "analyze"
        ? "vesper_clean"
        : action === "clean"
          ? "vesper_split"
          : null
    );
  });
}
const aliases: Record<string, string> = {
  search_datasets: "vesper_search",
  discover_datasets: "vesper_search",
  get_dataset_info: "vesper_inspect",
  download_dataset: "vesper_download",
  vesper_download: "vesper_download",
  analyze_quality: "vesper_analyze",
  quality_analyze: "vesper_analyze",
  prepare_dataset: "vesper_prepare",
  check_job_status: "vesper_job",
  cancel_job: "vesper_job",
};
export async function call(name: string, args: Record<string, any>) {
  if (name === "vesper_search" && "enable_jit" in args) {
    if (typeof args.enable_jit !== "boolean")
      throw new Error("enable_jit must be boolean");
    const { enable_jit, ...rest } = args;
    const value = await execute(name, { ...rest, offline: !enable_jit });
    value.warnings.push("enable_jit is deprecated; use offline.");
    value.status = "partial";
    return response(value);
  }
  if (
    name.startsWith("vesper_") &&
    [
      "vesper_search",
      "vesper_inspect",
      "vesper_download",
      "vesper_analyze",
      "vesper_clean",
      "vesper_split",
      "vesper_prepare",
      "vesper_job",
    ].includes(name)
  )
    try {
      return response(await execute(name, args));
    } catch (error: any) {
      const partial = partialProblem(error);
      if (partial) return response(partial);
      throw error;
    }
  const { validateToolArguments } = await import("../tools/validation.js");
  validateToolArguments(name, args);
  if (name === "custom_clean") {
    const accepted = queue().create("vesper_clean", async () => {
      const { DataCleaner } = await import("../cleaning/cleaner.js");
      const paths = localFiles(args.dataset_id);
      if (paths.length !== 1)
        throw new Error(
          "custom_clean accepts one file; use vesper_clean for a dataset directory."
        );
      const operations = args.operations || [
        { type: "CleanText", params: args.cleaning_options },
      ];
      const output = await new DataCleaner(
        fileURLToPath(new URL("..", import.meta.url))
      ).clean(paths[0], operations);
      return result(
        { report: output.report },
        [
          {
            path: output.output_path!,
            rows: Number(output.report?.output_rows ?? 0),
          },
        ],
        [],
        "vesper_split"
      );
    });
    accepted.warnings.push(
      "custom_clean is deprecated until 1.8; use vesper_clean."
    );
    accepted.status = "partial";
    return response(accepted);
  }
  if (name === "prepare_dataset" && !args.requirements) {
    const config = args.split_config;
    const adapted = {
      dataset: args.query,
      output_dir: args.target_dir || args.output_dir,
      splits: args.splits,
      ...(args.cleaning_options
        ? { _legacy_cleaning_options: args.cleaning_options }
        : {}),
      ...(config
        ? {
            ratios: [
              config.train ?? 0.8,
              config.val ?? 0.1,
              config.test ?? 0.1,
            ],
            seed: config.seed ?? 42,
            stratify_by: config.stratify_by,
          }
        : {}),
    };
    const accepted = queue().create("vesper_prepare", () =>
      prepare(
        Object.fromEntries(
          Object.entries(adapted).filter(([, v]) => v !== undefined)
        )
      )
    );
    accepted.warnings.push(
      "prepare_dataset is deprecated until 1.8; use vesper_prepare."
    );
    accepted.status = "partial";
    return response(accepted);
  }
  const target = aliases[name];
  let transformed: any;
  if (target === "vesper_inspect") transformed = { dataset: args.dataset_id };
  if (target === "vesper_download")
    transformed = {
      dataset: args.dataset_id,
      source: args.source,
      splits: args.splits,
      output_dir: args.target_dir || args.output_dir,
    };
  if (target === "vesper_search")
    transformed = { query: args.query, source: args.source, limit: args.limit };
  if (target === "vesper_analyze" && !args.operation)
    transformed = { path: args.file_path || args.dataset_id };
  if (target === "vesper_job")
    transformed = {
      action: name === "cancel_job" ? "cancel" : "status",
      job_id: args.job_id,
    };
  // Preparation alias keeps old option semantics via the retained handler when needed.
  if (target === "vesper_prepare" && !args.cleaning_options)
    transformed = {
      dataset: args.query,
      output_dir: args.target_dir || args.output_dir,
      splits: args.splits,
      ...(args.split_config
        ? {
            ratios: [
              args.split_config.train ?? 0.8,
              args.split_config.val ?? 0.1,
              args.split_config.test ?? 0.1,
            ],
            seed: args.split_config.seed,
            stratify_by: args.split_config.stratify_by,
          }
        : {}),
    };
  if (transformed) {
    transformed = Object.fromEntries(
      Object.entries(transformed).filter(([, v]) => v !== undefined)
    );
    try {
      const value = await execute(target, transformed);
      value.warnings.unshift(`${name} is deprecated until 1.8; use ${target}.`);
      if (value.status === "succeeded") value.status = "partial";
      return response(value);
    } catch (error: any) {
      if (target !== "vesper_job" || !error.message.includes("Job not found"))
        throw error;
    }
  }
  const legacy = await import("../runtime.js");
  const old = await legacy.executeMcpToolRequest({
    params: { name, arguments: args },
  });
  const text = old.content
    .filter((c: any) => c.type === "text")
    .map((c: any) => c.text)
    .join("\n");
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { legacy_text: text };
  }
  return response({
    ...result(
      data,
      [],
      [
        `${name} is a deprecated compatibility tool. Prefer the eight vesper_* tools.`,
      ],
      target || "vesper_search"
    ),
    ...(old.isError ? { status: "failed" as const, error: text } : {}),
  });
}
