import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";

import AdminScreen from "@/components/AdminScreen";
import { supabase } from "@/integrations/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase-config";

export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [{ title: "EnviroShield AI — Admin Console" }],
  }),
  component: AdminRoute,
});

/**
 * Direct URL entry point for the admin console. It requires a signed-in
 * Supabase session here, then AdminScreen verifies the Admin role with the
 * backend (/api/me and /api/admin/*). Citizens see HTTP 403 / access denied.
 */
function AdminRoute() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setSession(null);
      return;
    }
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session === null) window.location.replace("/login.html");
  }, [session]);

  if (session === undefined || session === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="flex items-center gap-3">
          <span className="h-4 w-4 animate-ping rounded-full bg-primary" />
          <span className="text-sm font-semibold tracking-wide">Loading EnviroShield AI...</span>
        </div>
      </div>
    );
  }

  return (
    <main className="flex h-[100dvh] w-full flex-col overflow-hidden bg-background font-sans text-foreground antialiased">
      <AdminScreen
        onBack={() => {
          window.location.href = "/";
        }}
      />
    </main>
  );
}
