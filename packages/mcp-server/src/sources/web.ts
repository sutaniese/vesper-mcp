import fs from "node:fs";
import path from "node:path";
import { BaseSource } from "./base.js";
import { dataset, text } from "./normalize.js";
import type {
  Filters,
  Dataset,
  DownloadOptions,
  DownloadResult,
} from "./types.js";
import { endpoint, getText } from "./http.js";
import { getKey } from "../config/keys.js";
import { missingKey, SourceProblem } from "./errors.js";
import { python } from "../core/python.js";
import { writeJson } from "../core/storage.js";
export const webProviders = ["tavily", "brave", "exa", "firecrawl"];
const plugins = new Map<
  string,
  { provider: WebProvider; keyProvider: string }
>();
export function registerWebProvider(
  provider: WebProvider,
  keyProvider: string
) {
  if (
    !provider.id ||
    typeof provider.search !== "function" ||
    typeof provider.extract !== "function"
  )
    throw new Error("Web provider requires id, search and extract");
  plugins.set(provider.id, { provider, keyProvider });
  if (!webProviders.includes(provider.id)) webProviders.push(provider.id);
}
export function webProvider() {
  const requested = process.env.VESPER_WEB_PROVIDER;
  if (requested && !webProviders.includes(requested))
    throw new Error(
      "VESPER_WEB_PROVIDER must be tavily, brave, exa or firecrawl"
    );
  return (
    requested ||
    webProviders.find((p) => !!getKey(plugins.get(p)?.keyProvider || p)) ||
    "tavily"
  );
}
export interface WebProvider {
  id: string;
  search(
    query: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<Array<{ url: string; title: string; description: string }>>;
  extract(url: string, signal?: AbortSignal): Promise<string>;
}
export class WebSource extends BaseSource {
  id = "web";
  title = "Web tables (bring your own search key)";
  rateLimit = { requests: 2, perSeconds: 1 };
  constructor() {
    super();
    const id = webProvider();
    this.requiredKeys = [plugins.get(id)?.keyProvider || id];
  }
  private provider() {
    const id = webProvider(),
      keyProvider = plugins.get(id)?.keyProvider || id,
      key = getKey(keyProvider);
    if (!key) throw missingKey(keyProvider);
    return { id, key };
  }
  async search(query: string, f: Filters) {
    const { id, key } = this.provider();
    let raw: any;
    let rows: any[] = [];
    if (plugins.has(id))
      rows = await plugins
        .get(id)!
        .provider.search(query, f.limit || 10, f.signal);
    if (id === "tavily") {
      raw = await this.json(
        endpoint(id, "https://api.tavily.com") + "/search",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            query,
            max_results: Math.min(f.limit || 10, 20),
          }),
          signal: f.signal,
        }
      );
      rows = raw.results || [];
    }
    if (id === "brave") {
      raw = await this.json(
        endpoint(id, "https://api.search.brave.com/res/v1") +
          `/web/search?q=${encodeURIComponent(query)}&count=${Math.min(f.limit || 10, 20)}`,
        {
          headers: { "X-Subscription-Token": key, Accept: "application/json" },
          signal: f.signal,
        }
      );
      rows = raw.web?.results || [];
    }
    if (id === "exa") {
      raw = await this.json(endpoint(id, "https://api.exa.ai") + "/search", {
        method: "POST",
        headers: { "x-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          query,
          numResults: Math.min(f.limit || 10, 20),
        }),
        signal: f.signal,
      });
      rows = raw.results || [];
    }
    if (id === "firecrawl") {
      raw = await this.json(
        endpoint(id, "https://api.firecrawl.dev") + "/v2/search",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ query, limit: Math.min(f.limit || 10, 20) }),
          signal: f.signal,
        }
      );
      rows = raw.data?.web || raw.data || [];
    }
    return rows.map((r) =>
      dataset(this.id, r.url, {
        title: r.title || r.url,
        description: text(r.content || r.description || r.text),
        url: r.url,
        license: "unknown",
        modality: "tabular",
        requires_key: true,
        card: { web_provider: id },
        warnings: [
          "Web-extracted data always has unknown license; verify permission and provenance before reuse.",
        ],
      })
    );
  }
  async inspect(id: string) {
    this.provider();
    const url = new URL(id);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error("Web mode requires a plain HTTP(S) page URL");
    return dataset(this.id, id, {
      url: id,
      title: id,
      license: "unknown",
      modality: "tabular",
      requires_key: true,
      card: { web_provider: webProvider() },
      warnings: [
        "Web page license is unknown; extraction does not grant reuse rights.",
      ],
    });
  }
  async download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options: DownloadOptions = {}
  ): Promise<DownloadResult> {
    if (splits || options.configs)
      throw new Error(
        "Web table extraction does not support dataset splits/configs"
      );
    const { id: provider, key } = this.provider();
    const card = await this.inspect(id);
    let html: string;
    if (plugins.has(provider))
      html = await plugins.get(provider)!.provider.extract(id, options.signal);
    else if (provider === "firecrawl") {
      const r = await this.json(
        endpoint(provider, "https://api.firecrawl.dev") + "/v2/scrape",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ url: id, formats: ["html"] }),
          signal: options.signal,
        }
      );
      html = r.data?.html || "";
    } else html = await this.text(id, { signal: options.signal });
    fs.mkdirSync(dest, { recursive: true });
    const input = path.join(dest, "source-page.html");
    fs.writeFileSync(input, html);
    const extracted = await python("web_extract", {
      path: input,
      output_dir: dest,
    });
    const warnings = [
      "Web-extracted tables have unknown license. Verify source terms, attribution and permission before reuse.",
    ];
    if (!extracted.files.length)
      throw new SourceProblem(
        "The page contains no extractable HTML tables; no CSV was fabricated.",
        this.id,
        { url: id }
      );
    const manifest_path = path.join(dest, "download-manifest.json");
    writeJson(manifest_path, { card, files: extracted.files, warnings });
    return { card, files: extracted.files, warnings, manifest_path };
  }
  async ping(signal?: AbortSignal) {
    await this.search("open dataset tables", { limit: 1, signal });
  }
}
