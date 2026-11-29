import type Anthropic from "@anthropic-ai/sdk";

/**
 * Credit saver: shrink finished turns before re-sending the conversation.
 *
 * Every message re-sends the whole conversation to Claude. A tool-heavy
 * answer leaves behind tool calls, raw tool results (dozens of quest
 * records, character gear) and web search results that can be tens of
 * thousands of tokens, and all of that used to ride along on every later
 * message. Once a turn is finished, Claude only needs what was asked and what
 * it answered, so earlier turns are reduced to: the user's text, then the
 * final reply text. If a later question needs fresh data, the tools are
 * cached and cheap to call again.
 *
 * The turn in progress is never touched — only turns that already ended.
 */

/** Marks the app-added character note so it can be dropped from old turns. */
export const CHARACTER_NOTE_PREFIX = "[App setting: default character]";

type Msg = Anthropic.MessageParam;
type Block = Exclude<Msg["content"], string>[number];

function isUserTextMessage(m: Msg): boolean {
  if (m.role !== "user") return false;
  if (typeof m.content === "string") return true;
  return m.content.some((b) => b.type === "text");
}

function userText(m: Msg): string {
  if (typeof m.content === "string") return m.content;
  return m.content
    .filter((b): b is Anthropic.TextBlockParam => b.type === "text")
    .map((b) => b.text)
    .filter((t) => !t.startsWith(CHARACTER_NOTE_PREFIX))
    .join("\n\n");
}

function assistantText(m: Msg): string {
  if (typeof m.content === "string") return m.content;
  return (m.content as Block[])
    .filter((b): b is Anthropic.TextBlockParam => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/**
 * Reduce every finished turn to [user text, assistant final text].
 * A turn starts at a user message containing text (not just tool results).
 */
export function compactHistory(messages: Msg[]): Msg[] {
  // Find where each turn starts.
  const starts: number[] = [];
  messages.forEach((m, i) => {
    if (isUserTextMessage(m)) starts.push(i);
  });
  if (starts.length === 0) return messages;

  const out: Msg[] = [];
  for (let t = 0; t < starts.length; t++) {
    const from = starts[t];
    const to = t + 1 < starts.length ? starts[t + 1] : messages.length;
    const turn = messages.slice(from, to);

    const question = userText(turn[0]).trim();
    // The answer is the text of the last assistant message in the turn.
    const lastAssistant = [...turn].reverse().find((m) => m.role === "assistant");
    const answer = lastAssistant ? assistantText(lastAssistant).trim() : "";

    out.push({ role: "user", content: [{ type: "text", text: question || "(empty message)" }] });
    out.push({
      role: "assistant",
      content: [{ type: "text", text: answer || "(No answer was given to this message.)" }],
    });
  }
  return out;
}

/**
 * Credit saver: trim a tool result before it goes to Claude. Drops empty
 * values (null, "", [], {}), drops link fields Claude doesn't need (maps get
 * them separately), and rounds long decimals. The untrimmed result is still
 * used for maps.
 */
const DROP_KEYS = new Set(["guide", "fetched_at", "credit_url"]);

export function slimForModel(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : Math.round(value * 10) / 10;
  }
  if (typeof value === "string") return value === "" ? undefined : value;
  if (Array.isArray(value)) {
    const arr = value.map(slimForModel).filter((v) => v !== undefined);
    return arr.length ? arr : undefined;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DROP_KEYS.has(k)) continue;
      const slim = slimForModel(v);
      if (slim !== undefined) out[k] = slim;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value;
}
