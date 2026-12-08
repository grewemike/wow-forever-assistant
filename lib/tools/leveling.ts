import { getCompletedQuests, getCurrentQuests, getForeverCharacter, lookupQuest } from "./blizzard";
import {
  FOREVERDB_CREDIT,
  foreverDbConfigured,
  getQuestDetails,
  searchQuestsAll,
  slimQuest,
} from "./foreverdb";

type LevelingInput = {
  name: string;
  surname: string;
  region?: string;
  zone?: string;
  min_level?: number;
  max_level?: number;
  force_refresh?: boolean;
};

// 40 is plenty to plan a few hubs; each extra quest record costs tokens on every step.
const MAX_RETURNED = 40;

// In Classic-style quest data, class and profession quests are filed under the
// class/profession name instead of a real zone. Use that to drop quests the
// character can't take.
const CLASSES = ["warrior", "paladin", "hunter", "rogue", "priest", "shaman", "mage", "warlock", "druid"];
const PROFESSIONS = [
  "alchemy", "blacksmithing", "enchanting", "engineering", "herbalism", "leatherworking",
  "mining", "skinning", "tailoring", "cooking", "first aid", "fishing",
];

function notForThisCharacter(zone: string | null, charClass: string, profs: Set<string>): string | null {
  if (!zone) return null;
  const z = zone.trim().toLowerCase();
  if (CLASSES.includes(z) && z !== charClass) return "other_class";
  if (PROFESSIONS.includes(z) && !profs.has(z)) return "profession_not_learned";
  return null;
}

/**
 * Quests the character has NOT done yet, around their level (or in a zone).
 * Blizzard supplies level, faction and the completed-quest list; ForeverDB
 * supplies which quests exist and where they start.
 */
