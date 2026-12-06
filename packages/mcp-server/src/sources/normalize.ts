import { categorizeLicense } from "../metadata/license.js";
import type { Dataset, Resource } from "./types.js";
export function dataset(
  source: string,
  id: string,
  raw: Record<string, any> = {}
): Dataset {
  const count = raw.rows ?? raw.num_examples;
  const rows =
    typeof count === "number" && Number.isSafeInteger(count) && count >= 0
      ? count
      : null;
  const license =
    typeof raw.license === "object" && raw.license?.id
      ? raw.license
      : categorizeLicense(raw.license);
  const aliases: Record<string, string> = {
    russian: "ru",
    kazakh: "kk",
    english: "en",
  };
  return {
    ...raw,
    id: String(id),
    source,
    title: raw.title || String(id),
    description: raw.description || "",
    task: raw.task || "unknown",
    languages: (Array.isArray(raw.languages) ? raw.languages : [])
      .filter((v: any) => typeof v === "string")
      .map((v: string) => aliases[v.toLowerCase()] || v.toLowerCase()),
    modality: raw.modality || "tabular",
    license,
    rows,
    num_examples: rows,
    approximate: rows === null,
    splits: raw.splits || [],
    size: typeof raw.size === "number" ? raw.size : null,
    url: raw.url || "",
    requires_key: !!raw.requires_key,
    gated: !!raw.gated,
  };
}
export function resources(
  raw: any[],
  pick: (r: any) => Resource | null
): Resource[] {
  return raw.map(pick).filter((r): r is Resource => !!r);
}
export const text = (value: any) =>
  typeof value === "string"
    ? value
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    : "";
export function relatedLinks(content: string) {
  const found: Array<{ source: string; id: string; url: string }> = [];
  const patterns: Array<[string, RegExp]> = [
    [
      "huggingface",
      /https?:\/\/huggingface\.co\/datasets\/([\w.-]+\/[\w.-]+)/gi,
    ],
    [
      "kaggle",
      /https?:\/\/(?:www\.)?kaggle\.com\/datasets\/([\w.-]+\/[\w.-]+)/gi,
    ],
    ["github", /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)/gi],
    ["zenodo", /https?:\/\/zenodo\.org\/records?\/(\d+)/gi],
    [
      "figshare",
      /https?:\/\/(?:\w+\.)?figshare\.com\/(?:articles\/(?:dataset\/)?[^\s"<>]*\/)?(\d+)/gi,
    ],
    ["dryad", /https?:\/\/doi\.org\/(10\.5061\/dryad\.[\w.-]+)/gi],
  ];
  for (const [source, pattern] of patterns)
    for (const match of content.matchAll(pattern))
      found.push({
        source,
        id: match[1].replace(/[.,;)]+$/, ""),
        url: match[0].replace(/[.,;)]+$/, ""),
      });
  return [...new Map(found.map((x) => [x.source + ":" + x.id, x])).values()];
}
