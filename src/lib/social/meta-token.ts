/**
 * Shared helpers for inspecting, exchanging, and refreshing Meta / Threads
 * access tokens without leaking raw tokens in logs or error strings.
 */

const GRAPH_BASE = "https://graph.facebook.com/v21.0";
const THREADS_GRAPH_BASE = "https://graph.threads.net";
const DEFAULT_TIMEOUT_MS = 15_000;
const SHORT_LIVED_THRESHOLD_MS = 7 * 86_400_000; // < 7 days remaining → treat USER token as short-lived

export interface MetaGraphErrorPayload {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
}

export interface MetaGranularScope {
  scope?: string;
  target_ids?: string[];
}

export interface MetaTokenInspection {
  expiresAt: Date | null;
  isValid: boolean | null;
  neverExpires: boolean;
  tokenType: string | null;
  isExpiredOrInvalid: boolean;
  errorCode: number | null;
  error?: string;
  granularScopes?: MetaGranularScope[];
}

export interface TokenExchangeResult {
  ok: boolean;
  accessToken?: string;
  expiresInSeconds?: number;
  expiresAt?: Date;
  errorCode?: number | null;
  isTokenExpired?: boolean;
  error?: string;
}

interface DebugTokenResponse {
  data?: {
    is_valid?: boolean;
    expires_at?: number; // Unix seconds; 0 = never expires
    scopes?: string[];
    granular_scopes?: MetaGranularScope[];
    app_id?: string;
    type?: string;
    error?: MetaGraphErrorPayload;
  };
  error?: MetaGraphErrorPayload;
}

interface OAuthTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: MetaGraphErrorPayload;
}

/**
 * Returns a Meta App Access Token (`APP_ID|APP_SECRET`) when both env vars are
 * configured, or null otherwise. Prefer this for /debug_token so an expired
 * user/page token still yields a structured `is_valid: false` response.
 */
export function getMetaAppAccessToken(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) return null;
  return `${appId}|${appSecret}`;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<{ ok: boolean; status: number; json: T | null }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    const json = (await res.json().catch(() => null)) as T | null;
    return { ok: res.ok, status: res.status, json };
  } finally {
    clearTimeout(timeout);
  }
}

function sanitizeErrorMessage(msg: string, secretToRedact?: string): string {
  let out = msg;
  if (secretToRedact && secretToRedact.length >= 8) {
    out = out.split(secretToRedact).join("[REDACTED]");
  }
  return out;
}

/**
 * Inspect an Instagram / Facebook access token via Graph `/debug_token`.
 */
export async function inspectMetaToken(
  accessToken: string,
  opts?: { appAccessToken?: string | null; timeoutMs?: number },
): Promise<MetaTokenInspection> {
  const authToken = opts?.appAccessToken || accessToken;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const url = `${GRAPH_BASE}/debug_token?input_token=${encodeURIComponent(accessToken)}&access_token=${encodeURIComponent(authToken)}`;

  try {
    const { ok, status, json } = await fetchJsonWithTimeout<DebugTokenResponse>(url, timeoutMs);
    if (!ok || json?.error) {
      const code = json?.error?.code ?? null;
      const rawMsg = json?.error?.message || `HTTP ${status}`;
      const isExpired = code === 190;
      return {
        expiresAt: null,
        isValid: isExpired ? false : null,
        neverExpires: false,
        tokenType: null,
        isExpiredOrInvalid: isExpired,
        errorCode: code,
        error: sanitizeErrorMessage(rawMsg, accessToken),
      };
    }

    const data = json?.data;
    if (!data) {
      return {
        expiresAt: null,
        isValid: null,
        neverExpires: false,
        tokenType: null,
        isExpiredOrInvalid: false,
        errorCode: null,
        error: "Empty debug_token data",
      };
    }

    const isValid = typeof data.is_valid === "boolean" ? data.is_valid : null;
    const tokenType = typeof data.type === "string" ? data.type : null;
    const expiresAtUnix = typeof data.expires_at === "number" ? data.expires_at : 0;
    const expiresAt = expiresAtUnix > 0 ? new Date(expiresAtUnix * 1000) : null;
    const neverExpires = expiresAtUnix === 0 && isValid !== false;
    const dataErrCode = data.error?.code ?? null;
    const dataErrMsg = data.error?.message
      ? sanitizeErrorMessage(data.error.message, accessToken)
      : undefined;
    const isPastExpiry = expiresAt !== null && expiresAt.getTime() <= Date.now();
    const isExpiredOrInvalid = isValid === false || dataErrCode === 190 || isPastExpiry;

    return {
      expiresAt,
      isValid,
      neverExpires,
      tokenType,
      isExpiredOrInvalid,
      errorCode: dataErrCode,
      error: dataErrMsg ?? (isValid === false ? "Token is invalid or revoked" : undefined),
      granularScopes: Array.isArray(data.granular_scopes) ? data.granular_scopes : undefined,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      expiresAt: null,
      isValid: null,
      neverExpires: false,
      tokenType: null,
      isExpiredOrInvalid: false,
      errorCode: null,
      error: sanitizeErrorMessage(rawMsg, accessToken),
    };
  }
}

