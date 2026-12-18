/**
 * R4 role mapping.
 *
 * Existing database values stay owner/viewer so current RLS policies and
 * owner-only functions continue to work. The UI and API present the R4 names:
 *   database 'owner'  -> Admin
 *   database 'viewer' -> Citizen
 */
export type AppRole = "admin" | "citizen";
export type ProfileDbRole = "owner" | "viewer";

export function toAppRole(dbRole: string | null | undefined): AppRole {
  return dbRole === "owner" || dbRole === "admin" ? "admin" : "citizen";
}

export function isAdminDbRole(dbRole: string | null | undefined): boolean {
  return dbRole === "owner";
}

export function roleLabel(dbRole: string | null | undefined): string {
  if (!dbRole) return "Signed in";
  return toAppRole(dbRole) === "admin" ? "Admin" : "Citizen";
}
