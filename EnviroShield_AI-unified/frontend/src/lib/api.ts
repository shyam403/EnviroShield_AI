import { supabase } from "@/integrations/supabase/client";
import type { AppRole, ProfileDbRole } from "./roles";

const configuredBase = (import.meta.env["VITE_BACKEND_URL"] as string | undefined)?.trim();

/** Local security backend. Configure VITE_BACKEND_URL for another deployment. */
export const API_BASE_URL = (configuredBase || "http://localhost:3001").replace(/\/+$/, "");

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
