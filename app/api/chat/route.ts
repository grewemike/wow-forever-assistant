import { NextRequest, NextResponse } from "next/server";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropic, MODEL } from "@/lib/anthropic";
import { getSystemPrompt } from "@/lib/systemPrompt";
import { TOOL_DEFINITIONS, dispatchTool } from "@/lib/tools";
import { addCosts, costOf, ZERO_COST } from "@/lib/pricing";
import { getUsageSummary, recordSpend } from "@/lib/usageStore";
import { buildZoneMap, QuestRegistry, type ZoneMap } from "@/lib/maps";
import { CHARACTER_NOTE_PREFIX, compactHistory, slimForModel } from "@/lib/history";

export const runtime = "nodejs";

const CUSTOM_TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((t) => t.name));

const TOOLS: Anthropic.Messages.ToolUnion[] = [
  ...TOOL_DEFINITIONS,
  // Server-side tool — Anthropic runs the search, no client execution needed.
  // max_uses caps searches per request: each costs $0.01 plus the tokens of
  // the pages it pulls in, which is often the most expensive part of a reply.
  { type: "web_search_20260209", name: "web_search", max_uses: 3 },
];

const MAX_TOOL_ITERATIONS = 6;

export async function POST(req: NextRequest) {
  let body: {
    messages?: Anthropic.MessageParam[];
    message?: string;
    character?: { name?: string; surname?: string; region?: string } | null;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY is not set on the server. Copy .env.local.example to .env.local and fill it in." },
      { status: 500 }
    );
  }

  // Finished turns are reduced to question + answer before re-sending — see
  // lib/history.ts. This is the biggest saving on longer chats.
  const priorMessages = compactHistory(body.messages ?? []);
  const userText = body.message ?? "";
  if (!userText.trim() && priorMessages.length === 0) {
    return NextResponse.json({ error: "Empty message" }, { status: 400 });
  }

  // Saved "my character" from the app settings, so the assistant can look the
  // character up straight away instead of asking or answering generically.
  const clean = (v: unknown, max: number) =>
    typeof v === "string" ? v.replace(/[^\p{L}\p{N}' -]/gu, "").trim().slice(0, max) : "";
  const charName = clean(body.character?.name, 24);
  const charSurname = clean(body.character?.surname, 24);
  const charRegion = ["us", "eu", "kr", "tw"].includes(String(body.character?.region)) ? String(body.character?.region) : "";
  const characterNote =
    charName && charSurname
      ? `${CHARACTER_NOTE_PREFIX} ${charName} ${charSurname}${charRegion ? ` (region ${charRegion})` : ""}. ` +
        `Use this character whenever a question depends on the player's own character (level, gear, quests, ` +
        `talents, professions, "what should I do next") and no other character is named. Don't look it up for ` +
        `general questions that don't need it.`
      : "";

  const messages: Anthropic.MessageParam[] = [
    ...priorMessages,
    // Content as an array (not a bare string) so markCacheBreakpoint below has
    // a content block it can tag, uniformly with tool_result messages.
    ...(userText.trim()
      ? [
          {
            role: "user" as const,
            content: [
              ...(characterNote ? [{ type: "text" as const, text: characterNote }] : []),
              { type: "text" as const, text: userText },
            ],
          },
        ]
      : []),
  ];

  // messages we return get round-tripped through the client and back as next
  // turn's priorMessages — including any cache_control we set on them. Strip
  // inherited tags before this request adds its own, or they accumulate one
  // per turn and blow past the API's 4-breakpoint limit after a few messages.
  for (const m of messages) {
    if (Array.isArray(m.content)) {
      for (const block of m.content) {
        delete (block as { cache_control?: unknown }).cache_control;
      }
    }
  }

  // web_search's dynamic filtering runs code execution server-side and spins
  // up a container; if a custom tool_use lands in the same turn, the follow-up
  // request must carry that container id forward or the API 400s.
  let containerId: string | undefined;

  // Keep exactly one active prompt-cache breakpoint on the growing message
  // history, moving it to the newest message each iteration and clearing the
  // old one — a tool-heavy turn makes several sequential requests, and each
  // one should reuse everything before its latest addition instead of
  // reprocessing the whole conversation at full price.
  // Estimated cost of every API request made while answering this message.
  let turnCost = ZERO_COST;
  // Quests seen in tool results this turn, and maps the model asked to show.
  const registry = new QuestRegistry();
  const maps: ZoneMap[] = [];

  let cacheMarkedIndex = -1;
  function markCacheBreakpoint() {
    if (cacheMarkedIndex >= 0 && cacheMarkedIndex < messages.length) {
      const prevContent = messages[cacheMarkedIndex].content;
      if (Array.isArray(prevContent) && prevContent.length > 0) {
        delete (prevContent[prevContent.length - 1] as { cache_control?: unknown }).cache_control;
      }
    }
    const idx = messages.length - 1;
    const content = messages[idx]?.content;
    if (Array.isArray(content) && content.length > 0) {
      // 5-minute cache for the conversation: writing to it costs 1.25x input
      // vs 2x for the 1-hour cache, and a chat's next message or tool step
      // almost always comes within 5 minutes. (The system prompt, which never
      // changes, keeps the 1-hour cache.)
      (content[content.length - 1] as { cache_control?: unknown }).cache_control = {
        type: "ephemeral",
        ttl: "5m",
      };
      cacheMarkedIndex = idx;
    }
  }

  try {
    for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
      markCacheBreakpoint();

      const response = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 4096,
        system: [
          {
            type: "text",
            text: getSystemPrompt(),
            // System (and the tools rendered before it) only change when the
            // raid-unlock date passes, so they are byte-identical across
            // requests — this is the single highest-value cache breakpoint.
            cache_control: { type: "ephemeral", ttl: "1h" },
          },
        ],
        tools: TOOLS,
        output_config: { effort: "medium" },
        container: containerId,
        messages,
      });

      if (response.container?.id) {
        containerId = response.container.id;
      }

      const u = response.usage;
      const reqCost = costOf(response.model, u);
      turnCost = addCosts(turnCost, reqCost);
      // Record per request, not per turn, so a turn that later errors out
      // still counts what it already spent.
      await recordSpend(reqCost).catch((e) => console.error("[usage] could not save:", e));
      console.log(
        `[usage] model=${response.model} in=${u.input_tokens} out=${u.output_tokens} ` +
          `cache_write=${u.cache_creation_input_tokens ?? 0} cache_read=${u.cache_read_input_tokens ?? 0} ` +
          `searches=${reqCost.webSearches} est=$${reqCost.usd.toFixed(4)}`
      );

      if (response.stop_reason === "refusal") {
        return NextResponse.json(
          { error: "The model declined to answer this request.", messages, cost: turnCost, usage: await getUsageSummary() },
          { status: 200 }
        );
      }

      messages.push({ role: "assistant", content: response.content });

      const toolUses = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
      );

      if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
        const textBlocks = response.content.filter((b) => b.type === "text") as Anthropic.TextBlock[];
        const reply = textBlocks.map((b) => b.text).join("\n\n");
        return NextResponse.json({ reply, messages, maps, cost: turnCost, usage: await getUsageSummary() });
      }

      // Only our custom (client-executed) tools need a result appended here —
      // server-side tools like web_search resolve automatically within the
      // same response and don't produce a tool_use block we need to answer.
      const customCalls = toolUses.filter((t) => CUSTOM_TOOL_NAMES.has(t.name));
      if (customCalls.length === 0) {
        // Only server-side tools were used but stop_reason was tool_use
        // (shouldn't normally happen) — re-send to let the model continue.
        continue;
      }

      // Data tools run in parallel first; maps run after, so they can use
      // quest records returned by data tools in the same step.
      const runCall = async (call: Anthropic.ToolUseBlock): Promise<Anthropic.ToolResultBlockParam> => {
        let result: unknown;
        if (call.name === "show_zone_map") {
          if (maps.length >= 3) {
            result = { shown: false, note: "Already showing 3 maps for this reply; skip the rest." };
          } else {
            const built = await buildZoneMap(registry, call.input as any);
            if (built.map) maps.push(built.map);
            result = built.summary;
          }
        } else {
          result = await dispatchTool(call.name, call.input);
          registry.ingest(call.name, result);
        }
        // Maps above used the full result; Claude gets the trimmed version.
        return {
          type: "tool_result" as const,
          tool_use_id: call.id,
          content: JSON.stringify(slimForModel(result) ?? {}),
        };
      };

      const dataCalls = customCalls.filter((c) => c.name !== "show_zone_map");
      const mapCalls = customCalls.filter((c) => c.name === "show_zone_map");
      const dataResults = await Promise.all(dataCalls.map(runCall));
      const mapResults: Anthropic.ToolResultBlockParam[] = [];
      for (const call of mapCalls) mapResults.push(await runCall(call));
      // Keep results in the same order as the tool_use blocks.
      const byId = new Map([...dataResults, ...mapResults].map((r) => [r.tool_use_id, r]));
      const toolResults = customCalls.map((c) => byId.get(c.id)!);

      messages.push({ role: "user", content: toolResults });
    }

    return NextResponse.json(
      { error: "Too many tool iterations without a final answer.", messages, cost: turnCost, usage: await getUsageSummary() },
      { status: 200 }
    );
  } catch (err) {
    console.error(err);
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: message, cost: turnCost, usage: await getUsageSummary().catch(() => null) },
      { status: 500 }
    );
  }
}
