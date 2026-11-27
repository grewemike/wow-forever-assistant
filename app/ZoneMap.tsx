"use client";

import { useState } from "react";

export type MarkerQuest = { id: number; name: string | null; level: number | null; guide: string | null };
export type MapMarker = {
  kind: "start" | "end";
  npc: string | null;
  x: number;
  y: number;
  confirmed: boolean | null;
  quests: MarkerQuest[];
};
export type ZoneMapData = { zone: string; title: string | null; image: string | null; markers: MapMarker[] };

// WoW zone maps are 3:2 (1002x668 in game). Coordinates are 0-100 on both axes.
const W = 1000;
const H = 667;
const px = (x: number) => (x / 100) * W;
const py = (y: number) => (y / 100) * H;

function questLabel(q: MarkerQuest) {
  return `${q.name ?? `Quest ${q.id}`}${q.level ? ` (${q.level})` : ""}`;
}

// A pick-up and a turn-in at the same NPC would sit on top of each other;
// nudge the turn-in marker aside on the drawing (the list keeps true coords).
function displayOffsets(markers: MapMarker[]): [number, number][] {
  return markers.map((m) => {
    if (m.kind !== "end") return [0, 0];
    const clash = markers.some(
      (o) => o.kind === "start" && Math.abs(px(o.x) - px(m.x)) < 22 && Math.abs(py(o.y) - py(m.y)) < 22
    );
    return clash ? [26, 8] : [0, 0];
  });
}

export default function ZoneMap({ map }: { map: ZoneMapData }) {
  const [active, setActive] = useState<number | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const showImage = Boolean(map.image) && !imageFailed;
  const offsets = displayOffsets(map.markers);

  return (
    <figure className="zonemap">
      <figcaption className="zonemap-head">
        <span className="zonemap-zone">{map.zone}</span>
        {map.title && <span className="zonemap-title">{map.title}</span>}
        <span className="zonemap-legend">
          <span className="zm-key start">!</span> pick up
          <span className="zm-key end">?</span> turn in
        </span>
      </figcaption>

      <svg
        className="zonemap-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Map of ${map.zone} with ${map.markers.length} quest markers`}
      >
        {showImage ? (
          <image
            href={map.image!}
            x={0}
            y={0}
            width={W}
            height={H}
            preserveAspectRatio="none"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <g className="zm-grid">
            <rect x={0} y={0} width={W} height={H} className="zm-bg" />
            {Array.from({ length: 9 }, (_, i) => (i + 1) * 10).map((v) => (
              <g key={v}>
                <line x1={px(v)} y1={0} x2={px(v)} y2={H} />
                <line x1={0} y1={py(v)} x2={W} y2={py(v)} />
                <text x={px(v) + 4} y={14} className="zm-axis">{v}</text>
                <text x={4} y={py(v) - 4} className="zm-axis">{v}</text>
              </g>
            ))}
            <text x={W / 2} y={H / 2} className="zm-watermark">{map.zone}</text>
          </g>
        )}

        {map.markers.map((m, i) => {
          const isActive = active === i;
          return (
            <g
              key={i}
              className={`zm-marker ${m.kind} ${m.confirmed === false ? "unconfirmed" : ""} ${isActive ? "active" : ""}`}
              transform={`translate(${px(m.x) + offsets[i][0]} ${py(m.y) + offsets[i][1]})`}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onClick={() => setActive(isActive ? null : i)}
              tabIndex={0}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
            >
              <title>
                {`${i + 1}. ${m.npc ?? "Unknown NPC"} (${m.x.toFixed(1)}, ${m.y.toFixed(1)})\n` +
                  m.quests.map((q) => `${m.kind === "start" ? "Pick up" : "Turn in"}: ${questLabel(q)}`).join("\n") +
                  (m.confirmed === false ? "\nLocation from original Classic data, not confirmed in Forever" : "")}
              </title>
              <circle r={isActive ? 17 : 14} className="zm-dot" />
              <text className="zm-glyph" dy="0.35em">{m.kind === "start" ? "!" : "?"}</text>
              <g transform="translate(13 -13)">
                <circle r={9} className="zm-badge" />
                <text className="zm-num" dy="0.35em">{i + 1}</text>
              </g>
            </g>
          );
        })}
      </svg>

      <ol className="zonemap-list">
        {map.markers.map((m, i) => (
          <li
            key={i}
            className={active === i ? "active" : ""}
            onMouseEnter={() => setActive(i)}
            onMouseLeave={() => setActive(null)}
          >
            <span className={`zm-key ${m.kind}`}>{m.kind === "start" ? "!" : "?"}</span>
            <span className="zm-npc">
              {m.npc ?? "Unknown NPC"}{" "}
              <span className="zm-coords">
                {m.x.toFixed(1)}, {m.y.toFixed(1)}
              </span>
              {m.confirmed === false && <span className="zm-warn" title="From original Classic data, not confirmed in Forever"> unconfirmed</span>}
            </span>
            <span className="zm-quests">
              {m.quests.map((q, j) => (
                <span key={q.id}>
                  {j > 0 && " · "}
                  {q.guide ? (
                    <a href={q.guide} target="_blank" rel="noreferrer">{questLabel(q)}</a>
                  ) : (
                    <span title={`Quest ID ${q.id}`}>{questLabel(q)}</span>
                  )}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ol>
      <div className="zonemap-credit">
        Locations from <a href="https://foreverdb.net" target="_blank" rel="noreferrer">ForeverDB.net</a>
        {!showImage && " · save a map image to public/maps to show map art"}
      </div>
    </figure>
  );
}
