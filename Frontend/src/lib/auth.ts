let adminToken: string | null = null;

export function setAdminToken(token: string | null) {
  adminToken = token;
}

export async function authenticatedFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (adminToken) headers.set("Authorization", `Bearer ${adminToken}`);
  const response = await fetch(input, { ...init, headers, cache: init.cache ?? "no-store" });
  if (response.status === 401 && typeof window !== "undefined") {
    setAdminToken(null);
    window.dispatchEvent(new Event("aws-admin-session-expired"));
  }
  return response;
}
