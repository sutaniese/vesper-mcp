import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { tokens } from "../search/hybrid.js";
import { BaseSource } from "./base.js";
import { dataset, text, relatedLinks } from "./normalize.js";
import type {
  Dataset,
  Filters,
  DownloadOptions,
  DownloadResult,
} from "./types.js";
import { endpoint, getText, pace } from "./http.js";
import { getKey } from "../config/keys.js";
import { setTimeout as delay } from "node:timers/promises";
import { jobSignal } from "../jobs/context.js";
import { HttpError, missingKey, SourceProblem } from "./errors.js";
import { dataRoot, safeName, writeJson } from "../core/storage.js";
const entities = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
function tag(block: string, name: string) {
  return entities(
    block.match(
      new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i")
    )?.[1] || ""
  )
    .replace(/\s+/g, " ")
    .trim();
}
// Match topic words in title/abstract, never unrelated bibliography/cache text.
export function matchesPaperQuery(card: Dataset, query: string) {
  const generic = new Set([
    "a",
    "an",
    "the",
    "of",
    "for",
    "and",
    "or",
    "on",
    "in",
    "with",
    "to",
    "from",
    "using",
    "analysis",
    "study",
    "studies",
    "research",
    "paper",
    "papers",
    "dataset",
    "datasets",
    "data",
    "method",
    "methods",
    "based",
    "approach",
  ]);
  const words = tokens(query).filter((w) => !generic.has(w));
  if (!words.length) return true;
  const content = tokens(card.title + " " + card.description);
  const normalize = (w: string) => w.replace(/(?:ing|s)$/, "");
  const candidate = new Set(content.map(normalize));
  return (
    words.some((w) => candidate.has(normalize(w))) ||
    (words.includes("sentiment") &&
      /\b(?:polarity|opinion mining)\b/i.test(
        card.title + " " + card.description
      ))
  );
}
abstract class PaperSource extends BaseSource {
  protected async resolve(
    card: Dataset,
    content: string,
    signal?: AbortSignal
  ) {
    card.related_datasets = relatedLinks(content);
    return card;
  }
  async download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options: DownloadOptions = {}
  ): Promise<DownloadResult> {
    const card = await this.inspect(id, { signal: options.signal });
    const links = card.related_datasets || [];
    if (!links.length)
      throw new SourceProblem(
        "Paper inspected, but no downloadable dataset links were found in its metadata or available HTML. No dataset was invented or substituted.",
        this.id,
        { url: card.url, related_datasets: [] }
      );
    const { sourceById, assertSourceEnabled } = await import("./registry.js");
    const files: DownloadResult["files"] = [],
      warnings: string[] = [];
    const resolved: Dataset[] = [];
    let access: SourceProblem | undefined;
    for (const link of links) {
      try {
        const source = sourceById(link.source);
        assertSourceEnabled(source);
        const output = await source.download(
          link.id,
          splits,
          path.join(dest, safeName(link.source + "-" + link.id)),
          options
        );
        files.push(...output.files);
        warnings.push(...output.warnings);
        if (output.card) resolved.push(output.card);
      } catch (error: any) {
        warnings.push(
          `Dataset link ${link.source}:${link.id} could not be resolved: ${error.message}`
        );
        if (error instanceof SourceProblem) access = error;
      }
    }
    if (!files.length)
      throw new SourceProblem(
        "Paper dataset links were found, but none could be downloaded. " +
          warnings.join(" "),
        this.id,
        { ...(access?.details || {}), url: card.url, related_datasets: links }
      );
    const manifest_path = path.join(dest, "download-manifest.json");
    writeJson(manifest_path, {
      card,
      files,
      warnings,
      related_datasets: resolved,
    });
    return { card, files, warnings, manifest_path, related_datasets: resolved };
  }
}
export class ArxivSource extends PaperSource {
  id = "arxiv";
  title = "arXiv → datasets";
  rateLimit = { requests: 1, perSeconds: 3 };
  private base() {
    return endpoint(this.id, "https://export.arxiv.org/api");
  }
  private parse(xml: string) {
    return [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].map(
      (match) => {
        const block = match[1],
          url = tag(block, "id"),
          id = url.split("/abs/")[1] || url;
        return dataset(this.id, id, {
          title: tag(block, "title"),
          description: tag(block, "summary"),
          updated_at: tag(block, "updated"),
          url,
          task: "research-paper",
          modality: "text",
          related_datasets: relatedLinks(block).filter(
            (link) => link.source !== "github"
          ),
          card: { paper: true },
        });
      }
    );
  }
  protected async resolve(
    card: Dataset,
    content: string,
    signal?: AbortSignal
  ) {
    await super.resolve(card, content, signal);
    const related = card.related_datasets || [];
    const checked = await Promise.all(
      related.map(async (link) => {
        if (link.source !== "github") return link;
        try {
          await pace(
            "github",
            getKey("github") ? 5000 : 60,
            3600,
            signal || jobSignal()
          );
          const token = getKey("github");
          const readme = await getText(
            `${endpoint("github", "https://api.github.com")}/repos/${link.id}/readme`,
            {
              headers: {
                Accept: "application/vnd.github.raw+json",
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
              },
              signal,
            }
          );
          const id = card.id.replace(/v\d+$/, "");
          const title = card.title.toLowerCase().replace(/\s+/g, " ").trim();
          const body = readme.toLowerCase().replace(/\s+/g, " ");
          return body.includes(id.toLowerCase()) ||
            (title.length >= 20 && body.includes(title))
            ? link
            : null;
        } catch {
          return null;
        }
      })
    );
    card.related_datasets = checked.filter(
      (x): x is NonNullable<typeof x> => !!x
    );
    return card;
  }
  async search(query: string, f: Filters) {
    return this.parse(
      await this.text(
        `${this.base()}/query?search_query=${encodeURIComponent("all:" + query)}&max_results=${Math.min(f.limit || 20, 100)}`,
        { signal: f.signal }
      )
    );
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    const list = this.parse(
      await this.text(
        `${this.base()}/query?id_list=${encodeURIComponent(id)}`,
        { signal: o.signal }
      )
    );
    if (!list.length) throw new Error("arXiv paper not found");
    const card = list[0];
    let html = "";
    try {
      html = await this.text(
        `${process.env.VESPER_ARXIV_HTML_URL || "https://arxiv.org/html"}/${encodeURIComponent(id)}`,
        { signal: o.signal }
      );
    } catch {
      (card as any).warnings = [
        "Paper HTML unavailable; dataset resolution uses available metadata only.",
      ];
    }
    return this.resolve(
      card,
      card.description +
        " " +
        html +
        " " +
        JSON.stringify(card.related_datasets),
      o.signal
    );
  }
  async ping(signal?: AbortSignal) {
    await this.text(
      `${this.base()}/query?search_query=all:dataset&max_results=1`,
      { signal }
    );
  }
}
export class SemanticScholarSource extends PaperSource {
  id = "semantic-scholar";
  title = "Semantic Scholar → datasets";
  optionalKeys = ["semantic-scholar"];
  rateLimit = { requests: 1, perSeconds: 1 };
  private base() {
    return endpoint(this.id, "https://api.semanticscholar.org/graph/v1");
  }
  private headers(): Record<string, string> {
    const key = getKey("semantic-scholar");
    return key ? { "x-api-key": key } : {};
  }
  cacheInfo?: { hit: boolean; age_ms: number; ttl_ms: number };
  private async api(url: string, signal?: AbortSignal) {
    const ttl = 300000,
      now = Date.now(),
      identity = createHash("sha256")
        .update(getKey(this.id) || "anonymous")
        .digest("hex");
    const directory = path.join(dataRoot(), "cache", "semantic-scholar");
    const file = path.join(
      directory,
      createHash("sha256")
        .update(url + "|" + identity)
        .digest("hex") + ".json"
    );
    const cooldownFile = path.join(
      directory,
      "cooldown-" +
        createHash("sha256")
          .update(this.base() + "|" + identity)
          .digest("hex") +
        ".json"
    );
    const read = (name: string) => {
      try {
        return JSON.parse(fs.readFileSync(name, "utf8"));
      } catch {
        return undefined;
      }
    };
    const save = (name: string, value: any) => {
      try {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        writeJson(name, value);
        fs.chmodSync(name, 0o600);
      } catch {
        /* Caching is optional if storage is unavailable. */
      }
    };
    const cached = read(file);
    if (
      cached?.expires > now &&
      cached.body &&
      typeof cached.body === "object"
    ) {
      this.cacheInfo = {
        hit: true,
        age_ms: now - cached.stored_at,
        ttl_ms: ttl,
      };
      return cached.body;
    }
    this.cacheInfo = { hit: false, age_ms: 0, ttl_ms: ttl };
    const limited = (delayMs: number) =>
      new SourceProblem(
        `Semantic Scholar rate limited; retry after ${Math.max(1, Math.ceil(delayMs / 1000))} seconds. ${getKey(this.id) ? "Check S2_API_KEY quota" : "Set S2_API_KEY or run vespermcp keys set s2"} for live access.`,
        this.id,
        {
          rate_limited: true,
          requires_key: missingKey(this.id).details.requires_key,
        }
      );
    const cooldown = read(cooldownFile);
    if (cooldown?.until > now) throw limited(cooldown.until - now);
    const began = Date.now();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const body = await this.json(url, { headers: this.headers(), signal });
        if (Array.isArray(body?.data) || body?.paperId)
          save(file, {
            stored_at: Date.now(),
            expires: Date.now() + ttl,
            body,
          });
        return body;
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 429) throw error;
        const retryAfter = error.retryAfter
          ? /^\d+(?:\.\d+)?$/.test(error.retryAfter)
            ? Number(error.retryAfter) * 1000
            : Math.max(0, Date.parse(error.retryAfter) - Date.now())
          : 0;
        const backoff = 500 * 2 ** attempt,
          wait = Math.max(
            backoff,
            Number.isFinite(retryAfter) ? retryAfter : 0
          );
        if (attempt === 2 || Date.now() - began + wait > 3500) {
          const until =
            Date.now() + Math.max(wait, error.retryAfter ? 0 : 30000);
          save(cooldownFile, { until });
          throw limited(until - Date.now());
        }
        await delay(wait, undefined, { signal: signal || jobSignal() });
      }
    }
  }
  private normalize(r: any) {
    return dataset(this.id, r.paperId, {
      title: r.title,
      description: r.abstract || "",
      url: r.url || `https://www.semanticscholar.org/paper/${r.paperId}`,
      task: "research-paper",
      modality: "text",
      updated_at: r.publicationDate,
      card: {
        externalIds: r.externalIds,
        openAccessPdf: r.openAccessPdf,
        source_cache: this.cacheInfo,
      },
      related_datasets: relatedLinks(JSON.stringify(r)),
    });
  }
  async search(query: string, f: Filters) {
    const r = await this.api(
      `${this.base()}/paper/search?query=${encodeURIComponent(query)}&limit=${Math.min(f.limit || 20, 100)}&fields=title,abstract,url,externalIds,openAccessPdf,publicationDate`,
      f.signal
    );
    return (r.data || [])
      .map((r: any) => this.normalize(r))
      .filter((card: Dataset) => matchesPaperQuery(card, query));
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    const raw = await this.api(
      `${this.base()}/paper/${encodeURIComponent(id)}?fields=title,abstract,url,externalIds,openAccessPdf,references.title,references.externalIds`,
      o.signal
    );
    const card = this.normalize(raw);
    let content = JSON.stringify(raw);
    const arxiv = raw.externalIds?.ArXiv;
    if (arxiv) {
      try {
        const paper = await new ArxivSource().inspect(arxiv, o);
        content += " " + JSON.stringify(paper.related_datasets);
      } catch {
        (card as any).warnings = [
          "Full text unavailable; dataset links are limited to available metadata.",
        ];
      }
    }
    return this.resolve(card, content, o.signal);
  }
  async ping(signal?: AbortSignal) {
    await this.api(
      `${this.base()}/paper/search?query=dataset&limit=1&fields=title`,
      signal
    );
  }
}
