export async function fetchQuoteJson(fetchImpl: typeof fetch, url: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  if (!headers.has("user-agent")) headers.set("user-agent", "Mozilla/5.0");

  const timeout = AbortSignal.timeout(8000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetchImpl(url, { ...init, headers, signal });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}
