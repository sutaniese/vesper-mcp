import { jobSignal } from "../jobs/context.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  Source,
  Dataset,
  Filters,
  Resource,
  DownloadOptions,
  DownloadResult,
} from "./types.js";
import { getJson, getText, request, pace } from "./http.js";
import { downloadFile } from "../core/hub.js";
import { python } from "../core/python.js";
import { safeName, writeJson } from "../core/storage.js";
import { getKey } from "../config/keys.js";
import {
  missingKey,
  SourceProblem,
  HttpError,
  DownloadLimitError,
} from "./errors.js";
export abstract class BaseSource implements Source {
  abstract id: string;
  abstract title: string;
  requiredKeys: string[] = [];
  optionalKeys: string[] = [];
  rateLimit = { requests: 2, perSeconds: 1 };
  signupUrl?: string;
  abstract search(query: string, filters: Filters): Promise<Dataset[]>;
  abstract inspect(
    id: string,
    options?: { sample?: number; signal?: AbortSignal }
  ): Promise<Dataset>;
  abstract ping(signal?: AbortSignal): Promise<void>;
  protected async json(url: string, init: RequestInit = {}) {
    await pace(
      this.id,
      this.rateLimit.requests,
      this.rateLimit.perSeconds,
      init.signal || jobSignal()
    );
    return getJson(url, init);
  }
  protected async text(url: string, init: RequestInit = {}) {
    await pace(
      this.id,
      this.rateLimit.requests,
      this.rateLimit.perSeconds,
      init.signal || jobSignal()
    );
    return getText(url, init);
  }
  protected selectResources(
    resources: Resource[],
    warnings: string[]
  ): Resource[] {
    return resources;
  }
  assertKeys() {
    for (const key of this.requiredKeys)
      if (!getKey(key)) throw missingKey(key);
  }
  async download(
    id: string,
    splits: string[] | undefined,
    dest: string,
    options: DownloadOptions = {}
  ): Promise<DownloadResult> {
    this.assertKeys();
    if (options.configs)
      throw new Error(
        `${this.id}: configs are unsupported; only Hugging Face exposes dataset configurations`
      );
    const card = await this.inspect(id, { signal: options.signal });
    if (splits?.length) {
      const known = new Set(
        card.resources?.map((r) => r.split).filter(Boolean)
      );
      if (splits.some((s) => !known.has(s)))
        throw new Error(`${this.id}: unsupported/unknown split selection`);
    }
    let available = (card.resources || []).filter(
      (r) => !splits || splits.includes(r.split || "")
    );
    if (!available.length)
      throw new SourceProblem(
        `No downloadable data files resolved for ${card.url || id}. Inspect the record and its related datasets.`,
        this.id,
        { url: card.url, related_datasets: card.related_datasets }
      );
    const files: DownloadResult["files"] = [],
      warnings: string[] = (card as any).warnings || [];
    available = this.selectResources(available, warnings);
    const guarded = ["zenodo", "ckan"].includes(this.id),
      threshold = 500 * 1024 * 1024;
    const known = available.every(
      (r) =>
        typeof r.bytes === "number" && Number.isFinite(r.bytes) && r.bytes >= 0
    );
    const estimated = known
      ? available.reduce((n, r) => n + r.bytes!, 0)
      : null;
    const limit =
      options.max_bytes ??
      (guarded && !options.confirm ? threshold : undefined);
    const requires = {
      dataset: `${this.id}:${id}`,
      estimated_bytes: estimated,
      threshold_bytes: threshold,
      files: available.map((r) => ({ name: r.name, bytes: r.bytes })),
      retry: { confirm: true },
    };
    if (
      guarded &&
      estimated !== null &&
      estimated > threshold &&
      !options.confirm &&
      options.max_bytes === undefined
    )
      throw new SourceProblem(
        `Large ${this.id} download: ${estimated} bytes exceeds approximately 500 MB. No files downloaded. Retry with confirm:true or an explicit max_bytes budget.`,
        this.id,
        { requires_confirmation: requires }
      );
    if (limit !== undefined && estimated !== null && estimated > limit)
      throw new SourceProblem(
        `${this.id} download (${estimated} bytes) exceeds max_bytes=${limit}; increase the explicit budget before retrying.`,
        this.id
      );
    if (guarded && estimated !== null && estimated > threshold)
      warnings.push(
        `Large ${this.id} download: ${estimated} bytes; explicitly authorized by ${options.max_bytes !== undefined ? "max_bytes" : "confirm"}.`
      );
    if (guarded && !known)
      warnings.push(
        `Download size is unknown; ${limit === undefined ? "explicit confirmation permits the transfer" : `max_bytes=${limit} is enforced during transfer`}.`
      );
    let downloaded = 0;
    fs.mkdirSync(dest, { recursive: true });
    const targets = new Map<string, string>();
    for (const resource of available) {
      let name =
        resource.name ||
        new URL(resource.url).pathname.split("/").pop() ||
        "data";
      const format = (resource.format || "").toLowerCase().replace(/^.*\//, "");
      if (
        !/\.(csv|parquet|jsonl|ndjson|json|zip|arff|arrow|feather)$/i.test(
          name
        ) &&
        [
          "csv",
          "parquet",
          "jsonl",
          "ndjson",
          "json",
          "zip",
          "arff",
          "arrow",
          "feather",
        ].includes(format)
      )
        name += "." + format;
      const leaf = path.basename(name),
        ext = path.extname(leaf);
      let target = path.join(
        dest,
        (name !== leaf
          ? createHash("sha256").update(name).digest("hex").slice(0, 8) + "-"
          : "") +
          (leaf
            .slice(0, leaf.length - ext.length)
            .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
            .replace(/[. ]+$/, "")
            .replace(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i, "_$1") ||
            "data") +
          ext
      );
      if (targets.has(target) && targets.get(target) !== resource.url)
        target = path.join(
          dest,
          createHash("sha256").update(resource.url).digest("hex").slice(0, 12) +
            "-" +
            path.basename(target)
        );
      targets.set(target, resource.url);
      console.error(
        `[Vesper] Downloading ${this.id} data file (resume/size verification)`
      );
      try {
        await downloadFile(
          resource.url,
          target,
          resource.bytes,
          options.signal,
          limit === undefined ? undefined : Math.max(0, limit - downloaded)
        );
      } catch (error) {
        if (error instanceof DownloadLimitError)
          throw new SourceProblem(
            `${this.id} transfer exceeded ${options.max_bytes !== undefined ? "the explicit max_bytes budget" : "the approximately 500 MB safety limit"}. ${options.max_bytes !== undefined ? "Increase max_bytes to permit a larger transfer." : "Retry with confirm:true or an explicit max_bytes budget."}`,
            this.id,
            options.max_bytes === undefined
              ? {
                  requires_confirmation: {
                    ...requires,
                    estimated_bytes: downloaded + error.observed,
                    approximate: !known,
                  },
                }
              : {}
          );
        throw error;
      }
      downloaded += fs.statSync(target).size;
      let rows: number | null = null;
      if (/\.arff$/i.test(target) || resource.format === "arff") {
        const converted = await python("arff", {
          path: target,
          output_dir: dest,
        });
        files.push(...converted.files);
        continue;
      }
      if (/\.zip$/i.test(target) || resource.format === "zip") {
        const unpacked = await python("extract", {
          path: target,
          output_dir: path.join(
            dest,
            "extracted",
            safeName(path.parse(target).name)
          ),
        });
        files.push(...unpacked.files);
        warnings.push(...unpacked.warnings);
        continue;
      }
      try {
        rows = (await python("inspect", { path: target, sample: 0 })).rows;
      } catch {
        warnings.push(
          `${path.basename(target)}: row count unavailable for this file format.`
        );
      }
      files.push({
        path: target,
        rows,
        bytes: fs.statSync(target).size,
        ...(resource.split ? { split: resource.split } : {}),
        ...(resource.config ? { config: resource.config } : {}),
      });
    }
    const manifest_path = path.join(dest, "download-manifest.json");
    writeJson(manifest_path, { source: this.id, id, files, warnings, card });
    return { files, warnings, manifest_path, card };
  }
}
