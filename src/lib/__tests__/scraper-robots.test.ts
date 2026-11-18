import { describe, it, expect, beforeEach, vi } from "vitest";

const mockLookup = vi.fn();
vi.mock("node:dns/promises", () => ({
  default: { lookup: (...args: unknown[]) => mockLookup(...args) },
  lookup: (...args: unknown[]) => mockLookup(...args),
}));

import { isAllowedByRobots } from "../scraper/robots-check";

function mockFetchOnce(body: string, ok = true) {
  (global.fetch as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    ok,
    status: ok ? 200 : 404,
    headers: new Headers(),
    text: async () => body,
  });
}

describe("isAllowedByRobots", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    mockLookup.mockReset();
    mockLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  it("allows when robots.txt is unreachable on a valid public domain (fail-open)", async () => {
    (global.fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("ECONNREFUSED"),
    );
    // Use a unique origin so the in-module cache miss triggers a fetch.
    const result = await isAllowedByRobots(
      "https://robots-fail-open.test/article",
    );
    expect(result).toBe(true);
  });

  it("disallows a path explicitly blocked for *", async () => {
    mockFetchOnce("User-agent: *\nDisallow: /private/\n");
    const result = await isAllowedByRobots(
      "https://robots-disallow.test/private/secret",
    );
    expect(result).toBe(false);
  });

  it("allows paths outside the disallowed prefix", async () => {
    mockFetchOnce("User-agent: *\nDisallow: /admin/\n");
    const result = await isAllowedByRobots(
      "https://robots-allow-public.test/articles/123",
    );
    expect(result).toBe(true);
  });

  it("treats malformed, non-HTTP(S), and private URLs as disallowed (fail-closed)", async () => {
    expect(await isAllowedByRobots("not a url")).toBe(false);
    expect(await isAllowedByRobots("file:///etc/passwd")).toBe(false);
    expect(await isAllowedByRobots("http://127.0.0.1/admin")).toBe(false);
    expect(await isAllowedByRobots("http://[::1]/admin")).toBe(false);
    expect(await isAllowedByRobots("http://100.64.0.1/admin")).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("fails closed when DNS resolves to a private IP", async () => {
    mockLookup.mockResolvedValueOnce([{ address: "10.0.0.5", family: 4 }]);
    expect(await isAllowedByRobots("https://rebind.test/news")).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("respects the longest-match rule: Allow overrides Disallow when more specific", async () => {
    mockFetchOnce(
      "User-agent: *\nDisallow: /\nAllow: /public/\n",
    );
    const result = await isAllowedByRobots(
      "https://robots-longest.test/public/page",
    );
    expect(result).toBe(true);
  });
});
