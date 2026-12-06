import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { DownloadLimitError } from "../sources/errors.js";
import { pipeline } from "node:stream/promises";
import { categorizeLicense } from "../metadata/license.js";
import { assertJobActive, jobSignal } from "../jobs/context.js";
import {
  dataRoot,
  readJson,
  writeJson,
  exportsDir,
  safeName,
} from "./storage.js";
import { python } from "./python.js";
import type { FileResult } from "./contracts.js";
export interface Card {
  id: string;
  source: string;
  title: string;
  description: string;
  license: ReturnType<typeof categorizeLicense>;
  num_examples: number | null;
  approximate: boolean;
  updated_at?: string;
  downloads?: number;
  languages?: string[];
  splits?: any[];
  configs?: string[];
  columns?: any;
  sample_rows?: any[];
  card?: any;
  score?: number;
  tags?: string[];
  task?: string;
  modality?: string;
  gated?: boolean;
}
import {
  hfBase,
  hfData,
  kaggleBase,
  getJson,
  authHeaders as tokenHeaders,
} from "../sources/http.js";
export { hfBase, hfData, kaggleBase, getJson } from "../sources/http.js";
const indexPath = () => path.join(dataRoot(), "index.json");
export function localCards(): Card[] {
  return readJson<Card[]>(indexPath(), []);
}
export function cacheCard(card: Card) {
  assertJobActive();
  const previous = localCards();
  const old = previous.find(
    (c) => c.id === card.id && c.source === card.source
  );
  if (
    old &&
    card.num_examples === null &&
    old.num_examples !== null &&
    (!card.updated_at || card.updated_at === old.updated_at)
  ) {
    card = {
      ...card,
      num_examples: old.num_examples,
      approximate: false,
      splits: old.splits,
      configs: old.configs,
    };
  }
  const all = previous.filter(
    (c) => !(c.id === card.id && c.source === card.source)
  );
  all.push(card);
  writeJson(indexPath(), all);
}