export async function getLevelingQuests(input: LevelingInput) {
  const refresh = input.force_refresh === true;
  const [character, done, log] = await Promise.all([
    getForeverCharacter(input.name, input.surname, input.region, refresh),
    getCompletedQuests(input.name, input.surname, input.region, refresh),
    getCurrentQuests(input.name, input.surname, input.region, refresh),
  ]);
  // The quest log is a bonus: if Blizzard doesn't provide it, plan without it.
  const logQuests = "error" in log ? [] : log.quests;
  const logIds = new Set(logQuests.map((q) => q.id));
  const questLog = {
    count: logQuests.length,
    quests: logQuests,
    available: !("error" in log) && !log.note,
    note: "error" in log ? log.error : log.note ?? null,
  };

  if ("error" in character && character.error) return { error: "Could not load the character.", character };
  if ("error" in done) return { error: "Could not load completed quests.", completed: done };

  const c = character as any;
  const level: number | null = typeof c.level === "number" ? c.level : null;
  const faction = String(c.faction ?? "").toLowerCase();
  const side = faction.includes("horde") ? "horde" : faction.includes("alliance") ? "alliance" : undefined;

  const freshness = {
    blizzard_data_last_updated: c.blizzard_data_last_updated ?? null,
    last_login: c.last_login ?? null,
    note: "Completed quests and level are as of the character's last logout.",
  };

  if (!foreverDbConfigured()) {
    // Without a quest database we can still stop the model from suggesting
    // quests that are already done.
    return {
      character: { level, faction: c.faction ?? null, class: c.class ?? null },
      completed_count: done.count,
      completed_quests: done.quests,
      quest_log: questLog,
      freshness,
      note:
        "ForeverDB isn't configured, so there's no list of not-yet-done quests. Use web_search (Wowhead Forever, ForeverDB, leveling guides) for quests and zones at this level, and do NOT recommend any quest that appears in completed_quests.",
    };
  }

  // Default band: just below to a little above the character's level. Quests
  // more than 2 levels below give little XP, so they aren't worth routing for.
  const minLevel = input.min_level ?? (level !== null ? Math.max(1, level - 2) : undefined);
  const maxLevel = input.max_level ?? (level !== null ? Math.min(60, level + 3) : undefined);

  // ForeverDB returns quests sorted by ID with no other ordering, and Forever's
  // new quests tend to have the highest IDs — so read the whole range rather
  // than stopping early, or new content is what gets cut. Cached for a day.
  const search = await searchQuestsAll({ zone: input.zone, minLevel, maxLevel, side }, 15);
  if ("error" in search && search.error) return { error: "ForeverDB quest search failed.", details: search, completed_count: done.count, freshness };

  const doneIds = new Set(done.quests.map((q) => q.id));
  const all = ((search as any).quests ?? []).map(slimQuest);

  const charClass = String(c.class ?? "").toLowerCase();
  const profs = new Set<string>(
    [...(c.professions?.primaries ?? []), ...(c.professions?.secondaries ?? [])]
      .map((p: any) => String(p?.name ?? "").toLowerCase())
      .filter(Boolean)
  );
  const filteredOut = { other_class: 0, profession_not_learned: 0 };

  const notDone = all
    .filter((q: any) => {
      if (!Number.isFinite(q.id) || doneIds.has(q.id)) return false;
      const reason = notForThisCharacter(q.zone, charClass, profs);
      if (reason) {
        filteredOut[reason as keyof typeof filteredOut]++;
        return false;
      }
      return true;
    })
    .map((q: any) => ({ ...q, in_log: logIds.has(q.id), players: playersSeen(q) }));

  // Only quests players have actually seen in Forever are recommended. Quests
  // ForeverDB knows only from original Classic data may not exist in Forever.
  // Unknown-source quests fill in only when confirmed ones are scarce.
  const seen = notDone.filter((q: any) => q.in_forever === "seen");
  const unknown = notDone.filter((q: any) => q.in_forever === "unknown");
  const classicOnly = notDone.filter((q: any) => q.in_forever === "classic_only");
  const usable = seen.length >= 15 ? seen : [...seen, ...unknown];

  // Rank: quests already in the log first, then closeness to the character's
  // level (at or above beats below), then how many players have done it.
  const levelScore = (q: any) => {
    if (level === null || typeof q.level !== "number") return 5;
    const d = q.level - level;
    return d >= 0 ? d : -d * 1.5;
  };
  const ranked = [...usable].sort(
    (a: any, b: any) =>
      Number(b.in_log) - Number(a.in_log) ||
      levelScore(a) - levelScore(b) ||
      (b.players ?? 0) - (a.players ?? 0)
  );

  // Zone summary from usable quests only: how many, what levels, and how
  // many players have been seen doing them — a read on where people level now.
  type ZoneAgg = { zone: string; quests_left: number; in_log: number; min_level: number; max_level: number; players_seen: number };
  const zones = new Map<string, ZoneAgg>();
  for (const q of usable) {
    const z = q.zone ?? q.starts?.zone ?? "Unknown";
    const agg = zones.get(z) ?? { zone: z, quests_left: 0, in_log: 0, min_level: 99, max_level: 0, players_seen: 0 };
    agg.quests_left++;
    if (q.in_log) agg.in_log++;
    if (typeof q.level === "number") {
      agg.min_level = Math.min(agg.min_level, q.level);
      agg.max_level = Math.max(agg.max_level, q.level);
    }
    agg.players_seen += q.players ?? 0;
    zones.set(z, agg);
  }
  const zones_ranked = [...zones.values()]
    .map((z) => ({ ...z, min_level: z.min_level === 99 ? null : z.min_level, max_level: z.max_level || null }))
    .sort((a, b) => b.quests_left - a.quests_left || b.players_seen - a.players_seen)
    .slice(0, 10);

  // The log can hold quests far below the character's level (outgrown). Flag
  // them so they aren't used to pick a zone.
  const outgrownInLog = logQuests.filter((lq) => {
    const rec = all.find((q: any) => q.id === lq.id);
    return !rec; // not in the level band searched → below/above range
  }).length;

  return {
    character: { level, faction: c.faction ?? null, class: c.class ?? null },
    filters: { zone: input.zone ?? null, min_level: minLevel ?? null, max_level: maxLevel ?? null, side: side ?? null },
    completed_count: done.count,
    quests_in_range: all.length,
    not_done: {
      confirmed_in_forever: seen.length,
      unknown_source: unknown.length,
      classic_data_only: classicOnly.length,
    },
    classic_only_examples: classicOnly.slice(0, 6).map((q: any) => `${q.name} (${q.zone ?? "?"})`),
    using: seen.length >= 15 ? "confirmed quests only" : "confirmed quests plus unknown-source quests (few confirmed ones in range)",
    hidden_not_for_this_character: filteredOut,
    quest_log: { ...questLog, quests_outside_level_range: outgrownInLog },
    zones_ranked,
    quests: ranked.slice(0, MAX_RETURNED),
    more_not_shown: Math.max(0, ranked.length - MAX_RETURNED),
    search_truncated: (search as any).truncated ?? false,
    planning_rules:
      "Pick zones from zones_ranked (quest count, level fit and players_seen), not from where old log quests happen to be. " +
      "Never recommend classic_data_only quests — they may not exist in Forever. " +
      "Quest levels come from ForeverDB and may be original Classic values; if a zone's levels look wrong for its usual range, say so. " +
      "Quests with in_log: true are already in the log: plan to finish them only if they're in this zone route or worth the trip.",
    freshness,
    credit: FOREVERDB_CREDIT,
  };
}

/** Highest player count ForeverDB reports for a quest's giver or turn-in. */
function playersSeen(q: any): number | null {
  const a = typeof q?.starts?.players === "number" ? q.starts.players : null;
  const b = typeof q?.ends?.players === "number" ? q.ends.players : null;
  if (a === null && b === null) return null;
  return Math.max(a ?? 0, b ?? 0);
}

/** Quest info from both sources: Blizzard's official record and ForeverDB's guide/chain/locations. */
export async function getQuestInfo(questId: number, region?: string) {
  const [blizzard, foreverdb] = await Promise.all([
    lookupQuest(questId, region),
    foreverDbConfigured() ? getQuestDetails(questId) : Promise.resolve(null),
  ]);
  return { blizzard, foreverdb, ...(foreverdb && !(foreverdb as any).error ? { credit: FOREVERDB_CREDIT } : {}) };
}
