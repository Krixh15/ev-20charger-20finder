import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, getCsrfCookie } from "./api";
import { canRequestWithdrawal } from "./wallet";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("getCsrfCookie", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null when document is unavailable", () => {
    vi.stubGlobal("document", undefined);
    expect(getCsrfCookie()).toBeNull();
  });

  it("extracts and decodes csrftoken from document.cookie", () => {
    vi.stubGlobal("document", { cookie: "theme=dark; csrftoken=tok%20123; sessionid=xyz" });
    expect(getCsrfCookie()).toBe("tok 123");
  });
});

describe("apiFetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("attaches X-CSRFToken on POST requests and includes credentials", async () => {
    vi.stubGlobal("document", { cookie: "csrftoken=abc123" });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ user: { id: 1 } }));
    vi.stubGlobal("fetch", fetchMock);

    const data = await apiFetch<{ user: { id: number } }>("/api/auth/login/", {
      method: "POST",
      body: JSON.stringify({ email: "driver@example.com", password: "secret" }),
    });

    expect(data).toEqual({ user: { id: 1 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/auth/login/");
    expect(init.credentials).toBe("include");
    const headers = new Headers(init.headers);
    expect(headers.get("X-CSRFToken")).toBe("abc123");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("fetches /api/auth/csrf/ before unsafe requests when csrftoken cookie is missing", async () => {
    vi.stubGlobal("document", { cookie: "" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ csrfToken: "fresh-token" }))
      .mockResolvedValueOnce(jsonResponse({ status: "ok" }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/auth/logout/", { method: "POST" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/auth/csrf/");
    expect((fetchMock.mock.calls[0][1] as RequestInit).credentials).toBe("include");

    const [, postInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(postInit.credentials).toBe("include");
    expect(new Headers(postInit.headers).get("X-CSRFToken")).toBe("fresh-token");
  });

  it("reads rotated csrftoken cookie fresh on every unsafe request", async () => {
    const doc = { cookie: "csrftoken=first-token" };
    vi.stubGlobal("document", doc);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: "OTP sent" }))
      .mockResolvedValueOnce(jsonResponse({ user: { id: 2 } }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/auth/signup/", {
      method: "POST",
      body: JSON.stringify({ email: "a@example.com" }),
    });
    doc.cookie = "csrftoken=rotated-token";
    await apiFetch("/api/auth/verify-otp/", {
      method: "POST",
      body: JSON.stringify({ email: "a@example.com", otp: "123456" }),
    });

    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("X-CSRFToken")).toBe(
      "first-token",
    );
    expect(new Headers(fetchMock.mock.calls[1][1].headers).get("X-CSRFToken")).toBe(
      "rotated-token",
    );
  });

  it("does not attach X-CSRFToken on GET requests but still includes credentials", async () => {
    vi.stubGlobal("document", { cookie: "csrftoken=abc123" });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ user: { id: 1 } }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/api/auth/me/");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).get("X-CSRFToken")).toBeNull();
  });

  it("throws ApiError with detail message on error response", async () => {
    vi.stubGlobal("document", { cookie: "csrftoken=abc123" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ detail: "Invalid email or password." }, 401)),
    );

    await expect(
      apiFetch("/api/auth/login/", {
        method: "POST",
        body: JSON.stringify({ email: "a@example.com", password: "wrong" }),
      }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Invalid email or password.",
    });
  });

  it("parses DRF field error arrays into ApiError.fields and readable message", async () => {
    vi.stubGlobal("document", { cookie: "csrftoken=abc123" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            email: ["A user with that email already exists."],
            password: ["This password is too common."],
          },
          400,
        ),
      ),
    );

    let caught: unknown;
    try {
      await apiFetch("/api/auth/signup/", {
        method: "POST",
        body: JSON.stringify({}),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    const apiErr = caught as ApiError;
    expect(apiErr.status).toBe(400);
    expect(apiErr.message).toBe("A user with that email already exists.");
    expect(apiErr.fields).toEqual({
      email: ["A user with that email already exists."],
      password: ["This password is too common."],
    });
  });

  it("returns undefined for 204 No Content responses", async () => {
    vi.stubGlobal("document", { cookie: "csrftoken=abc123" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    const result = await apiFetch<void>("/api/host/chargers/1/", { method: "DELETE" });
    expect(result).toBeUndefined();
  });
});

describe("canRequestWithdrawal", () => {
  it("validates minimum ₹100 withdrawal and caps at withdrawable balance", () => {
    expect(canRequestWithdrawal(99, 500)).toBe(false);
    expect(canRequestWithdrawal(501, 500)).toBe(false);
    expect(canRequestWithdrawal(250, 500)).toBe(true);
  });

  it("handles exact boundaries, string amounts, and invalid values", () => {
    expect(canRequestWithdrawal(100, 100)).toBe(true);
    expect(canRequestWithdrawal(100.01, 100)).toBe(false);
    expect(canRequestWithdrawal("100.50", "100.50")).toBe(true);
    expect(canRequestWithdrawal("100.123", 500)).toBe(false);
    expect(canRequestWithdrawal("", 500)).toBe(false);
    expect(canRequestWithdrawal(-100, 500)).toBe(false);
    expect(canRequestWithdrawal(Number.NaN, 500)).toBe(false);
    expect(canRequestWithdrawal(100, Number.NaN)).toBe(false);
    expect(canRequestWithdrawal(100, 99.99)).toBe(false);
  });
});
