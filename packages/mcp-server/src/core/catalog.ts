import { outputSchema } from "./contracts.js";
const str = { type: "string", minLength: 1 };
const strings = { type: "array", minItems: 1, uniqueItems: true, items: str };
const source = { type: "string", minLength: 1 };
const download = {
  confirm: { type: "boolean" },
  max_bytes: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  dataset: str,
  source,
  splits: strings,
  configs: strings,
  output_dir: str,
};
const text = { text_column: str, label_column: str, language_column: str };
const clean = {
  operations: {
    type: "array",
    minItems: 1,
    uniqueItems: true,
    items: {
      enum: [
        "NormalizeText",
        "DedupNormalized",
        "DropConflictingLabels",
        "RequireScript",
        "RequireLanguage",
        "DropEmpty",
      ],
    },
  },
  ...text,
  script: str,
  script_ratio: { type: "number", minimum: 0, maximum: 1, default: 0.5 },
  lowercase: { type: "boolean", default: true },
  languages: strings,
};
const split = {
  ratios: {
    type: "array",
    minItems: 3,
    maxItems: 3,
    items: { type: "number", minimum: 0, maximum: 1 },
  },
  seed: { type: "integer" },
  stratify_by: { type: ["string", "null"], minLength: 1 },
  group_by: str,
};
function tool(
  name: string,
  description: string,
  properties: object,
  required: string[]
) {
  return {
    name,
    description,
    inputSchema: {
      type: "object" as const,
      additionalProperties: false,
      properties,
      required,
    },
    outputSchema,
  };
}
export function listTools() {
  return {
    tools: [
      tool(
        "vesper_search",
        "Search all enabled source APIs in parallel or the offline index; sources[] narrows providers. Hybrid BM25 + semantic vectors boost task/language/modality. Returns ranked cards, exact sizes when known, licenses and warnings. Use before downloading; no Python needed.",
        {
          query: str,
          limit: { type: "integer", minimum: 1, maximum: 50 },
          source,
          sources: strings,
          task: str,
          languages: strings,
          modality: {
            enum: ["text", "audio", "image", "video", "tabular", "unknown"],
          },
          offline: { type: "boolean" },
        },
        ["query"]
      ),
      tool(
        "vesper_inspect",
        "Inspect a dataset ID or local file: card, all configs/splits, real counts, columns, license and sample rows. Returns null/approximate when unavailable. Use instead of exploratory pandas code.",
        {
          dataset: str,
          source,
          sample: { type: "integer", minimum: 0, maximum: 10 },
        },
        ["dataset"]
      ),
      tool(
        "vesper_download",
        "Download all configs/splits/shards (or select configs/splits), resume and verify sizes. Returns job_id immediately; vesper_job returns every file/count under ~/.vesper/exports. Zenodo/CKAN >500 MiB need confirm:true or max_bytes; CKAN selects one data format.",
        download,
        ["dataset"]
      ),
      tool(
        "vesper_analyze",
        "Compute actual missing/duplicate counts, class balance, text lengths, language mix and label-noise hints. Returns a job_id then measured stats and warnings; use instead of writing profiling Python.",
        { path: str, ...text },
        ["path"]
      ),
      tool(
        "vesper_clean",
        "Clean text with NFC/entities/whitespace, case-insensitive dedup, conflicts, script-ratio/language filters or empty removal. Default NormalizeText,DropEmpty,DedupNormalized. Returns job_id, output/count and per-operation report; replaces cleaning Python.",
        { path: str, ...clean, output_dir: str },
        ["path"]
      ),
      tool(
        "vesper_split",
        "Write seeded train/val/test Parquet (default .8/.1/.1), label-stratified and optionally group-aware. Verifies row/group/case-insensitive text overlap; reports actual ratios/warnings. Returns job_id then all paths/counts; replaces splitting Python.",
        {
          path: str,
          ...split,
          text_column: str,
          lowercase: { type: "boolean", default: true },
          output_dir: str,
        },
        ["path"]
      ),
      tool(
        "vesper_prepare",
        "Download+clean+split in one job instead of custom pandas/polars. All configs/splits by default; cleaning and splitting options match their tools. Returns job_id then manifest, paths, per-split counts and reports. Local paths also accepted.",
        { ...download, ...clean, ...split },
        ["dataset"]
      ),
      tool(
        "vesper_job",
        "Status, cancel or list jobs. Never waits behind heavy work. Reports queued/running or succeeded/partial/failed/cancelled, files/counts and warnings. Cancel kills Python; interrupted jobs fail on restart.",
        {
          action: { enum: ["status", "cancel", "list"] },
          job_id: str,
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        ["action"]
      ),
    ],
  };
}
