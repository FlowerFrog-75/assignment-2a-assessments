// Which Anthropic key the AI uses: a school's own key if it chose one, else
// Kanavoogle's shared key (set on the System Status page, or ANTHROPIC_API_KEY
// on the server). With no key: "offline" (a scripted stand-in) with
// AI_OFFLINE_DEMO=on or in sample mode, otherwise "off".
import Anthropic from "@anthropic-ai/sdk";
import { sampleModeEnabled } from "../auth/session";
import { PlatformSettingsModel, SchoolModel } from "../db/models";
import { platformTenant, tenantContext, withTenant } from "../db/tenant";
import { decryptSecret } from "../security/secrets";

export type AiMode = "claude" | "offline" | "off";
/** Where the key in use came from. */
export type AiKeySource = "school" | "kanavoogle" | "server" | null;

export const OFFLINE_MODEL = "offline-demo";
export const DEFAULT_MODEL = "claude-opus-5-5";

function decrypted(stored: string | null | undefined, whose: string): string | null {
  if (!stored) return null;
  try {
    return decryptSecret(stored);
  } catch {
    // APP_SECRET changed since the key was saved: treat it as missing rather than break every page.
    console.warn(`[ai] ${whose} Anthropic key can't be decrypted (APP_SECRET changed?). Enter it again.`);
    return null;
  }
}

async function resolveAiKey(): Promise<{ source: AiKeySource; apiKey: string | null }> {
  if (tenantContext()?.kind === "school") {
    const school = await SchoolModel.findOne({}, { aiProvider: 1, anthropicApiKey: 1 }).sort({ createdAt: 1 }).lean();
    if (school?.aiProvider === "school") {
      const apiKey = decrypted(school.anthropicApiKey, "The school's");
      return { source: apiKey ? "school" : null, apiKey };
    }
  }
  return withTenant(platformTenant(), async () => {
    const settings = await PlatformSettingsModel.findOne({ key: "global" }, { anthropicApiKey: 1 }).lean();
    const stored = decrypted(settings?.anthropicApiKey, "Kanavoogle's");
    if (stored) return { source: "kanavoogle" as const, apiKey: stored };
    const fromServer = process.env.ANTHROPIC_API_KEY || null;
    return { source: fromServer ? ("server" as const) : null, apiKey: fromServer };
  });
}

export async function aiMode(): Promise<AiMode> {
  if ((await resolveAiKey()).apiKey) return "claude";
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
  const { source, apiKey } = await resolveAiKey();
  const mode: AiMode = apiKey ? "claude" : await aiMode();
  return {
    mode,
    model: mode === "claude" ? aiModel() : mode === "offline" ? OFFLINE_MODEL : null,
    label: mode === "claude" ? `Claude (${aiModel()})` : mode === "offline" ? "Offline demo (not real AI)" : "Not set up",
    keySource: mode === "claude" ? source : null,
  };
}

/** A client with the key for the current school (keys can differ between schools, so none is cached). */
export async function claudeClient(): Promise<Anthropic> {
  const { apiKey } = await resolveAiKey();
  if (!apiKey) throw new AiError(AI_OFF_TEXT);
  return new Anthropic({ apiKey, maxRetries: 2 });
}

export const AI_OFF_TEXT = "AI isn't set up. Kanavoogle can add an Anthropic API key on the System Status page, or a school administrator can add the school's own key in School Settings.";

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
  if (error instanceof Anthropic.AuthenticationError) return "The Anthropic API key was rejected. Check it in School Settings (the school's own key) or on Kanavoogle's System Status page.";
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
