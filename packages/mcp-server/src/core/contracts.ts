export type FileResult = {
  path: string;
  rows: number | null;
  split?: string;
  config?: string;
  bytes?: number;
};
export type Result = {
  status: "queued" | "succeeded" | "partial" | "failed";
  warnings: string[];
  files: FileResult[];
  next_tool: string | null;
  job_id?: string;
  state?: string;
  data?: Record<string, any>;
  error?: string;
  requires_key?: {
    provider: string;
    signup_url: string;
    command: string;
    env_vars?: string[];
  };
  gated?: boolean;
  url?: string;
  related_datasets?: unknown[];
  requires_confirmation?: Record<string, unknown>;
};
export function result(
  data: Record<string, any> = {},
  files: FileResult[] = [],
  warnings: string[] = [],
  next_tool: string | null = null
): Result {
  return {
    status: warnings.length ? "partial" : "succeeded",
    warnings,
    files,
    next_tool,
    data,
  };
}
export function response(value: Result) {
  const summary =
    value.error ||
    (value.job_id
      ? `Job ${value.job_id}: ${value.state}.`
      : `${value.status}: ${value.files.length} file(s).${value.data?.stats ? ` ${value.data.stats.rows} rows analyzed.` : ""}${value.data?.results ? ` ${value.data.results.length} dataset(s).` : ""}`);
  return {
    structuredContent: value as unknown as Record<string, unknown>,
    content: [{ type: "text" as const, text: summary }],
    ...(value.status === "failed" ? { isError: true } : {}),
  };
}
export const outputSchema = {
  type: "object" as const,
  required: ["status", "warnings", "files", "next_tool"],
  properties: {
    status: { enum: ["queued", "succeeded", "partial", "failed"] },
    warnings: { type: "array", items: { type: "string" } },
    files: {
      type: "array",
      items: {
        type: "object",
        required: ["path", "rows"],
        properties: {
          path: { type: "string" },
          rows: { type: ["integer", "null"] },
        },
      },
    },
    next_tool: { type: ["string", "null"] },
  },
};
