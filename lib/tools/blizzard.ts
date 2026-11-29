import { cached, invalidate, FIVE_MINUTES } from "@/lib/cache";

/**
 * WoW: Forever lives on its own Battle.net API namespaces, which Blizzard has
 * NOT documented — the community found them by probing after launch:
 *   static-forever-{region}   game data (items, quests, classes, ...)
 *   dynamic-forever-{region}  rulesets, auctions
 *   profile-forever-{region}  characters, guilds
 * Forever is realmless: characters are addressed by "{name}-{surname}"
 * (unique per region) instead of "{realm}/{name}". Everything here may change
 * without notice, so every call degrades to a readable { error } instead of
 * throwing.
 */

export type Region = "us" | "eu" | "kr" | "tw";
const REGIONS: Region[] = ["us", "eu", "kr", "tw"];

export function normalizeRegion(value?: string): Region {
  const r = (value || process.env.BLIZZARD_REGION || "us").toLowerCase();
  return (REGIONS as string[]).includes(r) ? (r as Region) : "us";
}

function toSlugPart(value: string): string {
  return value
    .normalize("NFKD")
    // Strip combining diacritical marks (e.g. "í" -> "i") so accented names
    // aren't mangled by the separator regex below.
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .toLowerCase()
    .replace(/'/g, "")
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** "Judgement" + "Judy" -> "judgement-judy" */
export function characterSlug(name: string, surname: string): string {
  return `${toSlugPart(name)}-${toSlugPart(surname)}`;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getBlizzardToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.token;
  }

  const clientId = process.env.BLIZZARD_CLIENT_ID;
  const clientSecret = process.env.BLIZZARD_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "Blizzard API credentials are not configured (BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET)."
    );
  }

  const res = await fetch("https://oauth.battle.net/token", {
    method: "POST",
    headers: {
      Authorization:
        "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });

  if (!res.ok) {
    throw new Error(`Blizzard OAuth token request failed: ${res.status}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    // Refresh a bit early to avoid edge-of-expiry failures.
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
  return cachedToken.token;
}

type NamespaceKind = "static" | "dynamic" | "profile";

async function foreverGet(
  region: Region,
  kind: NamespaceKind,
  path: string,
  params: Record<string, string> = {},
  opts: { fresh?: boolean } = {}
): Promise<any> {
  const token = await getBlizzardToken();
  const url = new URL(`https://${region}.api.blizzard.com${path}`);
  url.searchParams.set("namespace", `${kind}-forever-${region}`);
  url.searchParams.set("locale", "en_US");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${token}`,
      // On a refresh, ask Blizzard's CDN to revalidate instead of serving a
      // copy it cached earlier. (It may still serve one; Last-Modified tells.)
      ...(opts.fresh ? { "Cache-Control": "no-cache" } : {}),
    },
    cache: "no-store",
  });

  if (!res.ok) {
    return { error: `Blizzard Forever API returned ${res.status} for ${path}`, status: res.status };
  }
  const data = await res.json();
  // Blizzard stamps profile responses with when that data last changed.
  const lastModified = res.headers.get("last-modified");
  if (lastModified && data && typeof data === "object") {
    Object.defineProperty(data, "__lastModified", { value: lastModified, enumerable: false });
  }
  return data;
}

// ---------------------------------------------------------------- game data

export async function lookupItem(itemId: number, regionInput?: string) {
  const region = normalizeRegion(regionInput);
  // Static game data only changes on patch days — hold until next reset.
  return cached(`forever:${region}:item:${itemId}`, "weekly", async () => {
    const item = await foreverGet(region, "static", `/data/wow/item/${itemId}`);
    if (item?.error) {
      return {
        ...item,
        note:
          item.status === 404
            ? "Not in Forever's static data. Community testing shows many Forever items (including ones seen on the auction house) are missing from this API — fall back to web_search on wowhead.com/forever."
            : undefined,
      };
    }
    return item;
  });
}

/**
 * Item search by name. The community has reported this returning unrelated
 * matches on Forever, so results are filtered to names that actually contain
 * the query, and the model is told when nothing matched.
 */
export async function searchItems(query: string, regionInput?: string) {
  const region = normalizeRegion(regionInput);
  const q = query.trim().toLowerCase();
  return cached(`forever:${region}:itemsearch:${q}`, "weekly", async () => {
    const data = await foreverGet(region, "static", "/data/wow/search/item", {
      "name.en_US": query,
      orderby: "id",
      _pageSize: "25",
    });
    if (data?.error) return data;

    const all = (data?.results ?? []).map((r: any) => ({
      id: r?.data?.id,
      name: r?.data?.name?.en_US ?? r?.data?.name,
      quality: r?.data?.quality?.type,
      level: r?.data?.level,
      required_level: r?.data?.required_level,
    }));
    const matching = all.filter((r: any) => String(r.name ?? "").toLowerCase().includes(q));

    if (matching.length === 0) {
      return {
        results: [],
        note: `Blizzard's Forever item search returned ${all.length} results but none matched "${query}" (a known bug). Use web_search on wowhead.com/forever instead.`,
      };
    }
    return { results: matching };
  });
}

