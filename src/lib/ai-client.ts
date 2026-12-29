import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "./prisma";
import { decryptSecret } from "./crypto-secrets";
import { recordAiUsage } from "./ai-usage";

/**
 * Shared AI client for Kartawarta.
 * Primary provider: Anthropic Claude Haiku 4.5.
 * Fallback: DeepSeek (deepseek-chat).
 *
 * Usage:
 *   const { text } = await callAI({
 *     feature: "article_draft",
 *     userPrompt: "Tulis draft artikel...",
 *     userId: session.user.id,
 *   });
 */

export type AIFeature =
  | "article_draft"
  | "seo_title"
  | "seo_description"
  | "sorotan"
  | "faq"
  | "social_caption"
  | "tag_research"
  | "bulk_tags"
  | "polling"
  | "clip_selection"
  | "test";

export interface CallAIOptions {
  feature: AIFeature;
  systemPrompt?: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
  userId?: string;
  articleTitle?: string;
  forceProvider?: "anthropic" | "deepseek" | "qwen" | "omniroute";
  /** Override the 60s default per-call timeout (ms). */
  timeoutMs?: number;
  /** Enable web search grounding (supported by Qwen & DashScope). */
  enableSearch?: boolean;
  /** Override default model (e.g. qwen-max vs qwen-plus). */
  modelOverride?: string;
}

export interface CallAIResult {
  text: string;
  provider: "anthropic" | "deepseek" | "qwen" | "omniroute";
  model?: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  durationMs: number;
  sources?: Array<{ title: string | null; url: string; date: string | null }>;
}

const DEFAULT_MAX_TOKENS = 1000;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_TIMEOUT_MS = 60_000;
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || "claude-haiku-4-5";
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || "deepseek-chat";
const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
const QWEN_MODEL = process.env.QWEN_MODEL || "qwen-max";
const QWEN_DEFAULT_ENDPOINT =
  "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions";
const OMNIROUTE_DEFAULT_BASE_URL =
  process.env.OMNIROUTE_BASE_URL || "http://127.0.0.1:20128/v1";
const OMNIROUTE_DEFAULT_MODEL = process.env.OMNIROUTE_MODEL || "auto/best-free";
const DEFAULT_SYSTEM_PROMPT =
  "Kamu adalah asisten AI untuk Kartawarta — media berita digital Bandung dengan fokus bisnis, ekonomi, pemerintahan, dan hukum, plus topik general (olahraga, hiburan, teknologi, pendidikan, kesehatan, lingkungan). Jawab dalam Bahasa Indonesia.";

type Provider = "anthropic" | "deepseek" | "qwen" | "omniroute";

/**
 * Decide whether an Anthropic error should trigger DeepSeek fallback.
 *
 * Retryable (fallback OK): transient network/server failures, auth/quota
 * issues that won't be different on a fresh call to the same provider.
 *
 * Not retryable (re-throw): 400 Bad Request — the prompt itself is malformed,
 * so DeepSeek will likely fail the same way and we'd be paying for a useless
 * second call (and risking generation of misleading output).
 */
export function isRetryable(err: unknown): boolean {
  const msg =
    err instanceof Error ? err.message : typeof err === "string" ? err : String(err);

  // 400 Bad Request — prompt-level issue. Do NOT fallback.
  // Match early so it wins over the broad 4xx-ish patterns below.
  if (/\b400\b|bad request|invalid prompt|invalid_request_error/i.test(msg)) {
    return false;
  }

  // Network / aborted / timeout — retry.
  if (/ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed/i.test(msg)) {
    return true;
  }
  if (/AbortError|aborted|timeout|timed out/i.test(msg)) return true;

  // 5xx server-side — retry.
  if (/\b50\d\b|internal server error|service unavailable|bad gateway|gateway timeout/i.test(msg)) {
    return true;
  }

  // 401/403 — token issue. DeepSeek has its own key, so fallback is meaningful.
  if (/\b401\b|\b403\b|invalid api key|unauthorized|forbidden|authentication/i.test(msg)) {
    return true;
  }

  // 429 — rate limit / quota. Fallback to DeepSeek is the whole point.
  if (/\b429\b|rate limit|rate_limit|quota|overloaded/i.test(msg)) {
    return true;
  }

  // Unknown / SDK-internal — conservatively retry.
  return true;
}