/**
 * Only auto-exchange when we positively know the token is a valid short-lived
 * USER token (<7 days left). Never risk running fb_exchange_token on a PAGE or
 * SYSTEM_USER never-expiring token.
 */
export function shouldAutoExchangeMetaUserToken(
  info: MetaTokenInspection,
  nowMs = Date.now(),
): boolean {
  if (info.isValid !== true) return false;
  if (info.tokenType?.toUpperCase() !== "USER") return false;
  if (!info.expiresAt) return false;
  return info.expiresAt.getTime() - nowMs < SHORT_LIVED_THRESHOLD_MS;
}

/**
 * Exchange a short-lived Meta User Access Token for a 60-day long-lived token.
 */
export async function exchangeMetaLongLivedToken(
  shortLivedToken: string,
  opts?: { appId?: string; appSecret?: string; timeoutMs?: number },
): Promise<TokenExchangeResult> {
  const appId = (opts?.appId ?? process.env.META_APP_ID)?.trim();
  const appSecret = (opts?.appSecret ?? process.env.META_APP_SECRET)?.trim();
  if (!appId || !appSecret) {
    return {
      ok: false,
      errorCode: null,
      error: "META_APP_ID atau META_APP_SECRET belum dikonfigurasi.",
    };
  }

  const params = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: shortLivedToken,
  });
  const url = `${GRAPH_BASE}/oauth/access_token?${params.toString()}`;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  try {
    const { ok, status, json } = await fetchJsonWithTimeout<OAuthTokenResponse>(url, timeoutMs);
    if (!ok || json?.error || !json?.access_token) {
      const code = json?.error?.code ?? null;
      const rawMsg = json?.error?.message || `HTTP ${status}`;
      return {
        ok: false,
        errorCode: code,
        isTokenExpired: code === 190,
        error: sanitizeErrorMessage(rawMsg, shortLivedToken),
      };
    }

    const expiresInSeconds = typeof json.expires_in === "number" ? json.expires_in : undefined;
    const expiresAt = expiresInSeconds ? new Date(Date.now() + expiresInSeconds * 1000) : undefined;
    return {
      ok: true,
      accessToken: json.access_token,
      expiresInSeconds,
      expiresAt,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: null,
      error: sanitizeErrorMessage(rawMsg, shortLivedToken),
    };
  }
}

/**
 * Refresh a valid Threads long-lived token (must be >=24h old and not expired)
 * for another 60 days via `th_refresh_token`.
 */
export async function refreshThreadsLongLivedToken(
  accessToken: string,
  opts?: { timeoutMs?: number },
): Promise<TokenExchangeResult> {
  const params = new URLSearchParams({
    grant_type: "th_refresh_token",
    access_token: accessToken,
  });
  const url = `${THREADS_GRAPH_BASE}/refresh_access_token?${params.toString()}`;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  try {
    const { ok, status, json } = await fetchJsonWithTimeout<OAuthTokenResponse>(url, timeoutMs);
    if (!ok || json?.error || !json?.access_token) {
      const code = json?.error?.code ?? null;
      const rawMsg = json?.error?.message || `HTTP ${status}`;
      return {
        ok: false,
        errorCode: code,
        isTokenExpired: code === 190,
        error: sanitizeErrorMessage(rawMsg, accessToken),
      };
    }

    const expiresInSeconds = typeof json.expires_in === "number" ? json.expires_in : 5_184_000;
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    return {
      ok: true,
      accessToken: json.access_token,
      expiresInSeconds,
      expiresAt,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: null,
      error: sanitizeErrorMessage(rawMsg, accessToken),
    };
  }
}