export async function lookupQuest(questId: number, regionInput?: string) {
  const region = normalizeRegion(regionInput);
  return cached(`forever:${region}:quest:${questId}`, "weekly", () =>
    foreverGet(region, "static", `/data/wow/quest/${questId}`)
  );
}

// ---------------------------------------------------------------- characters

/**
 * Pull the parts of a Forever specializations response the model needs.
 * The response shape is undocumented for Forever; this handles the Classic
 * Era shape (specialization_groups -> specializations -> talents) and falls
 * back to returning the raw payload if it doesn't match.
 */
function summarizeTalents(data: any) {
  const groups = data?.specialization_groups;
  if (!Array.isArray(groups)) return { raw: data };

  return groups.map((g: any) => ({
    is_active: g?.is_active ?? null,
    trees: (g?.specializations ?? []).map((s: any) => ({
      tree: s?.specialization_name ?? s?.specialization?.name ?? null,
      spent_points: s?.spent_points ?? null,
      talents: (s?.talents ?? []).map((t: any) => ({
        name: t?.spell_tooltip?.spell?.name ?? t?.talent?.name ?? null,
        rank: t?.talent_rank ?? null,
      })),
    })),
  }));
}

function summarizeEquipment(data: any) {
  const items = data?.equipped_items;
  if (!Array.isArray(items)) return data?.error ? data : null;
  return items.map((i: any) => ({
    slot: i?.slot?.name,
    name: i?.name,
    item_id: i?.item?.id,
    quality: i?.quality?.name,
    item_level: i?.level?.value,
    enchantments: (i?.enchantments ?? []).map((e: any) => e?.display_string).filter(Boolean),
  }));
}

/**
 * One call that returns everything useful about a Forever character: level,
 * class/race, ruleset, guild, equipped gear and talent point allocation.
 *
 * forceRefresh skips this app's 5-minute cache and asks Blizzard for its
 * newest copy. It can't make Blizzard newer than the character's last
 * logout — Blizzard only saves profile data when the character logs out —
 * so the result reports how old Blizzard's copy is.
 */
export async function getForeverCharacter(
  name: string,
  surname: string,
  regionInput?: string,
  forceRefresh = false
) {
  const region = normalizeRegion(regionInput);
  const slug = characterSlug(name, surname);
  const key = `forever:${region}:char:${slug}`;
  if (forceRefresh) invalidate(key);

  return cached(key, FIVE_MINUTES, async () => {
    const base = `/profile/wow/character/${slug}`;
    const fresh = { fresh: forceRefresh };
    const profile = await foreverGet(region, "profile", base, {}, fresh);

    if (profile?.error) {
      return {
        ...profile,
        slug,
        note:
          profile.status === 404
            ? "Character not found. On Forever, characters only appear in the API once they are level 10+ and have logged out at least once; also double-check the first name and surname spelling and the region."
            : undefined,
      };
    }

    const [equipment, specs, professions] = await Promise.all([
      foreverGet(region, "profile", `${base}/equipment`, {}, fresh),
      foreverGet(region, "profile", `${base}/specializations`, {}, fresh),
      foreverGet(region, "profile", `${base}/professions`, {}, fresh),
    ]);

    const lastLogin = profile.last_login_timestamp
      ? new Date(profile.last_login_timestamp).toISOString()
      : null;
    const blizzardUpdated = profile.__lastModified
      ? new Date(profile.__lastModified).toISOString()
      : null;

    return {
      // Freshness — always tell the user how current this snapshot is.
      fetched_at: new Date().toISOString(),
      refreshed: forceRefresh,
      blizzard_data_last_updated: blizzardUpdated,
      freshness_note:
        "Blizzard only saves character data when the character logs out, so this reflects the state at the last logout (last_login is the closest timestamp available). If the user changed gear, talents or level since then, they need to log out to character select (or camp), wait a minute or two, then ask to refresh again.",

      slug,
      region,
      name: profile.name,
      surname: profile.surname ?? surname,
      level: profile.level,
      race: profile.race?.name,
      class: profile.character_class?.name,
      faction: profile.faction?.name,
      ruleset: profile.ruleset?.name ?? profile.ruleset ?? null,
      guild: profile.guild?.name ?? null,
      equipped_item_level: profile.equipped_item_level ?? null,
      last_login: lastLogin,
      equipment: summarizeEquipment(equipment),
      talents: specs?.error ? specs : summarizeTalents(specs),
      professions: professions?.error
        ? professions
        : {
            primaries: (professions?.primaries ?? []).map((p: any) => ({
              name: p?.profession?.name,
              skill: p?.skill_points ?? p?.tiers?.[0]?.skill_points,
              max: p?.max_skill_points ?? p?.tiers?.[0]?.max_skill_points,
            })),
            secondaries: (professions?.secondaries ?? []).map((p: any) => ({
              name: p?.profession?.name,
              skill: p?.skill_points ?? p?.tiers?.[0]?.skill_points,
              max: p?.max_skill_points ?? p?.tiers?.[0]?.max_skill_points,
            })),
          },
    };
  });
}

