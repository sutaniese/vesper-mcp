import { redact, keyEnv } from "../config/keys.js";
import { result, type Result } from "../core/contracts.js";
export class HttpError extends Error {
  constructor(
    public status: number,
    public url: string,
    public retryAfter?: string,
    public body?: any
  ) {
    super(`${new URL(url).hostname}: HTTP ${status}`);
  }
}
export class DownloadLimitError extends Error {
  constructor(
    public limit: number,
    public observed: number
  ) {
    super(`Download exceeds max_bytes=${limit} (at least ${observed} bytes).`);
  }
}
export class SourceProblem extends Error {
  constructor(
    message: string,
    public provider: string,
    public details: {
      requires_key?: {
        provider: string;
        signup_url: string;
        command: string;
        env_vars?: string[];
      };
      gated?: boolean;
      rate_limited?: boolean;
      requires_confirmation?: Record<string, unknown>;
      url?: string;
      related_datasets?: unknown[];
    } = {}
  ) {
    super(message);
  }
}
export const signup: Record<string, string> = {
  huggingface: "https://huggingface.co/settings/tokens",
  github: "https://github.com/settings/tokens",
  kaggle: "https://www.kaggle.com/settings",
  tavily: "https://app.tavily.com",
  brave: "https://api.search.brave.com/app/keys",
  exa: "https://dashboard.exa.ai/api-keys",
  firecrawl: "https://www.firecrawl.dev/app/api-keys",
  "semantic-scholar": "https://www.semanticscholar.org/product/api",
};
export function missingKey(
  provider: string,
  env_vars: string[] = keyEnv[provider] || []
) {
  const command = `vespermcp keys set ${provider === "huggingface" ? "hf" : provider}`;
  return new SourceProblem(
    `Source ${provider} requires a key. Get one at ${signup[provider]} and run ${command}.`,
    provider,
    {
      requires_key: {
        provider,
        signup_url: signup[provider] || "",
        command,
        env_vars,
      },
    }
  );
}
export function gated(id: string) {
  const url = `https://huggingface.co/datasets/${id}`;
  return new SourceProblem(
    `Gated dataset, accept terms at ${url} and set HF_TOKEN (or run vespermcp keys set hf). If a token is already configured, check its permissions.`,
    "huggingface",
    {
      gated: true,
      url,
      requires_key: {
        provider: "huggingface",
        signup_url: signup.huggingface,
        command: "vespermcp keys set hf",
        env_vars: ["HF_TOKEN"],
      },
    }
  );
}
export function partialProblem(error: unknown): Result | null {
  if (!(error instanceof SourceProblem)) return null;
  const message = redact(error.message);
  return {
    ...result(
      { ...error.details, provider: error.provider },
      [],
      [message],
      null
    ),
    status: "partial",
    error: message,
    ...error.details,
  };
}
