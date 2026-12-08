import { cached } from "@/lib/cache";

/**
 * ForeverDB (foreverdb.net) — community database of WoW: Forever quests,
 * built from what players actually see in game. Blizzard's API can say which
 * quests a character has DONE, but not which quests exist in a zone or level
 * range, who gives them, or how they chain. ForeverDB fills that gap.
 *
 * Requires an approved API key (log in at foreverdb.net with Battle.net and
 * request access). Free tier: 5,000 requests/day, 30/minute, and you must
 * show a visible "Data from ForeverDB.net" link wherever the data appears.
 * Don't put your key in a copy of this app you give to someone else.
 */

const BASE = "https://foreverdb.net/api/v1";
export const FOREVERDB_CREDIT = "Data from ForeverDB.net (https://foreverdb.net)";

export function foreverDbConfigured(): boolean {
  return Boolean(process.env.FOREVERDB_API_KEY);
}

async function fdbGet(path: string, params: Record<string, string | number | undefined> = {}): Promise<any> {
  const key = process.env.FOREVERDB_API_KEY;
  if (!key) {
    return {
      error: "ForeverDB is not configured (FOREVERDB_API_KEY missing).",
      note: "Fall back to web_search on wowhead.com/forever or foreverdb.net for quest info.",
    };
  }
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    headers: {
      "X-API-Key": key,
      // ForeverDB's Cloudflare blocks some default user agents.
      "User-Agent": "wow-forever-assistant/1.0 (personal use)",
      Accept: "application/json",
    },
    cache: "no-store",
  });
  if (res.status === 429) {
    return { error: "ForeverDB rate limit hit (30/minute, 5,000/day on the free tier).", retry_after: res.headers.get("retry-after") };
  }
  if (res.status === 402) {
    return { error: "ForeverDB daily free-tier limit reached." };
  }
  if (!res.ok) {
    return { error: `ForeverDB returned ${res.status} for ${path}`, status: res.status };
  }
  return res.json();
}

function pick(obj: any, ...keys: string[]): any {
  for (const k of keys) {
    if (obj?.[k] !== undefined && obj?.[k] !== null) return obj[k];
  }
  return null;
}

/**
 * ForeverDB sometimes sends a zone as an object (e.g. { id, name }) rather
 * than a plain string — flatten it to the name so it doesn't print as
 * "[object Object]".
 */
export function zoneName(z: any): string | null {
  if (z === null || z === undefined) return null;
  if (typeof z === "string") return z || null;
  if (typeof z === "number") return String(z);
  if (typeof z === "object") {
    const n = z.name ?? z.zone ?? z.title ?? z.zoneName ?? null;
    return typeof n === "string" ? n : n !== null ? zoneName(n) : null;
  }
  return null;
}

/**
 * ForeverDB labels each position "seen in WoW Forever" (with a player count)
 * or "Classic data (CMaNGOS), not confirmed in Forever". Note the second label
 * ALSO contains the word "Forever" — so test for "seen", and treat anything
 * mentioning Classic/CMaNGOS/"not confirmed" as unconfirmed.
 */
export function seenInForever(source: unknown): boolean | null {
  if (typeof source !== "string" || !source.trim()) return null;
  const s = source.toLowerCase();
  if (s.includes("not confirmed") || s.includes("classic") || s.includes("cmangos")) return false;
  if (s.includes("seen")) return true;
  return null;
}

function place(p: any) {
  if (!p) return null;
  const loc = p.location ?? {};
  return {
    type: p.type ?? null,
    name: p.name ?? null,
    zone: zoneName(loc.zone),
    x: loc.x ?? null,
    y: loc.y ?? null,
    instance: p.instance ?? null,
    confirmed_in_forever: seenInForever(p.source),
    players: typeof p.players === "number" ? p.players : null,
  };
}

/** Compact a ForeverDB quest record. Field names aren't fully documented, so try likely ones. */
export function slimQuest(q: any) {
  return {
    id: Number(pick(q, "id", "questId", "quest_id")),
    name: pick(q, "name", "title"),
    level: pick(q, "level", "questLevel", "quest_level"),
    min_level: pick(q, "minLevel", "requiredLevel", "required_level", "min_level"),
    zone: zoneName(pick(q, "zone", "zoneName", "zone_name")),
    side: pick(q, "side", "faction"),
    starts: place(q?.starts),
    ends: place(q?.ends),
    guide: pick(q, "guide", "guideUrl", "url"),
    in_forever: questConfidence(q),
  };
}

/**
 * Is this quest actually in Forever?
 * "seen": players have picked it up or turned it in in Forever.
 * "classic_only": ForeverDB only has original Classic data for it.
 * "unknown": no source information either way.
 * The list endpoint says it reports "whether they're known in Forever" but
 * doesn't name the field, so check likely top-level fields first.
 */
function questConfidence(q: any): "seen" | "classic_only" | "unknown" {
  for (const k of ["knownInForever", "inForever", "seenInForever", "seen", "known", "confirmed"]) {
    if (typeof q?.[k] === "boolean") return q[k] ? "seen" : "classic_only";
  }
  const top = seenInForever(q?.source);
  if (top !== null) return top ? "seen" : "classic_only";
  const a = seenInForever(q?.starts?.source);
  const b = seenInForever(q?.ends?.source);
  if (a === true || b === true) return "seen";
  if (a === false || b === false) return "classic_only";
  return "unknown";
}

export type QuestSearch = {
  zone?: string;
  q?: string;
  minLevel?: number;
  maxLevel?: number;
  side?: "alliance" | "horde";
};

/**
 * All quests matching the filters, following pagination up to maxPages
 * (100 per page). Cached for a day — the quest list only changes with patches
 * and new player sightings.
 */
export async function searchQuestsAll(filters: QuestSearch, maxPages = 4) {
  const cacheKey = `fdb:quests:${JSON.stringify(filters)}:${maxPages}`;
  return cached(cacheKey, 24 * 60 * 60 * 1000, async () => {
    const results: any[] = [];
    let total: number | null = null;
    for (let page = 0; page < maxPages; page++) {
      const data = await fdbGet("/quests", {
        zone: filters.zone,
        q: filters.q,
        minLevel: filters.minLevel,
        maxLevel: filters.maxLevel,
        side: filters.side,
        limit: 100,
        offset: page * 100,
      });
      if (data?.error) return page === 0 ? data : { quests: results, total, truncated: true, warning: data.error };
      const batch = Array.isArray(data?.data) ? data.data : [];
      total = data?.meta?.total ?? total;
      results.push(...batch);
      if (batch.length < 100) break;
    }
    return {
      quests: results,
      total,
      truncated: total !== null && results.length < total,
    };
  });
}

export async function getQuestDetails(questId: number) {
  return cached(`fdb:quest:${questId}`, 24 * 60 * 60 * 1000, async () => {
    const data = await fdbGet(`/quests/${questId}`);
    if (data?.error) return data;
    const q = data?.data ?? data;
    return {
      ...slimQuest(q),
      chain: (q?.chain ?? []).map((c: any) => ({
        id: c?.questId ?? c?.id,
        name: c?.name,
        relation: c?.relation,
      })),
      quest_line: q?.questLine ?? null,
      guide: pick(q, "guide", "guideUrl", "url"),
      credit: FOREVERDB_CREDIT,
    };
  });
}