// ---------------------------------------------------------------- quests done

export type CompletedQuests =
  | { error: string; status?: number; slug?: string; note?: string }
  | { slug: string; region: Region; count: number; quests: { id: number; name: string }[]; fetched_at: string };

/**
 * Every quest a Forever character has completed (id + name), from Blizzard.
 * Like the rest of the profile data, this is only as current as the
 * character's last logout.
 */
export async function getCompletedQuests(
  name: string,
  surname: string,
  regionInput?: string,
  forceRefresh = false
): Promise<CompletedQuests> {
  const region = normalizeRegion(regionInput);
  const slug = characterSlug(name, surname);
  const key = `forever:${region}:quests-done:${slug}`;
  if (forceRefresh) invalidate(key);

  return cached(key, FIVE_MINUTES, async () => {
    const data = await foreverGet(
      region,
      "profile",
      `/profile/wow/character/${slug}/quests/completed`,
      {},
      { fresh: forceRefresh }
    );
    if (data?.error) {
      return {
        ...data,
        slug,
        note:
          data.status === 404
            ? "Not found. The character must be level 10+ and have logged out at least once; also check name, surname and region."
            : undefined,
      };
    }
    const quests = (data?.quests ?? [])
      .map((q: any) => ({ id: Number(q?.id), name: String(q?.name ?? "") }))
      .filter((q: { id: number }) => Number.isFinite(q.id));
    return { slug, region, count: quests.length, quests, fetched_at: new Date().toISOString() };
  });
}

// ---------------------------------------------------------------- quest log

export type CurrentQuests =
  | { error: string; status?: number; slug?: string; note?: string }
  | {
      slug: string;
      region: Region;
      count: number;
      quests: { id: number; name: string }[];
      fetched_at: string;
      note?: string;
    };

/**
 * Quests currently in the character's quest log (Blizzard's "in progress"
 * list). Undocumented for Forever: the endpoint is reported working, but
 * whether it returns the quest log hasn't been confirmed, so an empty or
 * unexpected response is reported plainly rather than treated as "no quests".
 * Like all profile data, it's as of the character's last logout.
 */
export async function getCurrentQuests(
  name: string,
  surname: string,
  regionInput?: string,
  forceRefresh = false
): Promise<CurrentQuests> {
  const region = normalizeRegion(regionInput);
  const slug = characterSlug(name, surname);
  const key = `forever:${region}:quest-log:${slug}`;
  if (forceRefresh) invalidate(key);

  return cached(key, FIVE_MINUTES, async () => {
    const data = await foreverGet(
      region,
      "profile",
      `/profile/wow/character/${slug}/quests`,
      {},
      { fresh: forceRefresh }
    );
    if (data?.error) {
      return {
        ...data,
        slug,
        note:
          data.status === 404
            ? "Blizzard returned 404 for the quest log. Either the character isn't found (level 10+ and logged out at least once) or Forever doesn't serve this endpoint."
            : undefined,
      };
    }

    const list = Array.isArray(data?.in_progress) ? data.in_progress : null;
    const quests = (list ?? [])
      .map((q: any) => ({ id: Number(q?.id), name: String(q?.name ?? "") }))
      .filter((q: { id: number }) => Number.isFinite(q.id));

    let note: string | undefined;
    if (list === null) {
      note = `Blizzard's response has no in_progress list (fields: ${Object.keys(data ?? {}).join(", ") || "none"}). Forever may not expose the quest log — ask the user which quests they have instead.`;
    } else if (quests.length === 0) {
      note =
        "The quest log came back empty. Either the log really is empty, or Blizzard hasn't saved it since the last logout, or Forever doesn't fill this list. Ask the user to confirm rather than assuming they have no quests.";
    }
    return { slug, region, count: quests.length, quests, fetched_at: new Date().toISOString(), note };
  });
}
