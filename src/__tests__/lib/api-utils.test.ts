import { describe, it, expect } from "vitest";
import {
  ApiError,
  parsePagination,
  isSafeUrl,
  isPrivateOrReservedIp,
  safeUrlSchema,
  safeHttpUrlSchema,
} from "@/lib/api-utils";

describe("ApiError", () => {
  it("creates error with message and status code", () => {
    const error = new ApiError("Not found", 404);
    expect(error.message).toBe("Not found");
    expect(error.statusCode).toBe(404);
  });

  it("defaults to status 400", () => {
    const error = new ApiError("Bad request");
    expect(error.statusCode).toBe(400);
  });

  it("is an instance of Error", () => {
    const error = new ApiError("Test");
    expect(error).toBeInstanceOf(Error);
  });
});

describe("parsePagination", () => {
  it("falls back cleanly on NaN or negative params and caps maxLimit", () => {
    const p1 = parsePagination(new URLSearchParams("page=abc&limit=xyz"), {
      page: 1,
      limit: 20,
      maxLimit: 100,
    });
    expect(p1).toEqual({ page: 1, limit: 20, skip: 0 });

    const p2 = parsePagination(new URLSearchParams("page=-5&limit=5000"), {
      page: 1,
      limit: 20,
      maxLimit: 100,
    });
    expect(p2).toEqual({ page: 1, limit: 100, skip: 0 });

    const p3 = parsePagination(new URLSearchParams("page=3&limit=15"));
    expect(p3).toEqual({ page: 3, limit: 15, skip: 30 });
  });
});

describe("safeUrlSchema & SSRF IP checks", () => {
  it("allows http(s) and local /uploads/... while rejecting dangerous schemes", () => {
    expect(safeUrlSchema.safeParse("https://kartawarta.com/a.jpg").success).toBe(true);
    expect(safeUrlSchema.safeParse("/uploads/2026/img.webp").success).toBe(true);
    expect(safeUrlSchema.safeParse("javascript:alert(1)").success).toBe(false);
    expect(safeUrlSchema.safeParse("data:text/html,<script>").success).toBe(false);
    expect(safeUrlSchema.safeParse("file:///etc/passwd").success).toBe(false);
    expect(safeUrlSchema.safeParse("//evil.com/x.png").success).toBe(false);
    expect(safeUrlSchema.safeParse("/uploads/../secret").success).toBe(false);
    expect(safeHttpUrlSchema.safeParse("/uploads/img.png").success).toBe(false);
    expect(isSafeUrl("https://example.com")).toBe(true);
  });

  it("flags private, loopback, link-local, CGNAT, and IPv6 local addresses", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("0.0.0.0")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
  });
});