/**
 * Read API key for a provider from SystemSetting, fallback to env var.
 * Returns null if neither source has a value.
 */
async function getApiKey(provider: Provider): Promise<string | null> {
  const settingKey =
    provider === "anthropic"
      ? "anthropic_api_key"
      : provider === "deepseek"
      ? "deepseek_api_key"
      : provider === "omniroute"
      ? "omniroute_api_key"
      : "qwen_api_key";
  const envKey =
    provider === "anthropic"
      ? "ANTHROPIC_API_KEY"
      : provider === "deepseek"
      ? "DEEPSEEK_API_KEY"
      : provider === "omniroute"
      ? "OMNIROUTE_API_KEY"
      : "QWEN_API_KEY";

  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: settingKey },
    });
    if (setting?.value && setting.value.trim().length > 0) {
      return decryptSecret(setting.value.trim());
    }
  } catch {
    // DB unavailable — fall through to env fallback.
  }

  const envValue = process.env[envKey];
  if (envValue && envValue.trim().length > 0) {
    return envValue.trim();
  }
  return null;
}

async function getQwenEndpoint(): Promise<string> {
  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: "qwen_endpoint" },
    });
    if (setting?.value && setting.value.trim().length > 0) {
      let url = setting.value.trim();
      if (!url.endsWith("/chat/completions")) {
        url = url.replace(/\/+$/, "") + "/chat/completions";
      }
      return url;
    }
  } catch {
    // ignore
  }
  return process.env.QWEN_ENDPOINT || QWEN_DEFAULT_ENDPOINT;
}

async function getQwenModel(): Promise<string> {
  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: "qwen_model" },
    });
    if (setting?.value && setting.value.trim().length > 0) {
      return setting.value.trim();
    }
  } catch {
    // ignore
  }
  return QWEN_MODEL;
}

interface OmniRouteConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string | null;
  model: string;
}

function normalizeChatCompletionsUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return `${OMNIROUTE_DEFAULT_BASE_URL}/chat/completions`;
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

async function getOmniRouteConfig(): Promise<OmniRouteConfig> {
  let enabled = process.env.OMNIROUTE_ENABLED === "true";
  let baseUrl = OMNIROUTE_DEFAULT_BASE_URL;
  let model = OMNIROUTE_DEFAULT_MODEL;
  let apiKey: string | null = process.env.OMNIROUTE_API_KEY?.trim() || null;

  try {
    const rows = await prisma.systemSetting.findMany({
      where: {
        key: {
          in: [
            "omniroute_enabled",
            "omniroute_base_url",
            "omniroute_api_key",
            "omniroute_model",
          ],
        },
      },
    });
    const map = new Map(rows.map((r) => [r.key, r.value?.trim() || ""]));
    if (map.has("omniroute_enabled")) {
      enabled = map.get("omniroute_enabled") === "true";
    }
    if (map.get("omniroute_base_url")) {
      baseUrl = map.get("omniroute_base_url")!;
    }
    if (map.get("omniroute_model")) {
      model = map.get("omniroute_model")!;
    }
    const rawKey = map.get("omniroute_api_key");
    if (rawKey) {
      apiKey = decryptSecret(rawKey);
    }
  } catch {
    // DB unavailable — keep env defaults
  }

  return { enabled, baseUrl, apiKey, model };
}

