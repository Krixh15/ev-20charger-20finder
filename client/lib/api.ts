import type { CsrfResponse } from "@shared/api";

const UNSAFE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export class ApiError extends Error {
  status: number;
  fields?: Record<string, string[]>;

  constructor(status: number, message: string, fields?: Record<string, string[]>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fields = fields;
  }
}

export function getCsrfCookie(): string | null {
  if (typeof document === "undefined" || typeof document.cookie !== "string") {
    return null;
  }
  const cookies = document.cookie.split(";");
  for (const part of cookies) {
    const trimmed = part.trim();
    if (trimmed.startsWith("csrftoken=")) {
      const raw = trimmed.slice("csrftoken=".length);
      if (!raw) return null;
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

function parseErrorPayload(status: number, payload: unknown): ApiError {
  const fallback = `Request failed (${status})`;

  if (typeof payload === "string" && payload.trim()) {
    return new ApiError(status, payload.trim());
  }

  if (Array.isArray(payload)) {
    const messages = payload.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    return new ApiError(status, messages[0] ?? fallback);
  }

  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (typeof record.detail === "string" && record.detail.trim()) {
      return new ApiError(status, record.detail.trim());
    }

    const fields: Record<string, string[]> = {};
    let firstMessage: string | null = null;

    for (const [key, value] of Object.entries(record)) {
      if (Array.isArray(value)) {
        const msgs = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
        if (msgs.length > 0) {
          fields[key] = msgs;
          if (!firstMessage) firstMessage = msgs[0];
        }
      } else if (typeof value === "string" && value.trim()) {
        fields[key] = [value.trim()];
        if (!firstMessage) firstMessage = value.trim();
      }
    }

    if (firstMessage) {
      return new ApiError(status, firstMessage, Object.keys(fields).length > 0 ? fields : undefined);
    }
  }

  return new ApiError(status, fallback);
}

async function readJsonSafely(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType && !contentType.includes("json")) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function ensureCsrfToken(): Promise<string | null> {
  const response = await fetch("/api/auth/csrf/", {
    method: "GET",
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    const payload = await readJsonSafely(response);
    throw parseErrorPayload(response.status, payload);
  }
  const data = (await readJsonSafely(response)) as CsrfResponse | null;
  return getCsrfCookie() ?? data?.csrfToken ?? null;
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const headers = new Headers(options.headers);

  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  if (typeof options.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (UNSAFE_METHODS.has(method) && !headers.has("X-CSRFToken")) {
    const csrfToken = getCsrfCookie() ?? (await ensureCsrfToken());
    if (csrfToken) {
      headers.set("X-CSRFToken", csrfToken);
    }
  }

  const response = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: "include",
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const payload = await readJsonSafely(response);
  if (!response.ok) {
    throw parseErrorPayload(response.status, payload);
  }

  return payload as T;
}
