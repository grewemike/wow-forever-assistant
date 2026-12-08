import type Anthropic from "@anthropic-ai/sdk";
import { getCompletedQuests, getCurrentQuests, getForeverCharacter, lookupItem, searchItems } from "./blizzard";
import { getLevelingQuests, getQuestInfo } from "./leveling";

const REGION_PROP = {
  type: "string",
  enum: ["us", "eu", "kr", "tw"],
  description: "Battle.net region. Optional — defaults to the server's configured region (usually 'us').",
} as const;

export const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "get_forever_character",
    description:
      "Fetch a WoW: Forever character's live data from Blizzard's API: level, race/class, faction, ruleset (PvE/PvP/RP/Hardcore megaserver), guild, equipped gear with item levels and enchants, talent point allocation across their three trees, and profession skill. Results include how fresh Blizzard's copy is. Forever has NO realms — characters are identified by first name + surname (unique per region). Use this whenever the user asks about their own or another named character's gear, talents, or progress.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Character's first (main) name, e.g. 'Judgement'" },
        surname: { type: "string", description: "Character's surname (secondary name), e.g. 'Judy'" },
        region: REGION_PROP,
        force_refresh: {
          type: "boolean",
          description:
            "Set true when the user asks to refresh/update their character, says their gear/talents/level changed, or says the data looks out of date. Skips the app's 5-minute cache and fetches Blizzard's newest copy.",
        },
      },
      required: ["name", "surname"],
    },
  },
  {
    name: "get_leveling_quests",
    description:
      "Plan a WoW: Forever character's leveling: returns quests confirmed in Forever that they haven't completed, near their level (or in a named zone), ranked by level fit and player activity, plus zones_ranked with quest counts, level ranges and how many players have been seen there. Uses the character's live level, faction and completed-quest list from Blizzard, and the quest list from ForeverDB. Use this whenever the user asks what to do next, where to level, or which quests they're missing. If ForeverDB isn't configured it returns the completed-quest list instead so you can avoid suggesting done quests.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Character's first name" },
        surname: { type: "string", description: "Character's surname" },
        region: REGION_PROP,
        zone: { type: "string", description: "Optional zone name to focus on, e.g. 'Riverglades'" },
        min_level: { type: "number", description: "Optional lowest quest level (default: character level - 3)" },
        max_level: { type: "number", description: "Optional highest quest level (default: character level + 3)" },
        force_refresh: { type: "boolean", description: "Set true if the user says their progress changed or the data looks stale." },
      },
      required: ["name", "surname"],
    },
  },
  {
    name: "get_current_quests",
    description:
      "List the quests currently in a WoW: Forever character's quest log (id + name), from Blizzard, as of their last logout. Use when the user asks what's in their log, wants to plan a route around quests they already have, or asks which of their current quests to do first. If it comes back empty or unavailable, say so and ask the user which quests they have.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        surname: { type: "string" },
        region: REGION_PROP,
        force_refresh: { type: "boolean" },
      },
      required: ["name", "surname"],
    },
  },
  {
    name: "get_completed_quests",
    description:
      "List every quest a WoW: Forever character has completed (id + name) from Blizzard. Use to answer 'have I done X?' or to check a quest chain's progress.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        surname: { type: "string" },
        region: REGION_PROP,
        force_refresh: { type: "boolean" },
      },
      required: ["name", "surname"],
    },
  },
  {
    name: "show_zone_map",
    description:
      "Display a zone map under your reply with markers for quest givers (!) and turn-ins (?), using ForeverDB coordinates. Call it once per zone you recommend (at most 3 per reply), passing the IDs of the quests you are recommending there. Works best right after get_leveling_quests or lookup_forever_quest, but any quest ID works. Only positions inside the named zone are plotted.",
    input_schema: {
      type: "object",
      properties: {
        zone: { type: "string", description: "Zone name exactly as the quest data names it, e.g. 'Riverglades', 'Stranglethorn Vale'" },
        quest_ids: { type: "array", items: { type: "number" }, description: "Quest IDs to plot (max 40)" },
        include: { type: "string", enum: ["starts", "ends", "both"], description: "Quest givers, turn-ins, or both (default both)" },
        title: { type: "string", description: "Optional short caption, e.g. 'Riverglades: first pass'" },
      },
      required: ["zone", "quest_ids"],
    },
  },
  {
    name: "search_forever_items",
    description:
      "Search WoW: Forever's item database by name to get item IDs and basic info. Known to be unreliable on Forever (sometimes returns no real matches) — if it comes back empty, use web_search on wowhead.com/forever.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Item name or part of it" },
        region: REGION_PROP,
      },
      required: ["query"],
    },
  },
  {
    name: "lookup_forever_item",
    description:
      "Official Blizzard lookup for a WoW: Forever item by numeric ID: name, quality, item level, required level, stats, binding, and source metadata. Forever items differ from original vanilla items even when the name matches — always use this or web_search rather than memory for stats.",
    input_schema: {
      type: "object",
      properties: { item_id: { type: "number" }, region: REGION_PROP },
      required: ["item_id"],
    },
  },
  {
    name: "lookup_forever_quest",
    description:
      "Look up a WoW: Forever quest by numeric ID: Blizzard's official record plus (if configured) ForeverDB's details — quest giver and turn-in with map coordinates, the chain before/after it, and a guide link. For bugged-step workarounds, also use web_search (Wowhead Forever comments).",
    input_schema: {
      type: "object",
      properties: { quest_id: { type: "number" }, region: REGION_PROP },
      required: ["quest_id"],
    },
  },
];

export async function dispatchTool(name: string, input: any): Promise<unknown> {
  try {
    switch (name) {
      case "get_forever_character":
        return await getForeverCharacter(input.name, input.surname, input.region, input.force_refresh === true);
      case "search_forever_items":
        return await searchItems(input.query, input.region);
      case "lookup_forever_item":
        return await lookupItem(input.item_id, input.region);
      case "lookup_forever_quest":
        return await getQuestInfo(input.quest_id, input.region);
      case "get_leveling_quests":
        return await getLevelingQuests(input);
      case "get_current_quests":
        return await getCurrentQuests(input.name, input.surname, input.region, input.force_refresh === true);
      case "get_completed_quests":
        return await getCompletedQuests(input.name, input.surname, input.region, input.force_refresh === true);
      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
