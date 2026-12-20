import { supabase } from "@/integrations/supabase/client";
import type { AppRole, ProfileDbRole } from "./roles";

const configuredBase = (import.meta.env["VITE_BACKEND_URL"] as string | undefined)?.trim();
const isProduction = import.meta.env.PROD === true;

/**
 * Backend base URL for the R4 security API.
 *
 * VITE_BACKEND_URL MUST be set to an HTTPS public backend URL for production
 * Android builds. A localhost / 127.0.0.1 default is deliberately NOT provided
 * here: a real phone cannot reach the development machine's loopback address,
 * which would otherwise produce blank or zero environmental values in the APK.
 *
 * In development (Vite dev server), a localhost fallback is tolerated with a
 * clear console warning so local iteration works. In production builds, an
 * invalid or missing URL throws at module load so the bad configuration is
 * caught before the APK is built.
 */
function validateBackendUrl(base: string | undefined): string {
  if (!base || base.trim().length === 0) {
    if (isProduction) {
      throw new Error(
        "VITE_BACKEND_URL is not set. Configure a public HTTPS backend URL for production builds.",
      );
    }
    console.warn(
      "[api] VITE_BACKEND_URL is not set; falling back to http://localhost:3001 for local development only. A real device cannot reach this address.",
    );
    return "http://localhost:3001";
  }
  const trimmed = base.trim().replace(/\/+$/, "");
  const lower = trimmed.toLowerCase();
  const isLoopback =
    lower.includes("localhost") || lower.includes("127.0.0.1");
  if (isLoopback && isProduction) {
    throw new Error(
      "VITE_BACKEND_URL must not point to localhost or 127.0.0.1 in production. A real device cannot reach the development machine's loopback address.",
    );
  }
  if (isLoopback && !isProduction) {
    console.warn(
      `[api] VITE_BACKEND_URL points to localhost/127.0.0.1 (${trimmed}); this works only for local development, not on a real device.`,
    );
    return trimmed;
  }
  if (!lower.startsWith("https://") && isProduction) {
    throw new Error(
      "VITE_BACKEND_URL must use HTTPS in production. Cleartext HTTP is not acceptable for a deployed mobile app.",
    );
  }
  return trimmed;
}

export const API_BASE_URL = validateBackendUrl(configuredBase);

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function getAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  token?: string | null;
  keepalive?: boolean;
}

/**
 * Calls the R4 backend with the signed-in Supabase token. The backend checks
 * the token signature, expiry and database role on every request.
 */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = options.token ?? (await getAccessToken());
  if (!token) {
    throw new ApiError(401, "UNAUTHENTICATED", "Please sign in to continue.");
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const init: RequestInit = { method: options.method ?? "GET", headers };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.keepalive !== undefined) init.keepalive = options.keepalive;

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, init);
  } catch {
    throw new ApiError(
      0,
      "BACKEND_UNREACHABLE",
      "The EnviroShield security backend is not reachable. Start it on port 3001 and try again.",
    );
  }

  let data: unknown = null;
  try {
    const text = await response.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const errorBody =
      data && typeof data === "object" ? (data as { error?: unknown; code?: unknown }) : {};
    const message =
      typeof errorBody.error === "string" ? errorBody.error : "The request could not be completed.";
    const code = typeof errorBody.code === "string" ? errorBody.code : `HTTP_${response.status}`;
    throw new ApiError(response.status, code, message);
  }

  return data as T;
}

/** Best-effort audit call for successful login or logout. */
export async function recordAuthEvent(
  action: "login" | "logout",
  token?: string | null,
): Promise<boolean> {
  try {
    const authToken = token === undefined ? await getAccessToken() : token;
    if (!authToken) return false;
    await apiRequest(`/api/auth/${action}`, {
      method: "POST",
      body: {},
      token: authToken,
      keepalive: true,
    });
    return true;
  } catch {
    return false;
  }
}

export interface AccountInfo {
  id: string;
  email: string | null;
  role: AppRole;
  db_role: ProfileDbRole | null;
  created_at: string | null;
}

export interface AdminUser {
  id: string;
  email: string | null;
  role: AppRole;
  db_role: ProfileDbRole | null;
  created_at: string | null;
}

export interface AuditLogRow {
  id: string;
  user_id: string | null;
  action: string;
  resource_type: string | null;
  resource_id: string | null;
  status: "success" | "failure" | "denied" | string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export async function getMyAccount(): Promise<{ user: AccountInfo }> {
  return apiRequest<{ user: AccountInfo }>("/api/me");
}
