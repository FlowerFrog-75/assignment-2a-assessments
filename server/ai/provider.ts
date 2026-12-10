// Mode: "claude" with ANTHROPIC_API_KEY, "offline" (scripted stand-in) with
// AI_OFFLINE_DEMO=on or in sample mode without a key, otherwise "off".
import Anthropic from "@anthropic-ai/sdk";
import process from "node:process";
import { sampleModeEnabled } from "../auth/session";
import { PlatformSettingsModel, SchoolModel } from "../db/models";
import { platformTenant, tenantContext, withTenant } from "../db/tenant";
import { decryptSecret } from "../security/secrets";

export type AiMode = "claude" | "offline" | "off";

export const OFFLINE_MODEL = "offline-demo";
export const DEFAULT_MODEL = "claude-opus-5-5";

type AiKeyConfig = {
  provider: "platform" | "school";
  apiKey: string | null;
};

async function resolveAiKey(): Promise<AiKeyConfig> {
  const tenant = tenantContext();

  // School-specific configuration
  if (tenant?.kind === "school") {
    const school = await SchoolModel.findOne()
      .sort({ createdAt: 1 })
      .select("+anthropicApiKey");

    const provider = school?.aiProvider ?? "platform";

    if (provider === "school") {
      return {
        provider: "school",
        apiKey: school?.anthropicApiKey
          ? decryptSecret(school.anthropicApiKey)
          : null,
      };
    }
  }

  // Platform configuration (also used when a school selects "platform")
  return await withTenant(platformTenant(), async () => {
    const settings = await PlatformSettingsModel.findOne({ key: "global" })
      .select("+anthropicApiKey");

    return {
      provider: "platform" as const,
      apiKey: settings?.anthropicApiKey
        ? decryptSecret(settings.anthropicApiKey)
        : process.env.ANTHROPIC_API_KEY || null,
    };
  });
}

export async function aiMode(): Promise<AiMode> {
  const { apiKey } = await resolveAiKey();

  if (apiKey) return "claude";
  if (process.env.AI_OFFLINE_DEMO === "on") return "offline";
  if (process.env.AI_OFFLINE_DEMO !== "off" && sampleModeEnabled()) return "offline";

  return "off";
}

export function aiModel(): string {
  return process.env.AI_MODEL || DEFAULT_MODEL;
}

export function validatorModel(): string {
  return process.env.AI_VALIDATOR_MODEL || aiModel();
}

export async function aiStatus() {
  const mode = await aiMode();

  return {
    mode,
    model: mode === "claude" ? aiModel() : mode === "offline" ? OFFLINE_MODEL : null,
    label:
      mode === "claude"
        ? `Claude (${aiModel()})`
        : mode === "offline"
          ? "Offline demo (not real AI)"
          : "Not set up",
  };
}

let client: Anthropic | null = null;
export async function claudeClient(): Promise<Anthropic> {
  const { apiKey } = await resolveAiKey();

  if (!apiKey) {
    throw new AiError("The selected AI provider has no API key configured.");
  }

  // Create a client for the selected provider. Do not cache globally:
  // different schools may have different API keys.
  return new Anthropic({
    apiKey,
    maxRetries: 2,
  });
}

const SERVER_FALLBACK_MODELS = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

/**
 * If the model declines a request on policy grounds, the API retries it on a
 * fallback model inside the same call. Only some models accept the parameter.
 */
export function fallbackFor(model: string) {
  if (!SERVER_FALLBACK_MODELS.has(model)) return {};
  return { betas: ["server-side-fallback-2026-07-01"] as Anthropic.Beta.AnthropicBeta[], fallbacks: "default" as const };
}

/** An error whose message is safe to show to the teacher. */
export class AiError extends Error {}

/** The reason the API gave, e.g. "Your credit balance is too low...". */
export function apiReason(error: InstanceType<typeof Anthropic.APIError>): string {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  const reason = body?.error?.message;
  return typeof reason === "string" ? reason.slice(0, 300) : "";
}

export function describeAiError(error: unknown): string {
  if (error instanceof AiError) return error.message;
  if (error instanceof Anthropic.APIError) {
    console.warn(`[ai] API error ${error.status ?? ""} (request ${error.requestID ?? "unknown"}): ${apiReason(error) || error.message}`);
  }
  if (error instanceof Anthropic.BadRequestError) {
    const reason = apiReason(error);
    if (/credit balance/i.test(reason)) return "The Anthropic account has run out of credit. Add credit in the Anthropic Console (Billing), then try again.";
    return reason ? `The AI service refused the request: ${reason}` : "The AI service refused the request (400).";
  }
  if (error instanceof Anthropic.AuthenticationError) return "The AI key was rejected. Check ANTHROPIC_API_KEY on the server.";
  if (error instanceof Anthropic.PermissionDeniedError) return "The AI key doesn't have access to this model. Check AI_MODEL on the server.";
  if (error instanceof Anthropic.NotFoundError) return "The AI model wasn't found. Check AI_MODEL on the server.";
  if (error instanceof Anthropic.RateLimitError) return "The AI service is busy. Try again in a minute.";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "The AI took too long to answer. Try again, or ask for fewer questions.";
  if (error instanceof Anthropic.APIConnectionError) return "Couldn't reach the AI service. Check the server's internet connection.";
  if (error instanceof Anthropic.APIError) {
    const reason = apiReason(error);
    return `The AI service returned an error (${error.status})${reason ? `: ${reason}` : ""}. Try again later.`;
  }
  return error instanceof Error ? error.message : "The AI request failed";
}

type StopInfo = { stop_reason: string | null; stop_details?: { category?: string | null } | null };

/** Call before using a response's content. */
export function checkStop(response: StopInfo) {
  if (response.stop_reason === "refusal") {
    console.warn(`[ai] request declined (category: ${response.stop_details?.category ?? "none"})`);
    throw new AiError("The AI declined this request. Try rewording the topic.");
  }
  if (response.stop_reason === "max_tokens") {
    throw new AiError("The AI's answer was cut off. Try asking for fewer questions at once.");
  }
}

export type Usage = { inputTokens: number; outputTokens: number };

export function addUsage(total: Usage, usage?: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null) {
  if (!usage) return;
  total.inputTokens += (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  total.outputTokens += usage.output_tokens ?? 0;
}

/** Word overlap (Jaccard) between two texts, 0 to 1. */
export function similarity(a: string, b: string): number {
  const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2));
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w)) common += 1;
  return common / (x.size + y.size - common);
}
