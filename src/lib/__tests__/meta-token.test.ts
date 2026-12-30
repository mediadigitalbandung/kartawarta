import { describe, it, expect, vi, afterEach } from "vitest";
import {
  getMetaAppAccessToken,
  inspectMetaToken,
  shouldAutoExchangeMetaUserToken,
  exchangeMetaLongLivedToken,
  refreshThreadsLongLivedToken,
} from "../social/meta-token";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("getMetaAppAccessToken", () => {
  it("returns appId|appSecret when both are present", () => {
    expect(
      getMetaAppAccessToken({ META_APP_ID: " 123 ", META_APP_SECRET: " sec " }),
    ).toBe("123|sec");
  });

  it("returns null when either env var is missing or empty", () => {
    expect(getMetaAppAccessToken({ META_APP_ID: "123", META_APP_SECRET: "" })).toBeNull();
    expect(getMetaAppAccessToken({ META_APP_ID: "", META_APP_SECRET: "sec" })).toBeNull();
    expect(getMetaAppAccessToken({})).toBeNull();
  });
});

describe("inspectMetaToken", () => {
  it("uses appAccessToken when provided and detects is_valid=false even with expires_at=0", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          is_valid: false,
          expires_at: 0,
          type: "PAGE",
          error: { code: 190, message: "Error validating access token: session invalidated" },
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await inspectMetaToken("SECRET_TOK_123456", {
      appAccessToken: "111|222",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain("access_token=111%7C222");
    expect(result.isValid).toBe(false);
    expect(result.neverExpires).toBe(false);
    expect(result.isExpiredOrInvalid).toBe(true);
    expect(result.errorCode).toBe(190);
    expect(result.expiresAt).toBeNull();
  });

  it("flags HTTP error code 190 as expired/invalid and redacts token from error", async () => {
    const rawToken = "EAAB_VERY_SECRET_TOKEN_9999";
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: {
          code: 190,
          message: `Token ${rawToken} has expired`,
        },
      }),
    }) as unknown as typeof fetch;

    const result = await inspectMetaToken(rawToken);
    expect(result.isExpiredOrInvalid).toBe(true);
    expect(result.isValid).toBe(false);
    expect(result.errorCode).toBe(190);
    expect(result.error).not.toContain(rawToken);
    expect(result.error).toContain("[REDACTED]");
  });

  it("marks valid never-expiring page token properly", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          is_valid: true,
          expires_at: 0,
          type: "PAGE",
        },
      }),
    }) as unknown as typeof fetch;

    const result = await inspectMetaToken("PAGE_TOKEN", { appAccessToken: "111|222" });
    expect(result.isValid).toBe(true);
    expect(result.neverExpires).toBe(true);
    expect(result.isExpiredOrInvalid).toBe(false);
    expect(result.expiresAt).toBeNull();
  });

  it("marks token with past expires_at as expired", async () => {
    const pastUnix = Math.floor((Date.now() - 86_400_000) / 1000);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          is_valid: true,
          expires_at: pastUnix,
          type: "USER",
        },
      }),
    }) as unknown as typeof fetch;

    const result = await inspectMetaToken("OLD_TOKEN");
    expect(result.isExpiredOrInvalid).toBe(true);
    expect(result.expiresAt).toBeInstanceOf(Date);
  });

  it("does not mark transient non-190 HTTP error as expired", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({
        error: { code: 2, message: "Service temporarily unavailable" },
      }),
    }) as unknown as typeof fetch;

    const result = await inspectMetaToken("SOME_TOKEN");
    expect(result.isExpiredOrInvalid).toBe(false);
    expect(result.isValid).toBeNull();
    expect(result.errorCode).toBe(2);
  });
});

describe("shouldAutoExchangeMetaUserToken", () => {
  const now = 1_700_000_000_000;

  it("returns true for valid short-lived USER token", () => {
    expect(
      shouldAutoExchangeMetaUserToken(
        {
          isValid: true,
          tokenType: "USER",
          expiresAt: new Date(now + 2 * 3_600_000),
          neverExpires: false,
          isExpiredOrInvalid: false,
          errorCode: null,
        },
        now,
      ),
    ).toBe(true);
  });

  it("returns false for PAGE, SYSTEM_USER, or long-lived USER token", () => {
    expect(
      shouldAutoExchangeMetaUserToken(
        {
          isValid: true,
          tokenType: "PAGE",
          expiresAt: new Date(now + 3_600_000),
          neverExpires: false,
          isExpiredOrInvalid: false,
          errorCode: null,
        },
        now,
      ),
    ).toBe(false);

    expect(
      shouldAutoExchangeMetaUserToken(
        {
          isValid: true,
          tokenType: "USER",
          expiresAt: new Date(now + 30 * 86_400_000),
          neverExpires: false,
          isExpiredOrInvalid: false,
          errorCode: null,
        },
        now,
      ),
    ).toBe(false);
  });
});

describe("exchangeMetaLongLivedToken", () => {
  it("exchanges short-lived token using fb_exchange_token", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "LONG_TOKEN", expires_in: 5_184_000 }),
    }) as unknown as typeof fetch;

    const res = await exchangeMetaLongLivedToken("SHORT_TOKEN", {
      appId: "app1",
      appSecret: "sec1",
    });
    expect(res.ok).toBe(true);
    expect(res.accessToken).toBe("LONG_TOKEN");
    expect(res.expiresAt).toBeInstanceOf(Date);
  });

  it("fails gracefully when credentials are missing", async () => {
    const res = await exchangeMetaLongLivedToken("SHORT_TOKEN", {
      appId: "",
      appSecret: "",
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("META_APP_ID");
  });
});

describe("refreshThreadsLongLivedToken", () => {
  it("refreshes valid Threads token", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "NEW_TH_TOKEN", expires_in: 5_184_000 }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await refreshThreadsLongLivedToken("OLD_TH_TOKEN");
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token",
    );
    expect(res.ok).toBe(true);
    expect(res.accessToken).toBe("NEW_TH_TOKEN");
    expect(res.expiresAt).toBeInstanceOf(Date);
  });

  it("surfaces code 190 as isTokenExpired", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: { code: 190, message: "Invalid OAuth access token." },
      }),
    }) as unknown as typeof fetch;

    const res = await refreshThreadsLongLivedToken("EXPIRED_TH");
    expect(res.ok).toBe(false);
    expect(res.isTokenExpired).toBe(true);
    expect(res.errorCode).toBe(190);
  });
});
