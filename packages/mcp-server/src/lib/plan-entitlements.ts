/**
 * Mirrors `landing/lib/plan-entitlements.ts` — keep rules in sync when changing tiers.
 */

export type UserPlan = "free" | "pro" | "startup";

export type AnalyticsEventType =
  | "dataset_search"
  | "dataset_download"
  | "quality_analysis"
  | "data_processed"
  | "dataset_prepare"
  | "export";

const PRICING_URL = "https://getvesper.dev/pricing";

const FREE_ALLOWED_SOURCES = new Set(["huggingface", "openml", "s3", "local", "url"]);
const PRO_ONLY_TOOLS = new Set(["custom_clean"]);
const PRO_ONLY_DATASET_OPS = new Set(["compare_datasets", "fuse_datasets"]);

const ADVANCED_EXPORT_FORMATS = new Set(["feather", "jsonl", "arrow"]);

type CheckInput = {
  plan: UserPlan;
  eventType: AnalyticsEventType;
  source?: unknown;
  format?: unknown;
  metadata?: unknown;
  body?: unknown;
};

export type TierCheckResult =
  | { allowed: true }
  | { allowed: false; status: 403 | 429; code: string; message: string };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function readToolName(body: Record<string, unknown>, metadata: Record<string, unknown>): string {
  const candidates = [
    body.tool,
    body.operation,
    body.feature,
    body.action,
    metadata.tool,
    metadata.operation,
    metadata.feature,
    metadata.action,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeText(candidate);
    if (normalized) {
      return normalized;
    }
  }

  return "";
}

function hasAdvancedExportOptions(
  body: Record<string, unknown>,
  metadata: Record<string, unknown>,
  format: string,
): boolean {
  if (ADVANCED_EXPORT_FORMATS.has(format)) {
    return true;
  }

  const optionSources = [body, metadata, asRecord(metadata.options)];

  for (const source of optionSources) {
    if (!source || typeof source !== "object") {
      continue;
    }

    const compression = normalizeText(source.compression);
    if (compression && compression !== "uncompressed") {
      return true;
    }

    if (typeof source.sample_rows === "number" && source.sample_rows > 0) {
      return true;
    }

    if (Array.isArray(source.columns) && source.columns.length > 0) {
      return true;
    }

    if (source.preview === true) {
      return true;
    }
  }

  return false;
}

export function evaluatePlanEntitlements(input: CheckInput): TierCheckResult {
  if (input.plan !== "free") {
    return { allowed: true };
  }

  const body = asRecord(input.body);
  const metadata = asRecord(input.metadata);
  const source = normalizeText(input.source ?? body.source ?? metadata.source);
  const format = normalizeText(input.format ?? body.format ?? metadata.format);
  const toolName = readToolName(body, metadata);

  if (source && !FREE_ALLOWED_SOURCES.has(source)) {
    return {
      allowed: false,
      status: 403,
      code: "feature_locked_source",
      message: `Source '${source}' is a Pro feature. Free supports public sources only (huggingface, openml, s3). Upgrade at ${PRICING_URL}.`,
    };
  }

  if (PRO_ONLY_TOOLS.has(toolName)) {
    return {
      allowed: false,
      status: 403,
      code: "feature_locked_custom_clean",
      message: `custom_clean is available on Pro only. Upgrade at ${PRICING_URL}.`,
    };
  }

  if (PRO_ONLY_DATASET_OPS.has(toolName)) {
    return {
      allowed: false,
      status: 403,
      code: "feature_locked_fusion_compare",
      message: `${toolName} is available on Pro only. Upgrade at ${PRICING_URL}.`,
    };
  }

  if (toolName === "export_dataset" || toolName === "vesper_export" || input.eventType === "export") {
    if (hasAdvancedExportOptions(body, metadata, format)) {
      return {
        allowed: false,
        status: 403,
        code: "feature_locked_advanced_export",
        message: `Advanced export options are Pro-only. Free supports basic csv/parquet export. Upgrade at ${PRICING_URL}.`,
      };
    }
  }

  return { allowed: true };
}