export async function getPrimaryProvider(): Promise<Provider> {
  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: "ai_primary_provider" },
    });
    if (setting?.value && setting.value.trim().length > 0) {
      const val = setting.value.trim().toLowerCase();
      if (
        val === "omniroute" ||
        val === "qwen" ||
        val === "deepseek" ||
        val === "anthropic"
      ) {
        return val as Provider;
      }
    }
  } catch {
    // ignore
  }
  const envVal = (process.env.AI_PRIMARY_PROVIDER || "").trim().toLowerCase();
  if (
    envVal === "omniroute" ||
    envVal === "qwen" ||
    envVal === "deepseek" ||
    envVal === "anthropic"
  ) {
    return envVal as Provider;
  }
  return "anthropic";
}

export async function getMaxTokens(): Promise<number> {
  try {
    const setting = await prisma.systemSetting.findUnique({
      where: { key: "ai_max_tokens" },
    });
    if (setting?.value && setting.value.trim().length > 0) {
      const parsed = parseInt(setting.value.trim(), 10);
      if (!isNaN(parsed) && parsed > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  const envVal = process.env.AI_MAX_TOKENS;
  if (envVal) {
    const parsed = parseInt(envVal, 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MAX_TOKENS;
}

export async function getGeneralSystemPrompt(customPrompt?: string): Promise<string> {
  let instructions = "";
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: "ai_writer_instructions" },
    });
    if (row?.value && row.value.trim().length > 0) {
      instructions = row.value.trim();
    } else {
      const legacyRow = await prisma.systemSetting.findUnique({
        where: { key: "perplexity_instructions" },
      });
      if (legacyRow?.value && legacyRow.value.trim().length > 0) {
        instructions = legacyRow.value.trim();
      }
    }
  } catch {
    // ignore
  }

  const base = customPrompt ?? DEFAULT_SYSTEM_PROMPT;
  if (instructions) {
    return `${base}\n\nArahan Penulis & Gaya Jurnalistik Tambahan:\n${instructions}`;
  }
  return base;
}

/**
 * Call Anthropic Claude via official SDK.
 */
async function callAnthropic(
  opts: CallAIOptions,
  apiKey: string,
): Promise<CallAIResult> {
  const client = new Anthropic({ apiKey });
  const start = Date.now();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const system = await getGeneralSystemPrompt(opts.systemPrompt);
  const maxTokens = opts.maxTokens ?? (await getMaxTokens());

  try {
    const response = await client.messages.create(
      {
        model: ANTHROPIC_MODEL,
        max_tokens: maxTokens,
        temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
        system,
        messages: [{ role: "user", content: opts.userPrompt }],
      },
      { signal: controller.signal },
    );

    let text = "";
    for (const block of response.content) {
      if (block.type === "text") {
        text += block.text;
      }
    }

    const inputTokens = response.usage?.input_tokens ?? 0;
    const outputTokens = response.usage?.output_tokens ?? 0;

    return {
      text: text.trim(),
      provider: "anthropic",
      model: ANTHROPIC_MODEL,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Call DeepSeek via raw fetch (OpenAI-compatible endpoint).
 */
async function callDeepSeek(
  opts: CallAIOptions,
  apiKey: string,
): Promise<CallAIResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const system = await getGeneralSystemPrompt(opts.systemPrompt);
  const maxTokens = opts.maxTokens ?? (await getMaxTokens());

  try {
    const response = await fetch(DEEPSEEK_ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL,
        messages: [
          {
            role: "system",
            content: system,
          },
          { role: "user", content: opts.userPrompt },
        ],
        max_tokens: maxTokens,
        temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `DeepSeek HTTP ${response.status}: ${body.slice(0, 300)}`,
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const text = data.choices?.[0]?.message?.content?.trim() ?? "";
    const inputTokens = data.usage?.prompt_tokens ?? 0;
    const outputTokens = data.usage?.completion_tokens ?? 0;

    return {
      text,
      provider: "deepseek",
      model: DEEPSEEK_MODEL,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Call Qwen (Alibaba Cloud Model Studio / DashScope) via raw fetch (OpenAI-compatible endpoint).
 */
export async function callQwen(
  opts: CallAIOptions,
  apiKey: string,
): Promise<CallAIResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const [endpoint, defaultModel, system, maxTokens] = await Promise.all([
    getQwenEndpoint(),
    getQwenModel(),
    getGeneralSystemPrompt(opts.systemPrompt),
    opts.maxTokens ?? getMaxTokens(),
  ]);

  const model = opts.modelOverride || defaultModel;

  try {
    const payload: Record<string, unknown> = {
      model,
      messages: [
        {
          role: "system",
          content: system,
        },
        { role: "user", content: opts.userPrompt },
      ],
      max_tokens: maxTokens,
      temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
    };

    if (opts.enableSearch) {
      payload.enable_search = true;
      payload.search_options = {
        enable_citation: true,
        enable_source: true,
      };
    }

    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `Qwen HTTP ${response.status}: ${body.slice(0, 300)}`,
      );
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      search_results?: Array<{ title?: string; url?: string; date?: string; site_name?: string }>;
      citations?: string[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const text = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) {
      throw new Error("Qwen returned an empty response");
    }
    const inputTokens = data.usage?.prompt_tokens ?? 0;
    const outputTokens = data.usage?.completion_tokens ?? 0;

    const sources: Array<{ title: string | null; url: string; date: string | null }> = [];
    if (Array.isArray(data.search_results)) {
      for (const s of data.search_results) {
        if (s?.url) {
          sources.push({
            title: s.title || s.site_name || null,
            url: s.url,
            date: s.date || null,
          });
        }
      }
    }
    if (sources.length === 0 && Array.isArray(data.citations)) {
      for (const url of data.citations) {
        if (url) sources.push({ title: null, url, date: null });
      }
    }

    return {
      text,
      provider: "qwen",
      model,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      durationMs: Date.now() - start,
      sources,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Call OmniRoute (self-hosted local AI gateway, OpenAI-compatible).
 */
export async function callOmniRoute(
  opts: CallAIOptions,
  cfg?: OmniRouteConfig,
): Promise<CallAIResult> {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const [resolvedCfg, system, maxTokens] = await Promise.all([
    cfg ? Promise.resolve(cfg) : getOmniRouteConfig(),
    getGeneralSystemPrompt(opts.systemPrompt),
    opts.maxTokens ?? getMaxTokens(),
  ]);

  const model = opts.modelOverride || resolvedCfg.model || OMNIROUTE_DEFAULT_MODEL;
  const endpoint = normalizeChatCompletionsUrl(resolvedCfg.baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (resolvedCfg.apiKey) {
    headers.Authorization = `Bearer ${resolvedCfg.apiKey}`;
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: opts.userPrompt },
        ],
        max_tokens: maxTokens,
        temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
      }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `OmniRoute HTTP ${response.status}: ${body.slice(0, 300)}`,
      );
    }

    const data = (await response.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const text = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) {
      throw new Error("OmniRoute returned an empty response");
    }
    const inputTokens = data.usage?.prompt_tokens ?? 0;
    const outputTokens = data.usage?.completion_tokens ?? 0;

    return {
      text,
      provider: "omniroute",
      model: data.model || model,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      durationMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fire-and-forget log to AIUsageLog. Errors are swallowed — logging must
 * never block or fail the caller.
 */
function logUsage(opts: CallAIOptions, result: CallAIResult): void {
  const model =
    result.model ||
    (result.provider === "anthropic"
      ? ANTHROPIC_MODEL
      : result.provider === "deepseek"
      ? DEEPSEEK_MODEL
      : result.provider === "omniroute"
      ? OMNIROUTE_DEFAULT_MODEL
      : QWEN_MODEL);
  // Route through the shared chokepoint so these rows ALSO get a frozen costIdr +
  // usdIdrRate (previously only Perplexity rows did), keeping the AI stats'
  // historical Rupiah consistent across providers. Fire-and-forget inside.
  recordAiUsage({
    userId: opts.userId ?? "system",
    userName: opts.userId ? "user" : "system",
    feature: opts.feature,
    provider: result.provider,
    model,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    totalTokens: result.totalTokens,
    articleTitle: opts.articleTitle,
  });
}

/**
 * Main entry point. Try Anthropic first, fall back to DeepSeek, then Qwen on failure.
 * If `forceProvider` is set, skip the fallback path and call only that provider.
 */
export async function callAI(opts: CallAIOptions): Promise<CallAIResult> {
  // Forced provider path — no fallback.
  if (opts.forceProvider === "anthropic") {
    const key = await getApiKey("anthropic");
    if (!key) {
      throw new Error(
        "AI provider 'anthropic' forced but no API key configured",
      );
    }
    const result = await callAnthropic(opts, key);
    logUsage(opts, result);
    return result;
  }
  if (opts.forceProvider === "deepseek") {
    const key = await getApiKey("deepseek");
    if (!key) {
      throw new Error(
        "AI provider 'deepseek' forced but no API key configured",
      );
    }
    const result = await callDeepSeek(opts, key);
    logUsage(opts, result);
    return result;
  }
  if (opts.forceProvider === "qwen") {
    const key = await getApiKey("qwen");
    if (!key) {
      throw new Error(
        "AI provider 'qwen' forced but no API key configured",
      );
    }
    const result = await callQwen(opts, key);
    logUsage(opts, result);
    return result;
  }
  if (opts.forceProvider === "omniroute") {
    const cfg = await getOmniRouteConfig();
    if (!cfg.baseUrl) {
      throw new Error(
        "AI provider 'omniroute' forced but no Base URL configured",
      );
    }
    const result = await callOmniRoute(opts, cfg);
    logUsage(opts, result);
    return result;
  }

  // Default path: dynamic primary provider order with fallback chain.
  const [primary, anthropicKey, deepseekKey, qwenKey, omniRouteCfg] =
    await Promise.all([
      getPrimaryProvider(),
      getApiKey("anthropic"),
      getApiKey("deepseek"),
      getApiKey("qwen"),
      getOmniRouteConfig(),
    ]);

  const providerOrder: Provider[] =
    primary === "omniroute"
      ? ["omniroute", "deepseek", "anthropic", "qwen"]
      : primary === "qwen"
      ? ["qwen", "omniroute", "anthropic", "deepseek"]
      : primary === "deepseek"
      ? ["deepseek", "omniroute", "anthropic", "qwen"]
      : ["anthropic", "omniroute", "deepseek", "qwen"];

  const keys: Record<Exclude<Provider, "omniroute">, string | null> = {
    anthropic: anthropicKey,
    deepseek: deepseekKey,
    qwen: qwenKey,
  };

  const callers: Record<Exclude<Provider, "omniroute">, (opts: CallAIOptions, key: string) => Promise<CallAIResult>> = {
    anthropic: callAnthropic,
    deepseek: callDeepSeek,
    qwen: callQwen,
  };

  const errors: string[] = [];

  for (const provider of providerOrder) {
    if (provider === "omniroute") {
      if (!omniRouteCfg.enabled) {
        if (primary === "omniroute") {
          errors.push("omniroute: disabled in settings");
        }
        continue;
      }
      try {
        const result = await callOmniRoute(opts, omniRouteCfg);
        logUsage(opts, result);
        return result;
      } catch (err) {
        if (!isRetryable(err)) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`omniroute: ${msg}`);
      }
      continue;
    }

    const key = keys[provider];
    if (key) {
      try {
        const result = await callers[provider](opts, key);
        logUsage(opts, result);
        return result;
      } catch (err) {
        if (!isRetryable(err)) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${provider}: ${msg}`);
      }
    } else {
      errors.push(`${provider}: no API key configured`);
    }
  }

  throw new Error(`AI providers exhausted: ${errors.join("; ")}`);
}