export function fromHF(raw: any): Card {
  const card = raw.cardData || {};
  const configs = Array.isArray(card.dataset_info)
    ? card.dataset_info
    : [card.dataset_info];
  const info =
    configs.find((c: any) => c?.config_name === "default") ||
    configs.find(Boolean);
  const splits = (info?.splits || []).map((s: any) => ({
    config: info.config_name || "default",
    split: s.name,
    num_examples: typeof s.num_examples === "number" ? s.num_examples : null,
  }));
  const known =
    splits.length > 0 && splits.every((s: any) => s.num_examples !== null);
  return {
    id: raw.id || raw._id,
    source: "huggingface",
    title: raw.id || raw._id,
    description: raw.description || card.pretty_name || "",
    license: categorizeLicense(
      card.license ||
        raw.tags?.find((t: string) => t.startsWith("license:"))?.slice(8)
    ),
    num_examples: known
      ? splits.reduce((n: number, s: any) => n + s.num_examples, 0)
      : null,
    approximate: !known,
    updated_at: raw.lastModified || raw.last_modified,
    downloads: raw.downloads || 0,
    languages: [
      ...new Set([
        ...(Array.isArray(card.language)
          ? card.language
          : card.language
            ? [card.language]
            : []),
        ...(raw.tags || [])
          .filter((t: string) => t.startsWith("language:"))
          .map((t: string) => t.slice(9)),
      ]),
    ],
    tags: [
      ...new Set([
        ...(raw.tags || []),
        ...[card.task_ids, raw.task_ids]
          .flatMap((v) => (Array.isArray(v) ? v : v ? [v] : []))
          .map((t: string) => "task_ids:" + t),
      ]),
    ],
    task:
      (raw.tags || [])
        .find((t: string) => t.startsWith("task_categories:"))
        ?.slice(16) ||
      (Array.isArray(card.task_categories)
        ? card.task_categories[0]
        : card.task_categories) ||
      "unknown",
    modality: (raw.tags || []).some((t: string) => /audio|speech/.test(t))
      ? "audio"
      : (raw.tags || []).some((t: string) => /image|vision/.test(t))
        ? "image"
        : "text",
    gated: !!raw.gated,
    splits,
    configs: configs
      .filter(Boolean)
      .map((c: any) => c.config_name || "default"),
    card,
  };
}
export function fromKaggle(raw: any): Card {
  return {
    id: raw.ref || `${raw.ownerRef}/${raw.slug}`,
    source: "kaggle",
    title: raw.title || raw.ref,
    description: raw.subtitle || raw.description || "",
    license: categorizeLicense(raw.licenseName || raw.licenses?.[0]?.name),
    num_examples: typeof raw.numRows === "number" ? raw.numRows : null,
    approximate: typeof raw.numRows !== "number",
    updated_at: raw.lastUpdated,
    downloads: raw.downloadCount || 0,
  };
}
const searchWords = (query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(
      (w) =>
        w &&
        ![
          "find",
          "dataset",
          "datasets",
          "data",
          "for",
          "the",
          "a",
          "an",
          "with",
          "and",
          "please",
        ].includes(w)
    );
export function rank(cards: Card[], query: string, limit: number): Card[] {
  const words = searchWords(query),
    negative = words.filter((w) => w.startsWith("-")).map((w) => w.slice(1)),
    positive = words.filter((w) => !w.startsWith("-"));
  return cards
    .filter(
      (c) =>
        !negative.some((w) =>
          `${c.id} ${c.title} ${c.description}`.toLowerCase().includes(w)
        )
    )
    .map((c) => {
      const text =
        `${c.id} ${c.title} ${c.description} ${c.languages?.join(" ") || ""}`.toLowerCase();
      const relevance =
        positive.filter((w) => text.includes(w)).length /
        Math.max(1, positive.length);
      const clarity = c.license.category === "unknown" ? 0 : 0.15;
      const realSize =
        c.num_examples !== null
          ? Math.min(0.05, Math.log10(c.num_examples + 1) / 150)
          : 0;
      const age = c.updated_at
        ? Math.max(0, Date.now() - Date.parse(c.updated_at))
        : Infinity;
      const recency = Number.isFinite(age)
        ? 0.05 / (1 + age / (365 * 86400000))
        : 0;
      return { ...c, score: relevance + clarity + realSize + recency };
    })
    .filter(
      (c) =>
        positive.length === 0 ||
        positive.some((w) =>
          `${c.id} ${c.title} ${c.description} ${c.languages?.join(" ")}`
            .toLowerCase()
            .includes(w)
        )
    )
    .sort((a, b) => b.score! - a.score! || a.id.localeCompare(b.id))
    .slice(0, limit);
}
export async function search(
  args: any
): Promise<{ results: Card[]; warnings: string[] }> {
  let cards = localCards();
  const warnings: string[] = [];
  if (!args.offline && args.source !== "local") {
    const sources =
      args.source && args.source !== "auto"
        ? [args.source]
        : ["huggingface", "kaggle"];
    const responses = await Promise.allSettled(
      sources.map(async (source: string) => {
        const limit = Math.min(100, (args.limit || 10) * 3);
        const fetchQuery = async (query: string) => {
          const raw =
            source === "huggingface"
              ? await getJson(
                  `${hfBase()}/api/datasets?search=${encodeURIComponent(query)}&limit=${limit}&full=true`
                )
              : await getJson(
                  `${kaggleBase()}/datasets/list?search=${encodeURIComponent(query)}&pageSize=${limit}`
                );
          return (Array.isArray(raw) ? raw : raw.datasets || []).map(
            source === "huggingface" ? fromHF : fromKaggle
          ) as Card[];
        };
        let found = await fetchQuery(args.query);
        // Hub name search is literal on many providers. Fall back to useful query terms
        // when a natural-language sentence yields no candidates, then rank the union.
        if (!found.length) {
          const terms = [
            ...new Set(
              searchWords(args.query).filter((w) => !w.startsWith("-"))
            ),
          ].slice(0, 3);
          if (terms.length > 1) {
            const fallback = await Promise.allSettled(terms.map(fetchQuery));
            for (const item of fallback)
              if (item.status === "fulfilled") found.push(...item.value);
          }
        }
        return [...new Map(found.map((card) => [card.id, card])).values()];
      })
    );
    for (let i = 0; i < responses.length; i++) {
      const r = responses[i];
      if (r.status === "fulfilled") {
        for (const c of r.value) {
          cacheCard(c);
          cards = cards.filter(
            (x) => !(x.id === c.id && x.source === c.source)
          );
          cards.push(c);
        }
      } else
        warnings.push(
          `${sources[i]} unavailable: ${r.reason.message}. Used the local index where possible.`
        );
    }
  }
  if (args.source && !["auto", "local"].includes(args.source))
    cards = cards.filter((c) => c.source === args.source);
  return { results: rank(cards, args.query, args.limit || 10), warnings };
}
export function reference(
  value: string,
  source?: string
): { id: string; source: string } {
  const match = value.match(/^(hf|huggingface|kaggle):(.+)$/);
  return {
    id: match ? match[2] : value,
    source:
      source && source !== "auto"
        ? source
        : match
          ? match[1] === "hf"
            ? "huggingface"
            : match[1]
          : "huggingface",
  };
}
export async function inspect(
  id: string,
  sample = 5
): Promise<{ card: Card; warnings: string[] }> {
  const ref = reference(id);
  const warnings: string[] = [];
  if (ref.source === "kaggle") {
    const raw = await getJson(`${kaggleBase()}/datasets/view/${ref.id}`);
    const card = fromKaggle(raw);
    card.card = raw;
    cacheCard(card);
    return { card, warnings };
  }
  let card: Card;
  try {
    card = fromHF(await getJson(`${hfBase()}/api/datasets/${ref.id}`));
  } catch (error: any) {
    const cached = localCards().find(
      (c) => c.id === ref.id && c.source === ref.source
    );
    if (!cached) throw error;
    return {
      card: cached,
      warnings: [
        `Live card unavailable: ${error.message}; returned cached metadata.`,
      ],
    };
  }
  try {
    const size = await getJson(
      `${hfData()}/size?dataset=${encodeURIComponent(ref.id)}`
    );
    const splits = size.size?.splits || [];
    card.splits = splits.map((s: any) => ({
      config: s.config,
      split: s.split,
      num_examples: typeof s.num_rows === "number" ? s.num_rows : null,
    }));
    card.configs = [...new Set<string>(splits.map((s: any) => s.config))];
    card.num_examples =
      splits.length && splits.every((s: any) => typeof s.num_rows === "number")
        ? splits.reduce((n: number, s: any) => n + s.num_rows, 0)
        : null;
    card.approximate = card.num_examples === null;
    if (card.configs.length > 1)
      warnings.push(
        "Row count sums all configs; configs may contain alternative versions of the same examples."
      );
    const first = card.splits![0];
    if (first) {
      const rows = await getJson(
        `${hfData()}/rows?dataset=${encodeURIComponent(ref.id)}&config=${encodeURIComponent(first.config)}&split=${encodeURIComponent(first.split)}&offset=0&length=${Math.max(1, sample)}`
      );
      card.columns = rows.features || [];
      card.sample_rows = sample
        ? (rows.rows || []).slice(0, sample).map((r: any) => r.row)
        : [];
    }
  } catch (error: any) {
    warnings.push(
      `Live split/column/sample metadata incomplete: ${error.message}`
    );
  }
  card.columns ??= null;
  card.sample_rows ??= [];
  if (card.approximate)
    warnings.push(
      "Exact num_examples unavailable; num_examples=null and approximate=true."
    );
  cacheCard(card);
  return { card, warnings };
}
export async function downloadFile(
  url: string,
  target: string,
  expected?: number,
  externalSignal?: AbortSignal,
  maxBytes?: number
): Promise<void> {
  assertJobActive();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (
    fs.existsSync(target) &&
    expected !== undefined &&
    fs.statSync(target).size === expected
  )
    return;
  const partial = target + ".part";
  let offset = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
  if (expected !== undefined && offset > expected) {
    fs.truncateSync(partial, 0);
    offset = 0;
  }
  if (maxBytes !== undefined && offset > maxBytes)
    throw new DownloadLimitError(maxBytes, offset);
  const headers = tokenHeaders(url);
  if (offset) headers.Range = `bytes=${offset}-`;
  const signal = AbortSignal.any([
    AbortSignal.timeout(600_000),
    ...(jobSignal() ? [jobSignal()!] : []),
    ...(externalSignal ? [externalSignal] : []),
  ]);
  const response = await fetch(url, { headers, signal });
  if (
    response.status === 416 &&
    expected !== undefined &&
    offset === expected
  ) {
    fs.renameSync(partial, target);
    return;
  }
  if (!response.ok || !response.body)
    throw new Error(`Download HTTP ${response.status}: ${new URL(url).host}`);
  if (response.status === 206) {
    const range = response.headers.get("content-range") || "";
    if (!range.startsWith(`bytes ${offset}-`))
      throw new Error("Invalid resume Content-Range");
  } else offset = 0;
  const length = response.headers.get("content-length");
  const total = expected ?? (length ? offset + Number(length) : undefined);
  if (maxBytes !== undefined && total !== undefined && total > maxBytes) {
    await response.body.cancel();
    throw new DownloadLimitError(maxBytes, total);
  }
  let received = offset;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (maxBytes !== undefined && received > maxBytes)
        callback(new DownloadLimitError(maxBytes, received));
      else callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as any),
    limiter,
    fs.createWriteStream(partial, { flags: offset ? "a" : "w" }),
    { signal }
  );
  assertJobActive();
  if (total !== undefined && fs.statSync(partial).size !== total)
    throw new Error(
      `Size verification failed for ${target}: expected ${total}, got ${fs.statSync(partial).size}`
    );
  fs.renameSync(partial, target);
}
export async function download(args: any): Promise<{
  files: FileResult[];
  warnings: string[];
  manifest_path: string;
  card?: Card;
}> {
  const ref = reference(args.dataset, args.source);
  const directory = exportsDir(ref.id, args.output_dir);
  fs.mkdirSync(directory, { recursive: true });
  if (ref.source === "kaggle") {
    if (args.splits || args.configs)
      throw new Error("Kaggle does not support HF splits/configs selection");
    const { downloadKaggle } = await import("./kaggle.js");
    return downloadKaggle(ref.id, directory);
  }
  let raw: any;
  try {
    raw = await getJson(
      `${hfData()}/parquet?dataset=${encodeURIComponent(ref.id)}`
    );
  } catch (error: any) {
    if (!/HTTP (404|5\d\d)/.test(error.message)) throw error;
    raw = { parquet_files: [] };
  }
  const available = raw.parquet_files || [];
  if (!available.length) {
    console.error(
      "[Vesper] Parquet API unavailable; installing/loading the Datasets fallback only for this download."
    );
    const fallback = await python("hf_download", {
      repo_id: ref.id,
      output_dir: directory,
      ...(args.splits ? { splits: args.splits } : {}),
      ...(args.configs ? { configs: args.configs } : {}),
    });
    const manifest_path = path.join(directory, "download-manifest.json");
    writeJson(manifest_path, fallback);
    return {
      files: fallback.files,
      warnings: fallback.warnings || [],
      manifest_path,
    };
  }
  for (const [key, selected] of [
    ["split", args.splits],
    ["config", args.configs],
  ] as const) {
    if (selected) {
      const known = new Set(available.map((x: any) => x[key]));
      const missing = selected.filter((x: string) => !known.has(x));
      if (missing.length)
        throw new Error(
          `Unknown ${key}(s): ${missing.join(", ")}; available: ${[...known].join(", ")}`
        );
    }
  }
  const selected = available.filter(
    (f: any) =>
      (!args.splits || args.splits.includes(f.split)) &&
      (!args.configs || args.configs.includes(f.config))
  );
  if (!selected.length)
    throw new Error("No files match the requested configs/splits");
  const files: FileResult[] = [];
  const warnings: string[] = [];
  for (const f of selected) {
    const target = path.join(
      directory,
      safeName(f.config),
      safeName(f.split),
      safeName(
        f.filename || new URL(f.url).pathname.split("/").pop() || "data.parquet"
      )
    );
    console.error(
      `[Vesper] Downloading ${f.config}/${f.split}/${path.basename(target)} (resume and size verification enabled)`
    );
    let last: any;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await downloadFile(
          f.url,
          target,
          typeof f.size === "number" ? f.size : undefined
        );
        last = null;
        break;
      } catch (error) {
        last = error;
        assertJobActive();
      }
    }
    if (last) throw last;
    const info = await python("inspect", { path: target, sample: 0 });
    files.push({
      path: target,
      rows: info.rows,
      split: f.split,
      config: f.config,
      bytes: fs.statSync(target).size,
    });
  }
  if (raw.partial || raw.pending?.length || raw.failed?.length)
    warnings.push(
      "HF reports partial/pending/failed conversions; available Parquet files were downloaded, but the repository is incomplete."
    );
  let card = localCards().find(
    (c) => c.id === ref.id && c.source === ref.source
  );
  if (!card) {
    try {
      card = (await inspect(args.dataset, 0)).card;
    } catch (error: any) {
      warnings.push(`Dataset card unavailable: ${error.message}`);
    }
  }
  if (card && !args.splits && !args.configs) {
    card.num_examples = files.reduce((n, f) => n + (f.rows || 0), 0);
    card.approximate = false;
    cacheCard(card);
  }
  const manifest_path = path.join(directory, "download-manifest.json");
  writeJson(manifest_path, {
    dataset: ref.id,
    source: ref.source,
    files,
    warnings,
    selection: { splits: args.splits || null, configs: args.configs || null },
  });
  return { files, warnings, manifest_path, card };
}
