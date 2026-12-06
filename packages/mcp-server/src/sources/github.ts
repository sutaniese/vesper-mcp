import { BaseSource } from "./base.js";
import { dataset, text } from "./normalize.js";
import type { Filters, Dataset } from "./types.js";
import { endpoint } from "./http.js";
import { getKey } from "../config/keys.js";
import { HttpError, missingKey } from "./errors.js";
export class GitHubSource extends BaseSource {
  id = "github";
  title = "GitHub";
  optionalKeys = ["github"];
  rateLimit = { requests: 60, perSeconds: 3600 };
  private base() {
    return endpoint(this.id, "https://api.github.com");
  }
  private headers() {
    const key = getKey("github");
    return {
      Accept: "application/vnd.github+json",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    };
  }
  private normalize(r: any) {
    return dataset(this.id, r.full_name, {
      title: r.full_name,
      description: text(r.description),
      license: r.license?.spdx_id,
      url: r.html_url || `https://github.com/${r.full_name}`,
      modality: "tabular",
      requires_key: !!r.private,
      gated: !!r.private,
      tags: r.topics || [],
      updated_at: r.updated_at,
      card: { default_branch: r.default_branch },
      resources: [],
      warnings: [
        "Repository licenses may not cover bundled datasets; verify data-specific terms.",
      ],
    });
  }
  private async tree(repo: any, signal?: AbortSignal) {
    const value = await this.json(
      `${this.base()}/repos/${repo.id}/git/trees/${encodeURIComponent(repo.card?.default_branch || "HEAD")}?recursive=1`,
      { headers: this.headers(), signal }
    );
    repo.resources = (value.tree || [])
      .filter(
        (f: any) =>
          f.type === "blob" && /\.(csv|parquet|jsonl|ndjson)$/i.test(f.path)
      )
      .map((f: any) => ({
        name: f.path,
        url:
          this.base() === "https://api.github.com"
            ? `https://raw.githubusercontent.com/${repo.id}/${repo.card?.default_branch || "HEAD"}/${f.path.split("/").map(encodeURIComponent).join("/")}`
            : `${this.base()}/raw/${repo.id}/${f.path}`,
        bytes: f.size,
      }));
    if (value.truncated)
      (repo as any).warnings.push(
        "GitHub tree response is truncated; files may be missing."
      );
    return repo;
  }
  async search(query: string, f: Filters) {
    if (getKey("github")) this.rateLimit = { requests: 5000, perSeconds: 3600 };
    const r = await this.json(
      `${this.base()}/search/repositories?q=${encodeURIComponent(query + " dataset")}&per_page=${Math.min(f.limit || 10, 10)}`,
      { headers: this.headers(), signal: f.signal }
    );
    const matches = await Promise.allSettled(
      (r.items || [])
        .slice(0, 5)
        .map((r: any) => this.tree(this.normalize(r), f.signal))
    );
    return matches
      .filter(
        (r): r is PromiseFulfilledResult<Dataset> => r.status === "fulfilled"
      )
      .map((r) => r.value)
      .filter((r) => r.resources?.length);
  }
  async inspect(id: string, o: { signal?: AbortSignal } = {}) {
    try {
      return this.tree(
        this.normalize(
          await this.json(`${this.base()}/repos/${id}`, {
            headers: this.headers(),
            signal: o.signal,
          })
        ),
        o.signal
      );
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status))
        throw missingKey("github", ["GITHUB_TOKEN"]);
      throw error;
    }
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${this.base()}/rate_limit`, {
      headers: this.headers(),
      signal,
    });
  }
}
