import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  evaluatePlanEntitlements,
  type UserPlan,
} from "./plan-entitlements.js";
import {
  buildToolPlanCheckInput,
  PLAN_GATE_EXEMPT_TOOLS,
} from "./plan-gate.js";

let supabaseClient: SupabaseClient | null = null;

function getSupabase(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    return null;
  }
  if (!supabaseClient) {
    supabaseClient = createClient(url, key);
  }
  return supabaseClient;
}

export function isPlanGateConfigured(): boolean {
  return getSupabase() !== null;
}

/**
 * When false, skip plan checks (local dev without Supabase).
 * Set VESPER_ENFORCE_PLAN=true to require API key + Supabase when testing locally.
 */
export function isPlanEnforcementEnabled(): boolean {
  if (process.env.VESPER_ENFORCE_PLAN === "0" || process.env.VESPER_ENFORCE_PLAN === "false") {
    return false;
  }
  return isPlanGateConfigured();
}

async function getUserPlanForUserId(userId: string): Promise<UserPlan> {
  const supabase = getSupabase();
  if (!supabase) {
    return "pro";
  }

  const { data, error } = await supabase
    .from("user_plans")
    .select("plan")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data?.plan) {
    return "free";
  }

  const plan = String(data.plan).toLowerCase();
  if (plan === "pro" || plan === "startup") {
    return plan as UserPlan;
  }

  return "free";
}

async function lookupUserByApiKey(apiKey: string): Promise<{ userId: string } | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("api_keys")
    .select("user_id, revoked_at")
    .eq("key", apiKey)
    .maybeSingle();

  if (error || !data?.user_id || data.revoked_at) {
    return null;
  }

  return { userId: data.user_id };
}

/** For analytics / profile sync — same lookup as plan gate. */
export async function resolveUserIdFromApiKey(apiKey: string): Promise<string | null> {
  const row = await lookupUserByApiKey(apiKey);
  return row?.userId ?? null;
}

export function getSupabaseAdminClient() {
  return getSupabase();
}

export type PlanGateResult = { ok: true } | { ok: false; message: string };

/**
 * Central gate: same rules as `landing/lib/plan-entitlements` + landing analytics ingest.
 */
export async function enforcePlanGateForTool(
  toolName: string,
  args: Record<string, unknown> | undefined,
): Promise<PlanGateResult> {
  if (PLAN_GATE_EXEMPT_TOOLS.has(toolName)) {
    return { ok: true };
  }

  if (!isPlanEnforcementEnabled()) {
    return { ok: true };
  }

  const rawArgs = args || {};
  const apiKey = String(rawArgs.api_key ?? process.env.VESPER_API_KEY ?? "").trim();

  if (!apiKey) {
    return {
      ok: false,
      message:
        "Plan enforcement is enabled (Supabase configured). Set `VESPER_API_KEY` in the MCP env or pass `api_key` on tool calls to your Vesper API key so your tier can be verified.",
    };
  }

  const user = await lookupUserByApiKey(apiKey);
  if (!user) {
    return {
      ok: false,
      message:
        "Invalid or revoked API key. Create a key in the Vesper profile and set VESPER_API_KEY or pass api_key on tool calls.",
    };
  }

  const plan = await getUserPlanForUserId(user.userId);
  const checkInput = buildToolPlanCheckInput(toolName, rawArgs);
  const ent = evaluatePlanEntitlements({
    plan,
    eventType: checkInput.eventType,
    source: checkInput.source,
    format: checkInput.format,
    metadata: checkInput.metadata,
    body: checkInput.body,
  });

  if (!ent.allowed) {
    return { ok: false, message: ent.message };
  }

  return { ok: true };
}
