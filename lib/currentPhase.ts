/**
 * Manually-pinned "what's current" facts for WoW: Forever.
 *
 * Same idea as the old Retail CURRENT_TIER override: the model's training
 * data predates Forever entirely (and its vanilla/Classic knowledge actively
 * misleads it), so the state of the game is stated here as fact rather than
 * re-derived from tool results. Update by hand when Blizzard ships a new
 * phase/patch (the next announced milestone is the Spring update).
 */
export const CURRENT_PHASE = {
  game: "World of Warcraft: Forever",
  launched: "2026-11-04",
  patch: "1.60.1",
  levelCap: 60,
  // Launch raids all unlock together. Before this date there is NO raiding
  // in Forever — endgame is dungeons, world content, professions, PvP.
  raidsUnlock: "2026-12-09",
  launchRaids: [
    "Barrow Deeps (10-player, new — Illidan's old prison beneath Kalimdor)",
    "Hyjal Summit (20-player, new)",
    "Onyxia's Lair (40-player, returning)",
  ],
  nextAnnounced:
    "Spring update: two new level-60 raids and two new dungeons. Summer: another new raid plus a revamped iconic raid. No exact dates pinned here — verify with web_search.",
  // Update this alongside the fields above whenever you refresh this file.
  asOf: "2026-11-21",
};

export function currentPhaseStatement(now: Date = new Date()): string {
  const p = CURRENT_PHASE;
  const raidsOpen = now.getTime() >= Date.parse(`${p.raidsUnlock}T00:00:00Z`);

  const raidLine = raidsOpen
    ? `The launch raids are OPEN (since ${p.raidsUnlock}): ${p.launchRaids.join("; ")}.`
    : `Raids are NOT open yet. The launch raids — ${p.launchRaids.join("; ")} — unlock on ${p.raidsUnlock}. ` +
      `Until then, do not give raid strategy or "best in slot from raid" advice as if it were playable; ` +
      `max-level endgame right now is dungeons, world content, professions, reputations and PvP.`;

  return (
    `As of ${p.asOf}: the game is ${p.game}, launched ${p.launched}, client patch ${p.patch}, level cap ${p.levelCap}. ` +
    `${raidLine} Looking ahead: ${p.nextAnnounced} ` +
    `Classic raids like Molten Core, Blackwing Lair and Ahn'Qiraj are NOT playable at launch even though they ` +
    `existed in original vanilla (some are expected later in revamped form — verify with web_search before ` +
    `saying when). Do not second-guess these facts from your training data.`
  );
}
