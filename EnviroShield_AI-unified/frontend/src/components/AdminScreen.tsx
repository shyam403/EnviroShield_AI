import { useCallback, useEffect, useState } from "react";

import {
  ApiError,
  apiRequest,
  getMyAccount,
  type AccountInfo,
  type AdminUser,
  type AuditLogRow,
} from "@/lib/api";

interface AdminScreenProps {
  onBack: () => void;
}

type AccessState = "checking" | "admin" | "denied" | "error";

const PAGE_SIZE = 20;

const STATUS_STYLE: Record<string, string> = {
  success: "bg-safe/15 text-safe border-safe/30",
  failure: "bg-danger/15 text-danger border-danger/30",
  denied: "bg-warn/15 text-warn border-warn/30",
};

function formatUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC");
}

/**
 * R4 Admin Console: user roles and the security audit trail.
 * The page is visible only to admins, but real enforcement is server-side:
 * /api/me, /api/admin/users and /api/admin/audit-logs all return 401/403 for
 * non-admins regardless of what the browser shows.
 */
export default function AdminScreen({ onBack }: AdminScreenProps) {
  const [access, setAccess] = useState<AccessState>("checking");
  const [accessError, setAccessError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [me, setMe] = useState<AccountInfo | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);
  const [actionInput, setActionInput] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setAccess("checking");
    setAccessError(null);
    void getMyAccount()
      .then((result) => {
        if (cancelled) return;
        if (result.user.role !== "admin") {
          setAccess("denied");
          return;
        }
        setMe(result.user);
        setAccess("admin");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          setAccess("denied");
          return;
        }
        setAccess("error");
        setAccessError(error instanceof Error ? error.message : "Could not verify admin access.");
      });
    return () => {
      cancelled = true;
    };
  }, [retryKey]);

  const loadUsers = useCallback(async () => {
    const result = await apiRequest<{ users: AdminUser[] }>("/api/admin/users");
    setUsers(result.users);
  }, []);

  const loadLogs = useCallback(async () => {
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    if (actionFilter) params.set("action", actionFilter);
    if (statusFilter) params.set("status", statusFilter);
    const result = await apiRequest<{ logs: AuditLogRow[] }>(
      `/api/admin/audit-logs?${params.toString()}`,
    );
    setLogs(result.logs);
  }, [offset, actionFilter, statusFilter]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setLogsError(null);
    try {
      await Promise.all([loadUsers(), loadLogs()]);
    } catch (error: unknown) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        setAccess("denied");
        return;
      }
      setLogsError(error instanceof Error ? error.message : "Could not load admin data.");
    } finally {
      setLoading(false);
    }
  }, [loadUsers, loadLogs]);

  useEffect(() => {
    if (access !== "admin") return;
    void refresh();
  }, [access, refresh]);

  const applyFilters = () => {
    setOffset(0);
    setActionFilter(actionInput.trim().toLowerCase());
  };

  const changeRole = async (user: AdminUser, nextRole: "citizen" | "admin") => {
    if (user.id === me?.id || user.role === nextRole) return;
    setRoleBusyId(user.id);
    setActionMessage(null);
    try {
      const result = await apiRequest<{ user: AdminUser; changed: boolean }>(
        `/api/admin/users/${user.id}/role`,
        { method: "PATCH", body: { role: nextRole } },
      );
      setActionMessage(
        result.changed
          ? `${user.email ?? user.id} is now ${result.user.role === "admin" ? "Admin" : "Citizen"}. The change is recorded in the audit log.`
          : "The role was already set to that value.",
      );
      await refresh();
    } catch (error: unknown) {
      setActionMessage(error instanceof Error ? error.message : "The role could not be changed.");
    } finally {
      setRoleBusyId(null);
    }
  };

  const userLabel = (userId: string | null): string => {
    if (!userId) return "Anonymous";
    const found = users.find((user) => user.id === userId);
    return found?.email ?? `${userId.slice(0, 8)}…`;
  };

  const card = "rounded-2xl border border-border bg-secondary/60 p-5 space-y-4";

  if (access === "checking") {
    return (
      <div className="flex h-full min-h-[60vh] items-center justify-center bg-background text-foreground">
        <div className="flex items-center gap-3 text-sm font-semibold">
          <span className="h-4 w-4 animate-ping rounded-full bg-primary" />
          Checking admin access…
        </div>
      </div>
    );
  }

  if (access === "denied") {
    return (
      <div className="flex h-full overflow-y-auto bg-background px-4 pb-28 pt-10 text-foreground">
        <div className="mx-auto w-full max-w-md space-y-4 rounded-2xl border border-danger/30 bg-secondary/60 p-6 text-center">
          <div className="text-4xl">🛡️</div>
          <h1 className="text-xl font-black">403 — Admin access required</h1>
          <p className="text-sm text-muted-foreground">
            This page is for the Admin role only. Citizen accounts cannot open the admin console or
            read audit logs. The backend enforces the same rule.
          </p>
          <button
            type="button"
            onClick={onBack}
            className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground"
          >
            Back to dashboard
          </button>
        </div>
      </div>
    );
  }

  if (access === "error") {
    return (
      <div className="flex h-full overflow-y-auto bg-background px-4 pb-28 pt-10 text-foreground">
        <div className="mx-auto w-full max-w-md space-y-4 rounded-2xl border border-warn/40 bg-secondary/60 p-6 text-center">
          <h1 className="text-lg font-black">Admin console unavailable</h1>
          <p className="text-sm text-muted-foreground">
            {accessError ?? "Could not verify admin access."}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setRetryKey((value) => value + 1)}
              className="flex-1 rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={onBack}
              className="flex-1 rounded-xl border border-border px-4 py-3 text-sm font-bold"
            >
              Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-background pb-28 text-foreground">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-safe">
              Role-based access control
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight">Admin Console</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              Signed in as {me?.email ?? "Admin"} · Admin role verified by the backend
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="shrink-0 rounded-xl border border-border px-3 py-2 text-xs font-bold hover:bg-secondary"
          >
            ← Dashboard
          </button>
        </div>

        {/* User roles */}
        <section className={card} aria-labelledby="admin-users-heading">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 id="admin-users-heading" className="text-sm font-bold uppercase tracking-wider">
                User roles
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Admin can change other accounts between Citizen and Admin. You cannot change your
                own role. Every change is written to the security audit log.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="shrink-0 rounded-lg border border-border px-3 py-2 text-[11px] font-bold disabled:opacity-50"
            >
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          {actionMessage && (
            <p
              role="status"
              className="rounded-xl border border-border bg-background/60 p-3 text-xs"
            >
              {actionMessage}
            </p>
          )}

          <div className="space-y-2">
            {users.length === 0 && !loading && (
              <p className="text-xs text-muted-foreground">No profiles returned.</p>
            )}
            {users.map((user) => {
              const isSelf = user.id === me?.id;
              return (
                <div
                  key={user.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/50 p-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{user.email ?? "No email"}</p>
                    <p className="truncate font-mono text-[10px] text-muted-foreground">
                      {user.id}
                      {isSelf ? " · you" : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                        user.role === "admin"
                          ? "border-info/40 bg-info/10 text-info"
                          : "border-safe/30 bg-safe/10 text-safe"
                      }`}
                    >
                      {user.role === "admin" ? "Admin" : "Citizen"}
                    </span>
                    <select
                      aria-label={`Role for ${user.email ?? user.id}`}
                      value={user.role}
                      disabled={isSelf || roleBusyId === user.id}
                      onChange={(event) =>
                        void changeRole(user, event.target.value as "citizen" | "admin")
                      }
                      className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs font-semibold disabled:opacity-50"
                    >
                      <option value="citizen">Citizen</option>
                      <option value="admin">Admin</option>
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Audit log */}
        <section className={card} aria-labelledby="admin-audit-heading">
          <div>
            <h2 id="admin-audit-heading" className="text-sm font-bold uppercase tracking-wider">
              Security audit log
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Server-generated records of critical actions: login, logout, role changes, SOS,
              location sharing and profile updates. Passwords, tokens and precise coordinates are
              never recorded.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[160px] flex-1 text-[11px] font-semibold text-muted-foreground">
              Action
              <input
                type="text"
                value={actionInput}
                onChange={(event) => setActionInput(event.target.value)}
                placeholder="e.g. role.change"
                className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-2 font-mono text-xs text-foreground"
              />
            </label>
            <label className="text-[11px] font-semibold text-muted-foreground">
              Status
              <select
                value={statusFilter}
                onChange={(event) => {
                  setStatusFilter(event.target.value);
                  setOffset(0);
                }}
                className="mt-1 block rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-semibold text-foreground"
              >
                <option value="">All</option>
                <option value="success">Success</option>
                <option value="failure">Failure</option>
                <option value="denied">Denied</option>
              </select>
            </label>
            <button
              type="button"
              onClick={applyFilters}
              className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground"
            >
              Apply filter
            </button>
            <button
              type="button"
              onClick={() => {
                setActionInput("");
                setActionFilter("");
                setStatusFilter("");
                setOffset(0);
              }}
              className="rounded-lg border border-border px-3 py-2 text-xs font-bold"
            >
              Clear
            </button>
          </div>

          {logsError && (
            <p className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs text-danger">
              {logsError}
            </p>
          )}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 pr-3">User</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Resource</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Time (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((row) => (
                  <tr key={row.id} className="border-b border-border/60 align-top">
                    <td
                      className="max-w-[170px] truncate py-2 pr-3"
                      title={row.user_id ?? "Anonymous"}
                    >
                      {userLabel(row.user_id)}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">{row.action}</td>
                    <td className="max-w-[180px] truncate py-2 pr-3 font-mono text-[10px] text-muted-foreground">
                      {row.resource_type ?? "—"}
                      {row.resource_id ? ` · ${row.resource_id}` : ""}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[9px] font-black uppercase ${
                          STATUS_STYLE[row.status] ??
                          "border-border bg-secondary text-muted-foreground"
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-2 font-mono text-[10px]">
                      {formatUtc(row.created_at)}
                    </td>
                  </tr>
                ))}
                {logs.length === 0 && !loading && !logsError && (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-muted-foreground">
                      No audit records match these filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-muted-foreground">
              Showing {logs.length} record{logs.length === 1 ? "" : "s"} · offset {offset}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
                disabled={offset === 0 || loading}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-bold disabled:opacity-40"
              >
                ← Newer
              </button>
              <button
                type="button"
                onClick={() => setOffset((value) => value + PAGE_SIZE)}
                disabled={logs.length < PAGE_SIZE || loading}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-bold disabled:opacity-40"
              >
                Older →
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
