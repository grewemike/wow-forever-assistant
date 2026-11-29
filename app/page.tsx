"use client";

import { useEffect, useRef, useState, FormEvent, KeyboardEvent } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import ZoneMap, { type ZoneMapData } from "./ZoneMap";

type TurnCost = {
  usd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches: number;
  priceKnown: boolean;
};

type UsageSummary = {
  todayUsd: number;
  monthUsd: number;
  allTimeUsd: number;
  requests: number;
  balance: null | {
    startingUsd: number;
    since: string;
    spentSinceUsd: number;
    remainingUsd: number;
  };
};

type UiMessage = {
  role: "user" | "assistant" | "error";
  text: string;
  cost?: TurnCost;
  maps?: ZoneMapData[];
};

// Tables scroll sideways inside the bubble instead of stretching it, and
// links open in a new tab so the chat isn't lost.
const markdownComponents: Components = {
  table: ({ node, ...props }) => (
    <div className="md-table-wrap">
      <table {...props} />
    </div>
  ),
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
};

type SavedCharacter = { name: string; surname: string; region: string };
const CHARACTER_KEY = "forever-assistant:character";

function loadCharacter(): SavedCharacter | null {
  try {
    const raw = localStorage.getItem(CHARACTER_KEY);
    const c = raw ? JSON.parse(raw) : null;
    return c?.name && c?.surname ? c : null;
  } catch {
    return null;
  }
}

function saveCharacter(c: SavedCharacter | null) {
  try {
    if (c) localStorage.setItem(CHARACTER_KEY, JSON.stringify(c));
    else localStorage.removeItem(CHARACTER_KEY);
  } catch {
    // storage unavailable — the setting just won't persist
  }
}

