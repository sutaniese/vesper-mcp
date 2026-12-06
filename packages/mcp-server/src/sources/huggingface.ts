import { withDeadline } from "../jobs/context.js";
import { BaseSource } from "./base.js";
import type { Dataset, Filters, DownloadOptions } from "./types.js";
import { dataset } from "./normalize.js";
import { queryIntent, terms } from "../search/hybrid.js";
import { hfBase, hfData } from "./http.js";
import * as hub from "../core/hub.js";
import { gated, HttpError } from "./errors.js";
export class HuggingFaceSource extends BaseSource {
  id = "huggingface";
  title = "Hugging Face";
  optionalKeys = ["huggingface"];
  rateLimit = { requests: 8, perSeconds: 1 };
  private normalize(raw: any) {
    const old = hub.fromHF(raw);
    return dataset(this.id, old.id, {
      ...old,
      url: `https://huggingface.co/datasets/${old.id}`,
      modality: old.modality || "text",
      task: old.task || "unknown",
      requires_key: !!raw.gated,
      gated: !!raw.gated,
    });
  }
  async search(query: string, filters: Filters) {
    const intent = queryIntent(query);
    const languages = filters.languages || intent.languages;
    const urls = new Set<string>();
    const add = (
      search: string | undefined,
      tags: string[] = [],
      limit = 200
    ) => {
      const params = new URLSearchParams({
        limit: String(limit),
        full: "true",
        sort: "downloads",
        direction: "-1",
      });
      if (search) params.set("search", search);
      for (const tag of tags) params.append("filter", tag);
      urls.add(`${hfBase()}/api/datasets?${params}`);
    };
    add(query);
    const sentiment =
      intent.concepts.has("sentiment") || intent.concepts.has("review");
    if (sentiment) {
      for (const language of languages) {
        add("reviews", ["language:" + language], 500);
        add(undefined, ["language:" + language], 500);
      }
      add("reviews", [], 500);
      add("reviews russian", [], 200);
      add("russian reviews", [], 200);
      for (const language of languages)
        for (const tag of [
          "task_ids:sentiment-classification",
          "task_ids:sentiment-analysis",
          "sentiment-classification",
          "task_categories:text-classification",
        ])
          add(undefined, ["language:" + language, tag], 500);
      add(undefined, ["task_ids:sentiment-classification"], 500);
    }
    for (const word of [...new Set(terms(query))].slice(0, 8)) add(word);
    for (const language of languages) {
      if (filters.task || intent.task)
        add(
          undefined,
          [
            "language:" + language,
            "task_categories:" + (filters.task || intent.task),
          ],
          500
        );
      if (sentiment)
        for (const word of ["review", "sentiment"])
          add(word, ["language:" + language], 200);
    }
    const timeout = Math.min(
      4000,
      Math.max(1, (Number(process.env.VESPER_SOURCE_TIMEOUT_MS) || 8000) * 0.75)
    );
    const outputs = await Promise.allSettled(
      [...urls].map((url) =>
        withDeadline(() => this.json(url, { signal: filters.signal }), timeout)
      )
    );
    const found: Dataset[] = [];
    let success = false;
    for (const value of outputs) {
      if (value.status === "fulfilled") {
        success = true;
        for (const row of Array.isArray(value.value) ? value.value : [])
          found.push(this.normalize(row));
      }
    }
    for (const value of outputs)
      if (value.status === "rejected")
        filters.onWarning?.(
          `HF candidate query failed: ${value.reason.message}`
        );
    if (!success)
      throw (
        outputs.find((x) => x.status === "rejected") as PromiseRejectedResult
      ).reason;
    return [...new Map(found.map((c) => [c.id, c])).values()];
  }
  async inspect(
    id: string,
    options: { sample?: number; signal?: AbortSignal } = {}
  ) {
    try {
      const raw = await this.json(`${hfBase()}/api/datasets/${id}`, {
        signal: options.signal,
      });
      const card = this.normalize(raw);
      try {
        const detail = await hub.inspect(id, options.sample ?? 5);
        Object.assign(card, detail.card, {
          rows: detail.card.num_examples,
          num_examples: detail.card.num_examples,
          approximate: detail.card.approximate,
        });
        (card as any).warnings = detail.warnings;
        if (detail.warnings.some((w) => /HTTP (401|403)/.test(w)))
          throw gated(id);
      } catch (error: any) {
        if (error.details?.gated) throw error;
        if (error instanceof HttpError && [401, 403].includes(error.status))
          throw gated(id);
        (card as any).warnings = [
          ...((card as any).warnings || []),
          error.message,
        ];
      }
      return card;
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status))
        throw gated(id);
      throw error;
    }
  }
  async download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options: DownloadOptions = {}
  ) {
    try {
      const output = await hub.download({
        dataset: id,
        source: "huggingface",
        splits,
        configs: options.configs,
        output_dir: dest,
      });
      return {
        ...output,
        card: output.card
          ? dataset(this.id, id, {
              ...output.card,
              url: `https://huggingface.co/datasets/${id}`,
            })
          : undefined,
      };
    } catch (error: any) {
      if (
        (error instanceof HttpError && [401, 403].includes(error.status)) ||
        /HTTP\s*(401|403)/.test(error.message)
      )
        throw gated(id);
      throw error;
    }
  }
  async ping(signal?: AbortSignal) {
    await this.json(`${hfBase()}/api/datasets?limit=1`, { signal });
  }
}
