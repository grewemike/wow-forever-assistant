# WoW: Forever Assistant

A personal chat assistant for **World of Warcraft: Forever** that answers leveling, quest, talent, gear and profession questions from live data instead of out-of-date vanilla knowledge.

![Screenshot of the assistant (example data)](docs/screenshot.png)

## What it does

- **Character lookup**: reads a character's level, class, gear, talent points and professions from Blizzard's Battle.net API (Forever's realmless `profile-forever` namespace).
- **Leveling planner**: reads which quests the character has already completed (Blizzard), then uses **[ForeverDB](https://foreverdb.net)** quest data to suggest quests they haven't done yet near their level, with quest givers, map coordinates and quest chains.
- **Live guides**: uses web search on Forever-specific sources (Wowhead Forever, Icy Veins, etc.) for walkthroughs, builds and bugged-quest workarounds.
- **Cost meter**: tracks estimated Claude API spend per answer, per day and per month.

It runs as a small Next.js app on my own PC, used by me and possibly a few friends. It is not a public service and has no ads or paid features.

## How it uses ForeverDB

- Quest searches by level range, zone and faction, plus single-quest details (`/api/v1/quests`, `/api/v1/quests/{id}`).
- Results are cached for 24 hours to keep request volume low: a handful of requests per planning question, well under the free tier's limits.
- Every answer that uses ForeverDB data ends with a visible **"Data from ForeverDB.net"** link, and the page footer credits ForeverDB as well.
- The API key lives only in a local `.env.local` file and is never committed or shipped.

## Tech

Next.js · TypeScript · Claude API (tool use) · Battle.net API · ForeverDB API

## Running it yourself

1. `npm install`
2. Copy `.env.local.example` to `.env.local` and fill in **your own** keys (Anthropic, Battle.net, and optionally ForeverDB).
3. `npm run dev`, then open http://localhost:3000. On Windows, double-click `start-dev.cmd`.

Bring your own API keys. Usage is billed to whoever's keys are in `.env.local`.

## Credits

Quest data from [ForeverDB.net](https://foreverdb.net). Character data from Blizzard's Battle.net API. World of Warcraft is a trademark of Blizzard Entertainment; this is an unofficial fan project.
