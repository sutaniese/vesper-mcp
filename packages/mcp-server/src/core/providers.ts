import path from "node:path";
import type { Dataset, Source, Filters } from "../sources/types.js";
import {
  allSources,
  sourceById,
  assertSourceEnabled,
  sourceStatus,
} from "../sources/registry.js";
import { matchesPaperQuery } from "../sources/papers.js";
import { dataset } from "../sources/normalize.js";
import {
  hybridRank,
  rankHybrid,
  queryIntent,
  embeddingBudgetMs,
} from "../search/hybrid.js";
import { withDeadline } from "../jobs/context.js";
import { SourceProblem, partialProblem } from "../sources/errors.js";
import { redact } from "../config/keys.js";
import { dataRoot, writeJson, exportsDir } from "./storage.js";
import * as hub from "./hub.js";
export {
  localCards,
  cacheCard,
  downloadFile,
  hfBase,
  hfData,
  kaggleBase,
  getJson,
} from "./hub.js";
export function rank(cards: any[], query: string, limit: number) {
  return rankHybrid(
    cards.map((c) => dataset(c.source, c.id, c)),
    query,
    limit
  );
}
export function reference(
  value: string,
  source?: string
): { id: string; source: string } {
  if (source && source !== "auto" && source !== "local") {
    const normalized = sourceById(source).id;
    return {
      id: value.replace(
        new RegExp(
          `^(?:${normalized}|${normalized === "huggingface" ? "hf" : normalized}):`
        ),
        ""
      ),
      source: normalized,
    };
  }
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value),
      p = url.pathname;
    if (url.hostname === "huggingface.co" && p.startsWith("/datasets/"))
      return {
        id: p.slice(10).split("/").slice(0, 2).join("/"),
        source: "huggingface",
      };
    if (url.hostname.endsWith("kaggle.com") && p.startsWith("/datasets/"))
      return {
        id: p.slice(10).split("/").slice(0, 2).join("/"),
        source: "kaggle",
      };
    if (url.hostname === "github.com")
      return {
        id: p.slice(1).split("/").slice(0, 2).join("/"),
        source: "github",
      };
    if (url.hostname === "zenodo.org" && /\/records?\/\d+/.test(p))
      return { id: p.split("/").filter(Boolean).pop()!, source: "zenodo" };
    if (url.hostname === "arxiv.org" && p.startsWith("/abs/"))
      return { id: p.slice(5), source: "arxiv" };
    if (url.hostname === "doi.org" && p.startsWith("/10.5061/"))
      return { id: p.slice(1), source: "dryad" };
    return { id: value, source: "web" };
  }
  const match = value.match(/^([a-z][a-z-]*):(.+)$/i);
  if (match) return { id: match[2], source: sourceById(match[1]).id };
  return { id: value, source: "huggingface" };
}
function mergedIndex(cards: Dataset[]) {
  const previous = hub.localCards();
  const merged = new Map(previous.map((c) => [c.source + ":" + c.id, c]));
  for (const card of cards) merged.set(card.source + ":" + card.id, card);
  writeJson(path.join(dataRoot(), "index.json"), [...merged.values()]);
}
function unique(cards: Dataset[]) {
  const seen = new Map<string, Dataset>();
  for (const card of cards) {
    let key = card.source + ":" + card.id;
    const doi = (card as any).doi || card.card?.doi;
    if (doi)
      key = "doi:" + doi.toLowerCase().replace(/^https?:\/\/doi.org\//, "");
    else if (card.url) {
      try {
        const url = new URL(card.url);
        url.hash = "";
        for (const k of [...url.searchParams.keys()])
          if (k.startsWith("utm_")) url.searchParams.delete(k);
        key =
          url.hostname.replace(/^www\./, "") +
          url.pathname.replace(/\/$/, "") +
          url.search;
      } catch {}
    }
    if (!seen.has(key)) seen.set(key, card);
    else {
      const old = seen.get(key)!;
      (old as any).alternate_sources = [
        ...((old as any).alternate_sources || []),
        { source: card.source, id: card.id },
      ];
    }
  }
  return [...seen.values()];
}
export function collapseRepositoryCopies(cards: Dataset[]) {
  const buckets = new Map<string, Dataset[]>();
  const output: Dataset[] = [];
  for (const card of [...cards].sort(
    (a, b) => (b.downloads || 0) - (a.downloads || 0)
  )) {
    if (!["huggingface", "github"].includes(card.source)) {
      output.push(card);
      continue;
    }
    const leaf = card.id
      .split("/")
      .pop()!
      .normalize("NFC")
      .toLowerCase()
      .replace(/[-_.\s]+/g, "");
    const key = card.source + ":" + leaf;
    const group = buckets.get(key) || [];
    const compatible = (a: Dataset, b: Dataset) =>
      (a.task === "unknown" || b.task === "unknown" || a.task === b.task) &&
      (a.modality === "unknown" ||
        b.modality === "unknown" ||
        a.modality === b.modality) &&
      (!a.languages.length ||
        !b.languages.length ||
        a.languages.includes("multilingual") ||
        b.languages.includes("multilingual") ||
        a.languages.some((l) => b.languages.includes(l)));
    const kept = group.find((c) => compatible(c, card));
    if (kept)
      (kept as any).alternate_sources = [
        ...((kept as any).alternate_sources || []),
        { source: card.source, id: card.id },
      ];
    else {
      const clone = { ...card };
      group.push(clone);
      buckets.set(key, group);
      output.push(clone);
    }
  }
  return output;
}
export async function search(args: any) {
  const began = performance.now();
  const requested: string[] | undefined = args.sources?.length
    ? args.sources
    : args.source && !["auto", "local"].includes(args.source)
      ? [args.source]
      : undefined;
  const chosen = requested ? requested.map(sourceById) : allSources();
  const warnings: string[] = [];
  const requires_keys: any[] = [];
  const statuses: any[] = [];
  let cards = hub
    .localCards()
    .map((c) => dataset(c.source, c.id, c))
    .filter((c) => !requested || chosen.some((s) => s.id === c.source))
    .filter(
      (c) =>
        c.source !== "semantic-scholar" ||
        ((args.offline || args.source === "local") &&
          matchesPaperQuery(c, args.query))
    );
  const intent = queryIntent(args.query);
  if (!args.offline && args.source !== "local") {
    const responses = await Promise.all(
      chosen.map(async (source) => {
        const status = sourceStatus(source);
        if (!status.enabled) {
          statuses.push({ ...status, status: "disabled" });
          if (requested) {
            try {
              assertSourceEnabled(source);
            } catch (error) {
              const partial = partialProblem(error);
              if (partial) {
                warnings.push(partial.error!);
                requires_keys.push(partial.requires_key);
              }
            }
          }
          return [];
        }
        try {
          const timeout = Number(process.env.VESPER_SOURCE_TIMEOUT_MS) || 8000;
          const found = await withDeadline(
            () =>
              source.search(args.query, {
                limit: Math.min(100, (args.limit || 10) * 4),
                task: args.task || intent.task,
                languages: args.languages || intent.languages,
                modality: args.modality || intent.modality,
                onWarning: (w) => warnings.push(source.id + ": " + w),
              }),
            timeout
          );
          statuses.push({
            source: source.id,
            enabled: true,
            status: "succeeded",
            results: found.length,
            ...(source.id === "semantic-scholar"
              ? { cache: (source as any).cacheInfo }
              : {}),
          });
          return found;
        } catch (error: any) {
          const message = redact(error.message);
          const optionalRateLimit =
            error instanceof SourceProblem &&
            error.details.rate_limited &&
            !requested;
          if (!optionalRateLimit) warnings.push(`${source.id}: ${message}`);
          statuses.push({
            source: source.id,
            enabled: true,
            status: optionalRateLimit ? "rate_limited" : "partial",
            error: message,
          });
          if (
            !optionalRateLimit &&
            error instanceof SourceProblem &&
            error.details.requires_key
          )
            requires_keys.push(error.details.requires_key);
          return [];
        }
      })
    );
    const live = responses.flat();
    const combined = new Map(cards.map((c) => [c.source + ":" + c.id, c]));
    for (const c of live) combined.set(c.source + ":" + c.id, c);
    cards = [...combined.values()];
    mergedIndex(live);
  }
  if (args.task) cards = cards.filter((c) => c.task === args.task);
  if (args.modality) cards = cards.filter((c) => c.modality === args.modality);
  if (args.languages?.length)
    cards = cards.filter((c) =>
      c.languages.some((l) => args.languages.includes(l))
    );
  const ranked = await hybridRank(
    collapseRepositoryCopies(cards),
    args.query,
    Math.max(cards.length, args.limit || 10),
    { deadline: began + embeddingBudgetMs() + 3000 }
  );
  warnings.push(...ranked.warnings);
  const results = unique(ranked.results).slice(0, args.limit || 10);
  for (const card of results)
    for (const warning of (card as any).warnings || [])
      warnings.push(`${card.source}: ${warning}`);
  return {
    results,
    warnings: [...new Set(warnings.map(redact))],
    source_statuses: statuses,
    requires_keys,
    embedding_backend:
      ranked.results[0]?.score_details?.embedding_backend ||
      "local-concepts-v1",
  };
}
export async function inspect(id: string, sample = 5, sourceName?: string) {
  const ref = reference(id, sourceName);
  const source = sourceById(ref.source);
  assertSourceEnabled(source);
  const card = await source.inspect(ref.id, { sample });
  hub.cacheCard(card as any);
  return { card, warnings: (card as any).warnings || [] };
}
export async function download(args: any) {
  const ref = reference(args.dataset, args.source);
  const source = sourceById(ref.source);
  assertSourceEnabled(source);
  if (
    (args.confirm !== undefined || args.max_bytes !== undefined) &&
    !["zenodo", "ckan"].includes(source.id)
  )
    throw new Error(
      `confirm/max_bytes are supported only for Zenodo and CKAN downloads`
    );
  const result = await source.download(
    ref.id,
    args.splits,
    exportsDir(ref.id, args.output_dir),
    { configs: args.configs, confirm: args.confirm, max_bytes: args.max_bytes }
  );
  if (result.card) hub.cacheCard(result.card as any);
  return result;
}
