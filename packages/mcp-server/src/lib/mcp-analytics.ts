import { getSupabaseAdminClient, resolveUserIdFromApiKey } from "./plan-resolve.js";
import {
  inferSourceFromDatasetId,
  normalizeProviderSource,
  PLAN_GATE_EXEMPT_TOOLS,
} from "./plan-gate.js";

type ToolResult = { content?: unknown[]; isError?: boolean };

/** Same idea as landing `AnalyticsEventType` + `dataset_prepare` for prepared datasets panel. */
type AnalyticsEventRowType =
  | "dataset_search"
  | "dataset_download"
  | "quality_analysis"
  | "data_processed"
  | "dataset_prepare"
  | "export";

function truncateDatasetName(raw: string): string {
  const t = raw.trim();
  if (!t) return "unknown";
  return t.length > 256 ? t.slice(0, 253) + "..." : t;
}

function pickDatasetName(args: Record<string, unknown>): string {
  const a = args || {};
  const candidates = [
    a.dataset_id,
    a.query,
    a.datasetId,
    a.url,
    a.file_path,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      return truncateDatasetName(c);
    }
  }
  return "unknown";
}

function pickSource(toolName: string, args: Record<string, unknown>): string | null {
  const a = args || {};
  const explicit = normalizeProviderSource(String(a.source ?? ""));
  if (explicit) return explicit;
  const fromId = inferSourceFromDatasetId(String(a.dataset_id ?? a.query ?? ""));
  if (fromId) return fromId;
  if (toolName === "vesper_web_find" && Array.isArray(a.sources) && a.sources.length > 0) {
    return String(a.sources[0]).toLowerCase();
  }
  return null;
}

function pickFormat(args: Record<string, unknown>): string | null {
  const a = args || {};
  const f = a.format ?? a.target_format ?? a.output_format;
  if (typeof f === "string" && f.trim()) return f.trim().toLowerCase().slice(0, 32);
  return null;
}

function mapToolToEvent(toolName: string): {
  event_type: AnalyticsEventRowType;
} {
  switch (toolName) {
    case "vesper_search":
    case "discover_datasets":
    case "vesper_web_find":
    case "vesper_extract_web":
    case "vesper.extract_web":
    case "get_dataset_info":
      return { event_type: "dataset_search" };
    case "download_dataset":
    case "vesper_download_assets":
      return { event_type: "dataset_download" };
    case "quality_analyze":
    case "analyze_quality":
    case "analyze_image_quality":
    case "analyze_media_quality":
    case "generate_quality_report":
    case "preview_cleaning":
      return { event_type: "quality_analysis" };
    case "prepare_dataset":
      return { event_type: "dataset_prepare" };
    case "export_dataset":
    case "vesper_convert_format":
      return { event_type: "export" };
    default:
      return { event_type: "data_processed" };
  }
}

function mapToolToEventWithArgs(toolName: string, args: Record<string, unknown>): { event_type: AnalyticsEventRowType } {
  if (toolName === "unified_dataset_api") {
    const op = String(args.operation ?? "").trim().toLowerCase();
    if (op === "discover" || op === "providers" || op === "info") {
      return { event_type: "dataset_search" };
    }
    if (op === "download") {
      return { event_type: "dataset_download" };
    }
  }
  return mapToolToEvent(toolName);
}

async function hasAnalyticsConsent(userId: string): Promise<boolean> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) return false;

  const { data, error } = await supabase
    .from("analytics_consent")
    .select("consented")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    return false;
  }

  return data?.consented === true;
}

/**
 * After each MCP tool call: insert one row into `analytics_events` (same table as
 * `/api/analytics/ingest` and the landing Operations tab) when the user has opted in
 * and `VESPER_API_KEY` / `api_key` resolves to a user.
 */
export async function recordMcpToolAnalyticsAfterCall(opts: {
  toolName: string;
  args: Record<string, unknown> | undefined;
  result: ToolResult;
}): Promise<void> {
  if (process.env.VESPER_DISABLE_MCP_ANALYTICS === "1" || process.env.VESPER_DISABLE_MCP_ANALYTICS === "true") {
    return;
  }

  const toolName = String(opts.toolName || "").trim();
  if (!toolName || PLAN_GATE_EXEMPT_TOOLS.has(toolName)) {
    return;
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return;
  }

  const args = opts.args || {};
  const apiKey = String(args.api_key ?? process.env.VESPER_API_KEY ?? "").trim();
  if (!apiKey) {
    return;
  }

  const userId = await resolveUserIdFromApiKey(apiKey);
  if (!userId) {
    return;
  }

  if (!(await hasAnalyticsConsent(userId))) {
    return;
  }

  const { event_type } = mapToolToEventWithArgs(toolName, args);
  const dataset_name = pickDatasetName(args);
  const source = pickSource(toolName, args);
  const format = pickFormat(args);

  const metadata: Record<string, unknown> = {
    mcp_tool: toolName,
    ok: opts.result !== undefined && opts.result.isError !== true,
  };
  if (opts.result?.isError) {
    const first = opts.result.content?.[0] as { text?: string } | undefined;
    if (first && typeof first.text === "string") {
      metadata.error_preview = first.text.slice(0, 500);
    }
  }

  const row = {
    user_id: userId,
    event_type,
    dataset_name,
    source: source || null,
    format: format || null,
    size_bytes: null as number | null,
    quality_score: null as number | null,
    metadata,
    created_at: new Date().toISOString(),
  };

  let { error } = await supabase.from("analytics_events").insert(row);

  // Older DBs may lack `dataset_prepare` in CHECK constraint — fall back.
  if (error && event_type === "dataset_prepare" && /check|constraint/i.test(error.message || "")) {
    ({ error } = await supabase.from("analytics_events").insert({
      ...row,
      event_type: "data_processed",
      metadata: { ...metadata, event_type_fallback: "dataset_prepare" },
    }));
  }

  if (error) {
    console.error("[mcp-analytics] insert failed:", error.message);
  }
}
