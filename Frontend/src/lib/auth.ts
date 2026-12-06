export async function authenticatedFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  const response = await fetch(input, { ...init, headers, cache: init.cache ?? "no-store", credentials: "same-origin" });
  if (response.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new Event("aws-admin-session-expired"));
  }
  return response;
}
