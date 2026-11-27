import { promises as fs } from "fs";
import path from "path";
import { getQuestDetails } from "./tools/foreverdb";

/**
 * Zone maps with quest markers.
 *
 * ForeverDB gives quest giver / turn-in positions as x,y in percent (0-100)
 * of the zone map — the same numbers the in-game map and /way use. The model
 * calls show_zone_map with the quests it recommended; we turn their
 * coordinates into markers and the page draws them.
 *
 * Map art: if public/maps/<zone-slug>.(webp|png|jpg|jpeg) exists, markers are
 * drawn on it; otherwise the page draws a plain grid. Map images are
 * Blizzard's artwork — public/maps/ is gitignored so they stay on your PC.
 */

export type MarkerQuest = {
  id: number;
  name: string | null;
  level: number | null;
  guide: string | null;
};

export type MapMarker = {
  kind: "start" | "end";
  npc: string | null;
  x: number;
  y: number;
  /** false when ForeverDB's position comes from original Classic data, not seen in Forever */
  confirmed: boolean | null;
  quests: MarkerQuest[];
};

export type ZoneMap = {
  zone: string;
  title: string | null;
  image: string | null;
  markers: MapMarker[];
};

type SlimQuest = {
  id: number;
  name: string | null;
  level: number | null;
  zone: string | null;
  starts: SlimPlace | null;
  ends: SlimPlace | null;
  guide?: string | null;
};

type SlimPlace = {
  name: string | null;
  zone: string | null;
  x: number | null;
  y: number | null;
  confirmed_in_forever: boolean | null;
};

export function zoneSlug(zone: string): string {
  return zone
    .normalize("NFKD")
    .replace(new RegExp("[\\u0300-\\u036f]", "g"), "")
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function sameZone(a: string | null, b: string): boolean {
  if (!a) return false;
  return zoneSlug(a) === zoneSlug(b);
}

const MAPS_DIR = path.join(process.cwd(), "public", "maps");
const IMAGE_EXTS = ["webp", "png", "jpg", "jpeg"];

async function findMapImage(zone: string): Promise<string | null> {
  const slug = zoneSlug(zone);
  for (const ext of IMAGE_EXTS) {
    try {
      await fs.access(path.join(MAPS_DIR, `${slug}.${ext}`));
      return `/maps/${slug}.${ext}`;
    } catch {
      // not there — try the next extension
    }
  }
  return null;
}

/**
 * Every quest record seen in tool results during one chat turn, so a map can
 * be drawn without re-fetching. Quests not seen this turn are fetched from
 * ForeverDB (cached for a day).
 */
export class QuestRegistry {
  private quests = new Map<number, SlimQuest>();

  ingest(toolName: string, result: any) {
    if (!result || typeof result !== "object") return;
    if (toolName === "get_leveling_quests" && Array.isArray(result.quests)) {
      for (const q of result.quests) this.add(q);
    }
    if (toolName === "lookup_forever_quest" && result.foreverdb && !result.foreverdb.error) {
      this.add(result.foreverdb);
    }
  }

  private add(q: any) {
    const id = Number(q?.id);
    if (Number.isFinite(id)) this.quests.set(id, q as SlimQuest);
  }

  async get(id: number): Promise<SlimQuest | null> {
    const known = this.quests.get(id);
    if (known) return known;
    const fetched: any = await getQuestDetails(id);
    if (!fetched || fetched.error) return null;
    this.add(fetched);
    return fetched as SlimQuest;
  }
}

const MERGE_DISTANCE = 1.2; // map percent — NPCs this close share one marker

export async function buildZoneMap(
  registry: QuestRegistry,
  input: { zone: string; quest_ids: number[]; include?: "starts" | "ends" | "both"; title?: string }
): Promise<{ map: ZoneMap | null; summary: Record<string, unknown> }> {
  const zone = String(input.zone ?? "").trim();
  if (!zone) return { map: null, summary: { error: "zone is required" } };

  const ids = [...new Set((input.quest_ids ?? []).map(Number).filter(Number.isFinite))].slice(0, 40);
  const include = input.include ?? "both";
  const markers: MapMarker[] = [];
  const noCoords: number[] = [];
  const otherZone: number[] = [];
  const notFound: number[] = [];

  const records = await Promise.all(ids.map((id) => registry.get(id)));

  records.forEach((q, i) => {
    if (!q) {
      notFound.push(ids[i]);
      return;
    }
    const quest: MarkerQuest = {
      id: q.id,
      name: q.name ?? null,
      level: typeof q.level === "number" ? q.level : null,
      guide: typeof q.guide === "string" ? q.guide : null,
    };
    let placed = false;
    let anyCoords = false;

    const places: ["start" | "end", SlimPlace | null][] = [];
    if (include !== "ends") places.push(["start", q.starts]);
    if (include !== "starts") places.push(["end", q.ends]);

    for (const [kind, p] of places) {
      if (!p || typeof p.x !== "number" || typeof p.y !== "number") continue;
      anyCoords = true;
      // A quest's giver can be in another zone (e.g. a Booty Bay chain that
      // ends in Riverglades) — only plot the positions inside this map.
      if (!sameZone(p.zone ?? q.zone, zone)) continue;

      const existing = markers.find(
        (m) =>
          m.kind === kind &&
          Math.hypot(m.x - p.x!, m.y - p.y!) <= MERGE_DISTANCE &&
          (m.npc ?? "") === (p.name ?? "")
      );
      if (existing) {
        if (!existing.quests.some((x) => x.id === quest.id)) existing.quests.push(quest);
      } else {
        markers.push({
          kind,
          npc: p.name ?? null,
          x: Math.max(0, Math.min(100, p.x)),
          y: Math.max(0, Math.min(100, p.y)),
          confirmed: p.confirmed_in_forever ?? null,
          quests: [quest],
        });
      }
      placed = true;
    }

    if (!anyCoords) noCoords.push(q.id);
    else if (!placed) otherZone.push(q.id);
  });

  // Read top-left to bottom-right, so numbering follows the map.
  markers.sort((a, b) => a.y - b.y || a.x - b.x);

  const image = await findMapImage(zone);
  const map: ZoneMap | null = markers.length
    ? { zone, title: input.title ?? null, image, markers }
    : null;

  return {
    map,
    summary: {
      shown: Boolean(map),
      zone,
      markers: markers.length,
      map_art: image ? "user-supplied image" : "plain grid (no map image saved for this zone)",
      quests_without_coordinates: noCoords,
      quests_located_in_other_zones: otherZone,
      quests_not_found: notFound,
      note: map
        ? "The map is displayed under your reply automatically. Don't paste coordinates for every quest; mention key hubs only."
        : "Nothing to plot for this zone — none of these quests have coordinates there.",
    },
  };
}
