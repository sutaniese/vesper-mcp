import { BaseSource } from "./base.js";
import { dataset, text, resources } from "./normalize.js";
import type { Filters, Dataset } from "./types.js";
import { HttpError, SourceProblem } from "./errors.js";
import { terms } from "../search/hybrid.js";
import type { DownloadOptions, DownloadResult } from "./types.js";
import { endpoint } from "./http.js";
const openmlCatalogs = new Map<
  string,
  { expires: number; pending: Promise<any[]> }
>();
export class OpenMLSource extends BaseSource {
  id = "openml";
  title = "OpenML";
  rateLimit = { requests: 5, perSeconds: 1 };
  private base() {
    return endpoint(this.id, "https://www.openml.org/api/v1/json");
  }
  private normalize(r: any) {
    const quality = Object.fromEntries(
      (r.qualities || []).map((q: any) => [q.name, Number(q.value)])
    );
    const rows = Number(
      r.NumberOfInstances ?? quality.NumberOfInstances ?? r.number_of_instances
    );
    return dataset(this.id, String(r.did || r.id), {
      title: r.name,
      description: text(r.description),
      rows: Number.isFinite(rows) ? rows : null,
      license: r.licence || r.license,
      url: `https://www.openml.org/d/${r.did || r.id}`,
      task:
        (r.NumberOfClasses ?? quality.NumberOfClasses) > 0
          ? "tabular-classification"
          : "unknown",
      modality: "tabular",
      size: null,
      resources: r.url
        ? [{ url: r.url, name: r.name + ".arff", format: "arff" }]
        : [],
    });
  }
  async search(query: string, f: Filters) {
    const words = [
      ...new Set(
        terms(query).filter(
          (w) =>
            ![
              "regression",
              "classification",
              "tabular",
              "prediction",
              "prices",
            ].includes(w)
        )
      ),
    ].slice(0, 5);
    const responses = await Promise.allSettled(
      (words.length ? words : [query]).map(async (word) => {
        try {
          const data = await this.json(
            `${this.base()}/data/list/data_name/${encodeURIComponent(word)}/limit/${Math.min(100, f.limit || 20)}`,
            { signal: f.signal }
          );
          return (data.data?.dataset || []).map((r: any) => this.normalize(r));
        } catch (error) {
          if (
            error instanceof HttpError &&
            error.status === 412 &&
            String(error.body?.error?.code) === "372"
          )
            return [];
          throw error;
        }
      })
    );
    const found: Dataset[] = [];
    for (const response of responses)
      if (response.status === "fulfilled") found.push(...response.value);
      else f.onWarning?.(response.reason.message);
    if (!responses.some((r) => r.status === "fulfilled"))
      throw (responses[0] as PromiseRejectedResult).reason;
    if (!found.length) {
      const key = this.base();
      let cached = openmlCatalogs.get(key);
      if (!cached || cached.expires < Date.now()) {
        const pending = this.json(`${key}/data/list/status/active`, {
          signal: f.signal,
        })
          .then((data) => data.data?.dataset || [])
          .catch((error) => {
            openmlCatalogs.delete(key);
            if (
              error instanceof HttpError &&
              error.status === 412 &&
              String(error.body?.error?.code) === "372"
            )
              return [];
            throw error;
          });
        cached = { expires: Date.now() + 600000, pending };
        openmlCatalogs.set(key, cached);
      }
      const normalize = (value: string) =>
        value.normalize("NFC").toLowerCase().replace(/[_-]+/g, " ");
      const candidates = await cached.pending;
      for (const row of candidates)
        if (
          words.some((word) =>
            normalize(String(row.name || "")).includes(normalize(word))
          )
        )
          found.push(this.normalize(row));
    }
    return [...new Map(found.map((r) => [r.id, r])).values()].slice(
      0,
      f.limit || 20
    );
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    const data = await this.json(
      `${this.base()}/data/${encodeURIComponent(id)}`,
      { signal: o.signal }
    );
    const r = data.data_set_description || data;
    return this.normalize({
      ...r,
      did: id,
      url:
        r.url ||
        (r.file_id
          ? `https://www.openml.org/data/v1/download/${r.file_id}`
          : undefined),
    });
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${this.base()}/data/list/limit/1`, { signal });
  }
}
export class UCISource extends BaseSource {
  id = "uci";
  title = "UCI ML Repository";
  private base() {
    return endpoint(this.id, "https://archive.ics.uci.edu/api");
  }
  private normalize(r: any) {
    return dataset(this.id, String(r.id || r.uci_id || r.dataset_id), {
      title: r.name || r.title,
      description: text(
        r.abstract || r.description || r.additional_info?.summary
      ),
      rows: typeof r.num_instances === "number" ? r.num_instances : null,
      license: r.license || "unknown",
      task: Array.isArray(r.tasks)
        ? r.tasks.map((x: string) => x.toLowerCase()).join(",")
        : r.task || "unknown",
      modality: "tabular",
      url:
        r.repository_url ||
        `https://archive.ics.uci.edu/dataset/${r.id || r.uci_id || r.dataset_id}`,
      resources: r.data_url
        ? [
            {
              url: r.data_url,
              name: (r.name || "data") + ".csv",
              format: "csv",
            },
          ]
        : r.download_url
          ? [{ url: r.download_url, name: "data.zip", format: "zip" }]
          : [],
    });
  }
  async search(query: string, f: Filters) {
    const r = await this.json(
      `${this.base()}/datasets/list?filter=python&search=${encodeURIComponent(query)}`,
      { signal: f.signal }
    );
    if (r.status && r.status !== 200)
      throw new Error(`UCI: ${r.message || "search failed"}`);
    return (r.data?.datasets || r.data || r.datasets || [])
      .slice(0, f.limit || 20)
      .map((x: any) => this.normalize(x));
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    const r = await this.json(
      `${this.base()}/dataset?id=${encodeURIComponent(id)}`,
      { signal: o.signal }
    );
    if (r.status && r.status !== 200)
      throw new Error(`UCI: ${r.message || "dataset not found"}`);
    return this.normalize({ ...(r.data || r), id });
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${this.base()}/dataset?id=53`, { signal });
  }
}
export class ZenodoSource extends BaseSource {
  id = "zenodo";
  title = "Zenodo";
  private base() {
    return endpoint(this.id, "https://zenodo.org/api");
  }
  private normalize(r: any) {
    const m = r.metadata || {};
    return dataset(this.id, String(r.id), {
      title: m.title,
      description: text(m.description),
      license: m.license?.id,
      updated_at: r.updated,
      url: r.links?.html || `https://zenodo.org/records/${r.id}`,
      task: "unknown",
      modality: "unknown",
      size:
        (r.files || []).reduce((n: number, f: any) => n + (f.size || 0), 0) ||
        null,
      resources: resources(r.files || [], (f) =>
        f.links?.self ? { url: f.links.self, name: f.key, bytes: f.size } : null
      ),
      tags: m.keywords || [],
      card: { ...m, doi: r.doi || m.doi },
    });
  }
  async search(query: string, f: Filters) {
    const r = await this.json(
      `${this.base()}/records?q=${encodeURIComponent("resource_type.type:dataset AND (" + query + ")")}&size=${Math.min(f.limit || 20, 25)}`,
      { signal: f.signal }
    );
    return (r.hits?.hits || []).map((x: any) => this.normalize(x));
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    return this.normalize(
      await this.json(`${this.base()}/records/${encodeURIComponent(id)}`, {
        signal: o.signal,
      })
    );
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${this.base()}/records?size=1`, { signal });
  }
}
export class FigshareSource extends BaseSource {
  id = "figshare";
  title = "Figshare";
  private base() {
    return endpoint(this.id, "https://api.figshare.com/v2");
  }
  private normalize(r: any) {
    return dataset(this.id, String(r.id), {
      title: text(r.title).replace(
        /&(amp|quot|apos|nbsp|lt|gt);/gi,
        (entity: string) =>
          ({
            "&amp;": "&",
            "&quot;": '"',
            "&apos;": "'",
            "&nbsp;": " ",
            "&lt;": "<",
            "&gt;": ">",
          })[entity.toLowerCase()] || entity
      ),
      description: text(r.description),
      license:
        r.license?.url
          ?.match(/licenses\/([^/]+)\/(\d\.\d)/)
          ?.slice(1)
          .join("-") || r.license?.name,
      updated_at: r.modified_date,
      url:
        r.url_public_html || `https://figshare.com/articles/dataset/_/${r.id}`,
      modality: "unknown",
      resources: resources(r.files || [], (f) =>
        f.download_url
          ? { url: f.download_url, name: f.name, bytes: f.size }
          : null
      ),
      tags: r.tags || [],
      card: { references: r.references || [], doi: r.doi },
    });
  }
  async search(query: string, f: Filters) {
    const r = await this.json(`${this.base()}/articles/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        search_for: query,
        item_type: 3,
        limit: Math.min(f.limit || 20, 100),
      }),
      signal: f.signal,
    });
    return (Array.isArray(r) ? r : []).map((x: any) => this.normalize(x));
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    return this.normalize(
      await this.json(`${this.base()}/articles/${encodeURIComponent(id)}`, {
        signal: o.signal,
      })
    );
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${this.base()}/articles?page_size=1`, { signal });
  }
}
export class DryadSource extends BaseSource {
  id = "dryad";
  title = "Dryad";
  private base() {
    return endpoint(this.id, "https://datadryad.org/api/v2");
  }
  private normalize(r: any) {
    const id = r.identifier || r.doi || String(r.id);
    return dataset(this.id, id, {
      title: text(r.title).replace(
        /&(amp|quot|apos|nbsp|lt|gt);/gi,
        (entity: string) =>
          ({
            "&amp;": "&",
            "&quot;": '"',
            "&apos;": "'",
            "&nbsp;": " ",
            "&lt;": "<",
            "&gt;": ">",
          })[entity.toLowerCase()] || entity
      ),
      description: text(
        r.abstract || r.description || r.additional_info?.summary
      ),
      license: r.license || "CC0-1.0",
      url:
        r.sharingLink ||
        `https://datadryad.org/stash/dataset/${encodeURIComponent(id)}`,
      modality: "unknown",
      updated_at: r.lastModificationDate,
      card: { relatedWorks: r.relatedWorks, doi: id },
      resources: [],
    });
  }
  async search(query: string, f: Filters) {
    const r = await this.json(
      `${this.base()}/search?q=${encodeURIComponent(query)}&per_page=${Math.min(f.limit || 20, 100)}`,
      { signal: f.signal }
    );
    return (r._embedded?.["stash:datasets"] || r.datasets || []).map((x: any) =>
      this.normalize(x)
    );
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    const key = id.startsWith("doi:") ? id : "doi:" + id;
    const raw = await this.json(
      `${this.base()}/datasets/${encodeURIComponent(key)}`,
      { signal: o.signal }
    );
    const card = this.normalize(raw);
    const latest =
      raw._links?.["stash:version"]?.href ||
      raw._links?.["stash:latestVersion"]?.href ||
      raw._links?.latestVersion?.href;
    const version = latest
      ? await this.json(new URL(latest, this.base() + "/").href, {
          signal: o.signal,
        })
      : raw;
    const filesUrl =
      version._links?.["stash:files"]?.href || version._links?.files?.href;
    const listing = filesUrl
      ? await this.json(new URL(filesUrl, this.base() + "/").href, {
          signal: o.signal,
        })
      : version;
    card.resources = resources(
      listing._embedded?.["stash:files"] || listing.files || [],
      (f) => {
        const url = f._links?.["stash:download"]?.href || f.download_url;
        return url
          ? {
              url: new URL(url, this.base() + "/").href,
              name: f.path || f.filename || `file-${f.id}`,
              bytes: f.size,
            }
          : null;
      }
    );
    return card;
  }
  async download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options: DownloadOptions = {}
  ): Promise<DownloadResult> {
    try {
      return await super.download(id, splits, dest, options);
    } catch (error: any) {
      if (
        (error instanceof HttpError && [401, 403].includes(error.status)) ||
        /Download HTTP (401|403)/.test(error.message)
      )
        throw new SourceProblem(
          `Dryad download requires authorization. Open https://datadryad.org/stash/dataset/${encodeURIComponent(id)} to sign in and download the files, then pass the local files to vesper_prepare. Anonymous API search/inspect does not authorize file downloads.`,
          this.id,
          {
            url: `https://datadryad.org/stash/dataset/${encodeURIComponent(id)}`,
          }
        );
      throw error;
    }
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${this.base()}/search?per_page=1`, { signal });
  }
}
