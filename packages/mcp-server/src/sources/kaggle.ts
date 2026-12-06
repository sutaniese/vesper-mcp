import { BaseSource } from "./base.js";
import type { Filters, DownloadOptions } from "./types.js";
import { dataset } from "./normalize.js";
import * as hub from "../core/hub.js";
import { kaggleBase } from "./http.js";
import { HttpError, missingKey } from "./errors.js";
export class KaggleSource extends BaseSource {
  id = "kaggle";
  title = "Kaggle";
  requiredKeys = ["kaggle"];
  rateLimit = { requests: 2, perSeconds: 1 };
  async search(query: string, filters: Filters) {
    this.assertKeys();
    const raw = await this.json(
      `${kaggleBase()}/datasets/list?search=${encodeURIComponent(query)}&pageSize=${Math.min(100, (filters.limit || 10) * 3)}`,
      { signal: filters.signal }
    );
    return (Array.isArray(raw) ? raw : raw.datasets || []).map((r: any) =>
      this.normalize(r)
    );
  }
  private normalize(raw: any) {
    const card = hub.fromKaggle(raw);
    return dataset(this.id, card.id, {
      ...card,
      url: `https://www.kaggle.com/datasets/${card.id}`,
      requires_key: true,
      task: raw.task || "unknown",
      languages: raw.languages || [],
      modality: raw.modality || "tabular",
      tags: (raw.tags || []).map((t: any) =>
        typeof t === "string" ? t : t.name
      ),
    });
  }
  async inspect(id: string, options: { signal?: AbortSignal } = {}) {
    this.assertKeys();
    return this.normalize(
      await this.json(`${kaggleBase()}/datasets/view/${id}`, {
        signal: options.signal,
      })
    );
  }
  async download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options: DownloadOptions = {}
  ) {
    this.assertKeys();
    try {
      const r = await hub.download({
        dataset: id,
        source: this.id,
        splits,
        configs: options.configs,
        output_dir: dest,
      });
      return {
        ...r,
        card: r.card
          ? dataset(this.id, id, {
              ...r.card,
              url: `https://www.kaggle.com/datasets/${id}`,
              requires_key: true,
            })
          : undefined,
      };
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status))
        throw missingKey("kaggle");
      throw error;
    }
  }
  async ping(signal?: AbortSignal) {
    this.assertKeys();
    await this.json(`${kaggleBase()}/datasets/list?pageSize=1`, { signal });
  }
}
