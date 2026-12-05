"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { setAdminToken } from "@/lib/auth";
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
    setAdminToken(null);
    setAdmin(null);
    setStations([]);
    setStationsError("");
  }, []);

  useEffect(() => {
    const onExpired = () => {
      clearSession();
      router.replace("/login");
    };
    window.addEventListener("aws-admin-session-expired", onExpired);
    return () => window.removeEventListener("aws-admin-session-expired", onExpired);
  }, [clearSession, router]);

  useEffect(() => {
    if (admin && pathname === "/") {
      router.replace("/dashboard");
      return;
    }
    if (admin && pathname === "/login") {
      router.replace("/dashboard");
      return;
    }
    if (!publicPaths.has(pathname) && !admin) {
      router.replace("/login");
    }
    setChecking(false);
  }, [admin, pathname, router]);

  const signIn = useCallback(async (email: string, password: string) => {
    try {
      const response = await fetch("/api/backend/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email, password }),
        cache: "no-store",
      });
      const payload = asObject(await response.json());
      if (!response.ok) {
        if (response.status === 401) return "Email or password is incorrect.";
        if (response.status === 429) return "Too many sign-in attempts. Please try again later.";
        return "Could not sign in. Please try again.";
      }
      if (typeof payload.token !== "string" || !payload.token) return "The sign-in response was incomplete.";
      setAdminToken(payload.token);

      const profileResponse = await fetch("/api/backend/api/auth/me", {
        headers: { Authorization: `Bearer ${payload.token}`, Accept: "application/json" }, cache: "no-store",
      });
      if (!profileResponse.ok) {
        setAdminToken(null);
        return "Could not verify this admin session.";
      }
      const profilePayload = asObject(await profileResponse.json());
      const profile = asObject(profilePayload.admin);
      if (typeof profile.email !== "string") {
        setAdminToken(null);
        return "The admin profile response was incomplete.";
      }
      setAdmin({ id: profile.id as number | string, email: profile.email, role: String(profile.role ?? "admin") });
      setStationsError("");
      try {
        const stationResponse = await fetch("/api/backend/api/stations", {
          headers: { Authorization: `Bearer ${payload.token}`, Accept: "application/json" }, cache: "no-store",
        });
        if (!stationResponse.ok) throw new Error(`Stations API returned ${stationResponse.status}`);
        const stationPayload = asObject(await stationResponse.json());
        setStations(Array.isArray(stationPayload.stations) ? stationPayload.stations.map(asObject) : []);
      } catch {
        setStations([]);
        setStationsError("Assigned stations could not be loaded.");
      }
      return null;
    } catch {
      setAdminToken(null);
      return "The authentication service is unavailable.";
    }
  }, []);

  const signOut = useCallback(async () => {
    const { authenticatedFetch } = await import("@/lib/auth");
    try {
      await authenticatedFetch("/api/backend/api/auth/logout", { method: "POST" });
    } finally {
      clearSession();
      router.replace("/");
    }
  }, [clearSession, router]);

  const value = useMemo(() => ({ admin, stations, stationsError, signIn, signOut }), [admin, stations, stationsError, signIn, signOut]);
  const isPublic = publicPaths.has(pathname);

  if (!isPublic && (checking || !admin)) {
    return <main className="auth-checking" aria-live="polite"><span className="auth-brand-mark"/>Checking admin access…</main>;
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