function CharacterPicker({
  character,
  onChange,
}: {
  character: SavedCharacter | null;
  onChange: (c: SavedCharacter | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(character?.name ?? "");
  const [surname, setSurname] = useState(character?.surname ?? "");
  const [region, setRegion] = useState(character?.region ?? "us");

  function startEdit() {
    setName(character?.name ?? "");
    setSurname(character?.surname ?? "");
    setRegion(character?.region ?? "us");
    setEditing(true);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !surname.trim()) return;
    onChange({ name: name.trim(), surname: surname.trim(), region });
    setEditing(false);
  }

  if (editing) {
    return (
      <form className="charpick editing" onSubmit={submit}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="First name" maxLength={24} autoFocus />
        <input value={surname} onChange={(e) => setSurname(e.target.value)} placeholder="Surname" maxLength={24} />
        <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Region">
          <option value="us">US</option>
          <option value="eu">EU</option>
          <option value="kr">KR</option>
          <option value="tw">TW</option>
        </select>
        <button type="submit" disabled={!name.trim() || !surname.trim()}>Save</button>
        <button type="button" className="ghost" onClick={() => setEditing(false)}>Cancel</button>
      </form>
    );
  }

  return (
    <div className="charpick">
      {character ? (
        <>
          <span className="charpick-label">Playing as</span>
          <span className="charpick-name">
            {character.name} {character.surname}
          </span>
          <span className="charpick-region">{character.region.toUpperCase()}</span>
          <button type="button" className="link" onClick={startEdit}>Change</button>
          <button type="button" className="link" onClick={() => onChange(null)}>Clear</button>
        </>
      ) : (
        <button type="button" className="link" onClick={startEdit}>
          + Set your character, so you don't have to name it each time
        </button>
      )}
    </div>
  );
}

function usd(n: number): string {
  if (n > 0 && n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function UsagePanel({ usage, chatUsd }: { usage: UsageSummary | null; chatUsd: number }) {
  if (!usage) return null;
  const b = usage.balance;
  const pct = b && b.startingUsd > 0 ? Math.max(0, Math.min(100, (b.remainingUsd / b.startingUsd) * 100)) : 0;
  const level = pct < 10 ? "low" : pct < 25 ? "warn" : "ok";

  return (
    <div className="usage">
      {b ? (
        <div className="usage-balance">
          <div className="usage-balance-row">
            <span className="usage-label">Est. credits left</span>
            <span className={`usage-remaining ${level}`}>
              {usd(b.remainingUsd)} <span className="usage-of">of {usd(b.startingUsd)}</span>
            </span>
          </div>
          <div className="meter" role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`meter-fill ${level}`} style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : (
        <div className="usage-hint">
          Set CREDIT_BALANCE_USD in .env.local to see estimated credits left.
        </div>
      )}
      <div className="usage-stats">
        <span><b>{usd(chatUsd)}</b> this chat</span>
        <span><b>{usd(usage.todayUsd)}</b> today</span>
        <span><b>{usd(usage.monthUsd)}</b> this month</span>
        <span
          className="usage-info"
          title={
            "Estimated from token and web-search usage at Claude API list prices. " +
            "Counts only this app's requests" +
            (b ? ` since ${b.since}` : "") +
            ". Check platform.claude.com for your exact balance."
          }
        >
          estimate ⓘ
        </span>
      </div>
    </div>
  );
}

export default function Home() {
  const [uiMessages, setUiMessages] = useState<UiMessage[]>([
    {
      role: "assistant",
      text: "Ask me about leveling, a quest you're stuck on, dungeons, talent builds, gear, or professions in WoW: Forever. Give me your character's first name and surname and I can look them up. I check live sources instead of trusting old vanilla knowledge.",
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [chatUsd, setChatUsd] = useState(0);
  const [character, setCharacter] = useState<SavedCharacter | null>(null);

  // Read the saved character after mount (localStorage isn't available during
  // server rendering).
  useEffect(() => {
    setCharacter(loadCharacter());
  }, []);

  function changeCharacter(c: SavedCharacter | null) {
    setCharacter(c);
    saveCharacter(c);
  }
  // Opaque conversation history in Anthropic's message format, round-tripped
  // to the server on every request so the API stays stateless.
  const rawMessagesRef = useRef<unknown[]>([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view: scroll to the bottom whenever a message
  // is added (your question, the answer, or an error) or the "checking" line
  // appears.
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [uiMessages, loading]);

  useEffect(() => {
    fetch("/api/usage")
      .then((r) => r.json())
      .then(setUsage)
      .catch(() => {});
  }, []);

  async function sendText(text: string) {
    if (!text || loading) return;

    setUiMessages((prev) => [...prev, { role: "user", text }]);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: rawMessagesRef.current, message: text, character }),
      });
      const data = await res.json();

      if (data.usage) setUsage(data.usage);
      if (data.cost) setChatUsd((prev) => prev + data.cost.usd);

      if (!res.ok || data.error) {
        setUiMessages((prev) => [
          ...prev,
          { role: "error", text: data.error || "Something went wrong.", cost: data.cost },
        ]);
        if (data.messages) rawMessagesRef.current = data.messages;
        return;
      }

      rawMessagesRef.current = data.messages ?? rawMessagesRef.current;
      setUiMessages((prev) => [
        ...prev,
        { role: "assistant", text: data.reply || "(no reply)", cost: data.cost, maps: data.maps },
      ]);
    } catch (err) {
      setUiMessages((prev) => [
        ...prev,
        { role: "error", text: err instanceof Error ? err.message : "Network error" },
      ]);
    } finally {
      setLoading(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    sendText(input.trim());
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendText(input.trim());
    }
  }

  return (
    <div className="app">
      <div className="header">
        <div className="header-top">
          <div>
            <h1>WoW: Forever Assistant</h1>
            <p>Verified against Blizzard's Forever API and live Forever guides, not vanilla-era memory.</p>
          </div>
        </div>
        <CharacterPicker character={character} onChange={changeCharacter} />
        <UsagePanel usage={usage} chatUsd={chatUsd} />
      </div>

      <div className="messages">
        {uiMessages.map((m, i) => (
          <div key={i} className={`bubble ${m.role}`}>
            {m.role === "user" ? (
              <div className="user-text">{m.text}</div>
            ) : (
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {m.text}
              </ReactMarkdown>
            )}
            {m.maps?.map((map, j) => <ZoneMap key={j} map={map} />)}
            {m.cost && m.cost.usd > 0 && (
              <div
                className="bubble-cost"
                title={
                  `${m.cost.inputTokens.toLocaleString()} input · ${m.cost.outputTokens.toLocaleString()} output · ` +
                  `${m.cost.cacheReadTokens.toLocaleString()} cache read · ${m.cost.cacheWriteTokens.toLocaleString()} cache write tokens` +
                  (m.cost.priceKnown ? "" : " · model not in price table, estimated at Sonnet 5 rates")
                }
              >
                ~{usd(m.cost.usd)}
                {m.cost.webSearches > 0 &&
                  ` · ${m.cost.webSearches} search${m.cost.webSearches === 1 ? "" : "es"}`}
              </div>
            )}
          </div>
        ))}
        {loading && <div className="typing">Checking live sources…</div>}
        <div ref={messagesEndRef} />
      </div>

      <form className="composer" onSubmit={onSubmit}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="e.g. Where do I find the next step of this Riverglades quest?"
          disabled={loading}
        />
        <button type="submit" disabled={loading || !input.trim()}>
          Send
        </button>
      </form>
      <div className="footer-credit">
        Quest data from <a href="https://foreverdb.net" target="_blank" rel="noreferrer">ForeverDB.net</a> · Character data from Blizzard
      </div>
    </div>
  );
}
