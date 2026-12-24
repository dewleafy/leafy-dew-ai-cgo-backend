// Keeps a few large, rarely-changing tables in memory for a few minutes, so the same data is not
// downloaded from Supabase again and again (that used up the monthly transfer limit on 24 Dec 2026).
// Any write made by this app to a cached table empties that table's cache at once.
export const CACHED_TABLES = ["amazon_product_economics", "product_media"];
export const CACHE_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 200;

type Entry = { at: number; status: number; headers: [string, string][]; body: string };
type FetchLike = (input: any, init?: any) => Promise<Response>;

export function createCachedFetch(baseFetch: FetchLike, now: () => number = Date.now): FetchLike {
  const cache = new Map<string, Entry>();
  const versions = new Map<string, number>();
  // DB_CACHE_MS=0 switches the cache off (tests that change the fake database directly).
  const ttl = Number(process.env.DB_CACHE_MS ?? CACHE_MS);

  return async (input: any, init?: any) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
    const table = CACHED_TABLES.find((name) => url.split("?")[0].endsWith(`/rest/v1/${name}`));
    if (!table) return baseFetch(input, init);

    const method = String(init?.method ?? "GET").toUpperCase();
    const forget = () => {
      versions.set(table, (versions.get(table) ?? 0) + 1);
      for (const key of [...cache.keys()]) if (key.startsWith(`${table} `)) cache.delete(key);
    };

    if (method !== "GET") {
      if (method === "HEAD") return baseFetch(input, init);
      forget();
      try {
        return await baseFetch(input, init);
      } finally {
        forget();
      }
    }

    const headers = new Headers(init?.headers);
    const key = `${table} ${url} ${headers.get("accept") ?? ""} ${headers.get("range") ?? ""} ${headers.get("prefer") ?? ""}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return new Response(hit.body, { status: hit.status, headers: hit.headers });

    const version = versions.get(table) ?? 0;
    const response = await baseFetch(input, init);
    if (response.status !== 200) return response;
    const body = await response.text();
    const entry: Entry = { at: now(), status: response.status, headers: [...response.headers.entries()], body };
    // A write that happened while we were reading makes this answer old: do not keep it.
    if ((versions.get(table) ?? 0) === version) {
      if (cache.size >= MAX_ENTRIES) cache.clear();
      cache.set(key, entry);
    }
    return new Response(body, { status: entry.status, headers: entry.headers });
  };
}
