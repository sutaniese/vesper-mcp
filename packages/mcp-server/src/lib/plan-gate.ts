import type { AnalyticsEventType } from "./plan-entitlements.js";

/** Tools that never hit paid data-plane rules (config, registry, lineage meta). */
export const PLAN_GATE_EXEMPT_TOOLS = new Set<string>([
  "configure_keys",
  "lineage",
  "get_lineage",
  "diff_lineage_versions",
  "vesper_list_datasets",
  "check_job_status",
  "cancel_job",
]);

const DATASET_ID_SOURCE = /^(kaggle|huggingface|hf|openml|dataworld|arxiv|github|s3|local|url|bigquery|gcs|azure):/i;

export function normalizeProviderSource(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const t = raw.trim().toLowerCase();
  if (!t || t === "auto" || t === "unknown") return undefined;
  if (t === "hf") return "huggingface";
  return t;
}

export function inferSourceFromDatasetId(datasetId: string | undefined): string | undefined {
  if (!datasetId) return undefined;
  const m = String(datasetId).match(DATASET_ID_SOURCE);
  if (!m) return undefined;
  const s = m[1].toLowerCase();
  return s === "hf" ? "huggingface" : s;
}

export function buildToolPlanCheckInput(
  toolName: string,
  args: Record<string, unknown> | undefined,
): {
  eventType: AnalyticsEventType;
  source?: unknown;
  format?: unknown;
  metadata?: unknown;
  body?: unknown;
} {
  const a = args || {};
  const op = String(a.operation ?? "").trim().toLowerCase();

  switch (toolName) {
    case "unified_dataset_api": {
      if (op === "providers") {
        return {
          eventType: "dataset_search",
          body: { tool: "unified_dataset_api", operation: "providers" },
        };
      }
      if (op === "discover") {
        const src = normalizeProviderSource(String(a.source ?? "")) ?? inferSourceFromDatasetId(String(a.query ?? ""));
        return {
          eventType: "dataset_search",
          source: src,
          body: { tool: "unified_dataset_api", operation: "discover" },
          metadata: { source: a.source },
        };
      }
      if (op === "download") {
        const ds = String(a.dataset_id ?? "");
        const src =
          normalizeProviderSource(String(a.source ?? "")) || inferSourceFromDatasetId(ds);
        return {
          eventType: "dataset_download",
          source: src,
          body: { tool: "unified_dataset_api", operation: "download", dataset_id: ds },
          metadata: { source: a.source },
        };
      }
      if (op === "info") {
        const ds = String(a.dataset_id ?? "");
        return {
          eventType: "dataset_search",
          source: inferSourceFromDatasetId(ds),
          body: { tool: "unified_dataset_api", operation: "info", dataset_id: ds },
        };
      }
      return {
        eventType: "dataset_search",
        body: { tool: "unified_dataset_api", operation: op || "unknown" },
      };
    }
    case "vesper_search": {
      const q = String(a.query ?? "");
      return {
        eventType: "dataset_search",
        source: inferSourceFromDatasetId(q),
        body: { tool: "vesper_search" },
      };
    }
    case "discover_datasets": {
      return {
        eventType: "dataset_search",
        source: normalizeProviderSource(String(a.source ?? "")),
        body: { tool: "discover_datasets" },
      };
    }
    case "download_dataset": {
      return {
        eventType: "dataset_download",
        source: normalizeProviderSource(String(a.source ?? "huggingface")),
        body: { tool: "download_dataset" },
      };
    }
    case "vesper_download_assets": {
      return {
        eventType: "dataset_download",
        source: normalizeProviderSource(String(a.source ?? "")),
        body: { tool: "vesper_download_assets" },
      };
    }
    case "get_dataset_info": {
      const ds = String(a.dataset_id ?? "");
      return {
        eventType: "dataset_search",
        source: inferSourceFromDatasetId(ds),
        body: { tool: "get_dataset_info" },
      };
    }
    case "vesper_web_find": {
      const sources = Array.isArray(a.sources) ? (a.sources as unknown[]) : [];
      const first = sources.length > 0 ? String(sources[0]).toLowerCase() : "github";
      return {
        eventType: "dataset_search",
        source: normalizeProviderSource(first) || first,
        body: { tool: "vesper_web_find" },
      };
    }
    case "vesper_extract_web":
    case "vesper.extract_web": {
      return {
        eventType: "dataset_search",
        source: "url",
        body: { tool: "vesper_extract_web" },
      };
    }
    case "vesper.fuse": {
      return {
        eventType: "data_processed",
        body: { tool: "fuse_datasets", operation: "web" },
        metadata: { tool: "fuse_datasets" },
      };
    }
    case "quality_analyze":
    case "analyze_quality":
    case "analyze_image_quality":
    case "analyze_media_quality":
    case "generate_quality_report": {
      const ds = String(a.dataset_id ?? a.path ?? "");
      return {
        eventType: "quality_analysis",
        source: inferSourceFromDatasetId(ds),
        body: { tool: toolName },
      };
    }
    case "preview_cleaning": {
      const ds = String(a.dataset_id ?? "");
      return {
        eventType: "quality_analysis",
        source: inferSourceFromDatasetId(ds),
        body: { tool: "preview_cleaning" },
      };
    }
    case "custom_clean": {
      const ds = String(a.dataset_id ?? "");
      return {
        eventType: "dataset_prepare",
        source: inferSourceFromDatasetId(ds),
        body: { tool: "custom_clean" },
        metadata: { tool: "custom_clean" },
      };
    }
    case "prepare_dataset": {
      const q = String(a.query ?? a.dataset_id ?? "");
      return {
        eventType: "dataset_prepare",
        source: inferSourceFromDatasetId(q),
        body: { tool: "prepare_dataset" },
      };
    }
    case "compare_datasets": {
      return {
        eventType: "data_processed",
        body: { tool: "compare_datasets" },
        metadata: { tool: "compare_datasets" },
      };
    }
    case "export_dataset": {
      const fmt = String(a.format ?? "feather").trim().toLowerCase();
      return {
        eventType: "export",
        format: fmt,
        source: inferSourceFromDatasetId(String(a.dataset_id ?? "")),
        body: {
          tool: "export_dataset",
          format: fmt,
          compression: a.compression,
          preview: a.preview,
          sample_rows: a.sample_rows,
          columns: a.columns,
        },
        metadata: {
          options: {
            compression: a.compression,
            sample_rows: a.sample_rows,
            columns: a.columns,
            preview: a.preview,
          },
        },
      };
    }
    case "vesper_convert_format": {
      const tf = String(a.target_format ?? "").trim().toLowerCase();
      return {
        eventType: "export",
        format: tf,
        body: { tool: "vesper_convert_format", format: tf },
      };
    }
    case "vesper_normalize_schema": {
      const of = String(a.output_format ?? "jsonl").trim().toLowerCase();
      return {
        eventType: "data_processed",
        format: of,
        body: { tool: "vesper_normalize_schema", format: of },
      };
    }
    case "fuse":
    case "fuse_datasets": {
      const outputFormat = String(a.output_format ?? "parquet").trim().toLowerCase();
      const compression = a.compression ? String(a.compression) : undefined;
      const preview = a.preview === true;
      return {
        eventType: "data_processed",
        format: outputFormat,
        body: {
          tool: "fuse_datasets",
          format: outputFormat,
          compression,
          preview,
        },
        metadata: {
          tool: "fuse_datasets",
          options: { compression, preview },
        },
      };
    }
    default:
      return {
        eventType: "dataset_search",
        body: { tool: toolName },
      };
  }
}
