import { NextRequest, NextResponse } from "next/server";

const API_BASE = "https://api.embed-project.thiraphatpp.com";
const SESSION_COOKIE = "aws_admin_session";
const AUTH_LOGIN_PATH = "api/auth/login";
const AUTH_LOGOUT_PATH = "api/auth/logout";
const lastLoggedSensorPayload = new Map<string, string>();
const lastLoggedTelemetryPayload = new Map<string, string>();

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const pathKey = path.join("/");
  const isLogin = request.method === "POST" && pathKey === AUTH_LOGIN_PATH;
  const isLogout = request.method === "POST" && pathKey === AUTH_LOGOUT_PATH;
  const upstream = new URL(`${API_BASE}/${path.map(encodeURIComponent).join("/")}`);
  request.nextUrl.searchParams.forEach((value, key) => upstream.searchParams.append(key, value));

  try {
    const headers = new Headers({ Accept: "application/json" });
    const authorization = request.headers.get("authorization");
    const cookieToken = request.cookies.get(SESSION_COOKIE)?.value;
    if (authorization) headers.set("Authorization", authorization);
    else if (cookieToken) headers.set("Authorization", `Bearer ${cookieToken}`);
    if (request.method !== "GET" && request.method !== "HEAD") headers.set("Content-Type", request.headers.get("content-type") ?? "application/json");

    const response = await fetch(upstream, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.text(),
      cache: "no-store",
    });
    let responseBody = await response.text();
    const isSensorStatusRequest = request.method === "GET" && path[0] === "api" && path[1] === "stations" && path[3] === "sensors";
    const isStationTelemetryRequest = request.method === "GET" && path[0] === "api" && path[1] === "telemetry" && request.nextUrl.searchParams.has("station_id");
    if (process.env.NODE_ENV !== "production" && isSensorStatusRequest) {
      const stationId = path[2] ?? "unknown";
      if (lastLoggedSensorPayload.get(stationId) !== responseBody) {
        lastLoggedSensorPayload.set(stationId, responseBody);
        console.info(`[sensor-status] station ${stationId} · HTTP ${response.status}`);
        try {
          console.info(JSON.stringify(JSON.parse(responseBody), null, 2));
        } catch {
          console.info(responseBody);
        }
      }
    }
    if (process.env.NODE_ENV !== "production" && isStationTelemetryRequest) {
      const stationId = request.nextUrl.searchParams.get("station_id") ?? "unknown";
      try {
        const payload = JSON.parse(responseBody) as { samples?: unknown[] };
        const latestSample = Array.isArray(payload.samples) ? payload.samples[0] : undefined;
        const telemetryJson = JSON.stringify(latestSample ?? payload);
        if (lastLoggedTelemetryPayload.get(stationId) !== telemetryJson) {
          lastLoggedTelemetryPayload.set(stationId, telemetryJson);
          console.info(`[sensor-telemetry] station ${stationId} · HTTP ${response.status} · latest sample`);
          console.info(JSON.stringify(latestSample ?? payload, null, 2));
        }
      } catch {
        if (lastLoggedTelemetryPayload.get(stationId) !== responseBody) {
          lastLoggedTelemetryPayload.set(stationId, responseBody);
          console.info(`[sensor-telemetry] station ${stationId} · HTTP ${response.status}`);
          console.info(responseBody);
        }
      }
    }
    let loginToken = "";
    let expiresIn = 3600;

    if (isLogin && response.ok) {
      try {
        const payload = JSON.parse(responseBody) as Record<string, unknown>;
        if (typeof payload.token === "string") loginToken = payload.token;
        if (typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)) expiresIn = payload.expires_in;
        if (loginToken) {
          const { token: _token, ...safePayload } = payload;
          responseBody = JSON.stringify(safePayload);
        }
      } catch {
        // Pass through malformed success payloads; the client will report an incomplete response.
      }
    }

    const result = new NextResponse(responseBody, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
      },
    });
    if (isLogin && response.ok && loginToken) {
      result.cookies.set(SESSION_COOKIE, loginToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: Math.max(1, Math.min(Math.floor(expiresIn), 60 * 60 * 24 * 30)),
      });
    }
    if (isLogout || response.status === 401) {
      result.cookies.set(SESSION_COOKIE, "", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 0,
        expires: new Date(0),
      });
    }
    return result;
  } catch {
    return NextResponse.json({ error: "Could not reach the station API." }, { status: 502 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
