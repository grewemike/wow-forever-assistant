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

  // Default band: a little below to a little above the character's level.
  const minLevel = input.min_level ?? (level !== null ? Math.max(1, level - 3) : undefined);
  const maxLevel = input.max_level ?? (level !== null ? Math.min(60, level + 3) : undefined);

  const search = await searchQuestsAll({ zone: input.zone, minLevel, maxLevel, side }, input.zone ? 3 : 5);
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

  const remaining = all
    .filter((q: any) => {
      if (!Number.isFinite(q.id) || doneIds.has(q.id)) return false;
      const reason = notForThisCharacter(q.zone, charClass, profs);
      if (reason) {
        filteredOut[reason as keyof typeof filteredOut]++;
        return false;
      }
      return true;
    })
    .map((q: any) => ({ ...q, in_log: logIds.has(q.id) }))
    .sort((a: any, b: any) => Number(b.in_log) - Number(a.in_log) || (a.level ?? 0) - (b.level ?? 0));

  // Which zones have the most quests left — a quick read on where to go next.
  const byZone: Record<string, number> = {};
  for (const q of remaining) {
    const z = q.zone ?? q.starts?.zone ?? "Unknown";
    byZone[z] = (byZone[z] ?? 0) + 1;
  }
  const zones_with_most_left = Object.entries(byZone)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([zone, count]) => ({ zone, quests_left: count }));

  return {
    character: { level, faction: c.faction ?? null, class: c.class ?? null },
    filters: { zone: input.zone ?? null, min_level: minLevel ?? null, max_level: maxLevel ?? null, side: side ?? null },
    completed_count: done.count,
    quests_in_range: all.length,
    quests_not_done: remaining.length,
    hidden_not_for_this_character: filteredOut,
    quest_log: questLog,
    note_on_in_log: "Quests with in_log: true are already in the character's quest log (listed first) — plan around finishing and turning those in; don't present them as new pick-ups.",
    zones_with_most_left,
    quests: remaining.slice(0, MAX_RETURNED),
    more_not_shown: Math.max(0, remaining.length - MAX_RETURNED),
    search_truncated: (search as any).truncated ?? false,
    freshness,
    credit: FOREVERDB_CREDIT,
  };
}

/** Quest info from both sources: Blizzard's official record and ForeverDB's guide/chain/locations. */
export async function getQuestInfo(questId: number, region?: string) {
  const [blizzard, foreverdb] = await Promise.all([
    lookupQuest(questId, region),
    foreverDbConfigured() ? getQuestDetails(questId) : Promise.resolve(null),
  ]);
  return { blizzard, foreverdb, ...(foreverdb && !(foreverdb as any).error ? { credit: FOREVERDB_CREDIT } : {}) };
}
