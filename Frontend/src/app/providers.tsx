"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { asObject, type JsonObject } from "@/lib/data";

export type AdminProfile = { id: number | string; email: string; role: string };
type AuthContextValue = {
  admin: AdminProfile | null;
  stations: JsonObject[];
  stationsError: string;
  signIn: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const publicPaths = new Set(["/", "/login"]);

export function useAdminAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAdminAuth must be used inside AuthProvider");
  return context;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const [admin, setAdmin] = useState<AdminProfile | null>(null);
  const [stations, setStations] = useState<JsonObject[]>([]);
  const [stationsError, setStationsError] = useState("");
  const [checking, setChecking] = useState(true);

  const clearSession = useCallback(() => {
    setAdmin(null);
    setStations([]);
    setStationsError("");
  }, []);

  const loadStations = useCallback(async () => {
    try {
      const response = await fetch("/api/backend/api/stations", { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) throw new Error(`Stations API returned ${response.status}`);
      const payload = asObject(await response.json());
      setStations(Array.isArray(payload.stations) ? payload.stations.map(asObject) : []);
      setStationsError("");
    } catch {
      setStations([]);
      setStationsError("Assigned stations could not be loaded.");
    }
  }, []);

  const restoreSession = useCallback(async () => {
    try {
      const response = await fetch("/api/backend/api/auth/me", { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) {
        clearSession();
        return;
      }
      const payload = asObject(await response.json());
      const profile = asObject(payload.admin);
      if (typeof profile.email !== "string") {
        clearSession();
        return;
      }
      setAdmin({ id: profile.id as number | string, email: profile.email, role: String(profile.role ?? "admin") });
      await loadStations();
    } catch {
      clearSession();
    }
  }, [clearSession, loadStations]);

  useEffect(() => {
    let active = true;
    const onExpired = () => {
      if (!active) return;
      clearSession();
      router.replace("/login");
    };
    window.addEventListener("aws-admin-session-expired", onExpired);
    void restoreSession().finally(() => { if (active) setChecking(false); });
    return () => {
      active = false;
      window.removeEventListener("aws-admin-session-expired", onExpired);
    };
  }, [clearSession, restoreSession, router]);

  useEffect(() => {
    if (checking) return;
    if (admin && publicPaths.has(pathname)) {
      router.replace("/dashboard");
    } else if (!publicPaths.has(pathname) && !admin) {
      router.replace("/login");
    }
  }, [admin, checking, pathname, router]);

  const signIn = useCallback(async (email: string, password: string) => {
    try {
      const response = await fetch("/api/backend/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email, password }),
        cache: "no-store",
        credentials: "same-origin",
      });
      const payload = asObject(await response.json());
      if (!response.ok) {
        if (response.status === 401) return "Email or password is incorrect.";
        if (response.status === 429) return "Too many sign-in attempts. Please try again later.";
        return "Could not sign in. Please try again.";
      }

      // The proxy stores the access token in an HttpOnly cookie. Verify it through /me.
      const profileResponse = await fetch("/api/backend/api/auth/me", { cache: "no-store", credentials: "same-origin" });
      if (!profileResponse.ok) return "Could not verify this admin session.";
      const profilePayload = asObject(await profileResponse.json());
      const profile = asObject(profilePayload.admin ?? payload.admin);
      if (typeof profile.email !== "string") return "The admin profile response was incomplete.";
      setAdmin({ id: profile.id as number | string, email: profile.email, role: String(profile.role ?? "admin") });
      await loadStations();
      return null;
    } catch {
      return "The authentication service is unavailable.";
    }
  }, [loadStations]);

  const signOut = useCallback(async () => {
    try {
      await fetch("/api/backend/api/auth/logout", { method: "POST", credentials: "same-origin", cache: "no-store" });
    } finally {
      clearSession();
      router.replace("/");
    }
  }, [clearSession, router]);

  const value = useMemo(() => ({ admin, stations, stationsError, signIn, signOut }), [admin, stations, stationsError, signIn, signOut]);
  const isPublic = publicPaths.has(pathname);

  if (checking || (!isPublic && !admin)) {
    return <main className="auth-checking" aria-live="polite"><LoaderCircle className="loading-spinner" size={24}/>Checking admin access…</main>;
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
