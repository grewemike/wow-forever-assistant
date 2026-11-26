import { promises as fs } from "fs";
import path from "path";
import type { RequestCost } from "./pricing";

/**
 * Running spend totals for this app, kept in data/usage.json so they survive
 * server restarts. Only requests made by THIS app are counted — anything else
 * billed to the same Anthropic account (other apps, the Console workbench,
 * a friend using your key) is invisible here.
 */

type Store = {
  /** Estimated USD spent per local calendar day, "YYYY-MM-DD" -> usd */
  days: Record<string, number>;
  requests: number;
};

const FILE = path.join(process.cwd(), "data", "usage.json");

function today(): string {
  // en-CA formats as YYYY-MM-DD, in the server machine's local time zone.
  return new Date().toLocaleDateString("en-CA");
}

async function read(): Promise<Store> {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE, "utf8"));
    return { days: parsed.days ?? {}, requests: parsed.requests ?? 0 };
  } catch {
    return { days: {}, requests: 0 };
  }
}

// Serialize writes so two overlapping requests can't clobber each other.
let queue: Promise<unknown> = Promise.resolve();

export function recordSpend(cost: RequestCost): Promise<void> {
  const job = queue.then(async () => {
    const store = await read();
    const d = today();
    store.days[d] = (store.days[d] ?? 0) + cost.usd;
    store.requests += 1;
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE, JSON.stringify(store, null, 2));
  });
  queue = job.catch(() => {});
  return job;
}

export type UsageSummary = {
  todayUsd: number;
  monthUsd: number;
  allTimeUsd: number;
  requests: number;
  /** null when CREDIT_BALANCE_USD isn't configured */
  balance: null | {
    startingUsd: number;
    since: string;
    spentSinceUsd: number;
    remainingUsd: number;
  };
};

export async function getUsageSummary(): Promise<UsageSummary> {
  await queue; // include any write still in flight
  const store = await read();
  const d = today();
  const month = d.slice(0, 7);

  let allTime = 0;
  let monthTotal = 0;
  for (const [day, usd] of Object.entries(store.days)) {
    allTime += usd;
    if (day.startsWith(month)) monthTotal += usd;
  }

  let balance: UsageSummary["balance"] = null;
  const starting = parseFloat(process.env.CREDIT_BALANCE_USD ?? "");
  if (Number.isFinite(starting)) {
    // Count spend from the day the balance was read off the Console onward.
    const since = /^\d{4}-\d{2}-\d{2}$/.test(process.env.CREDIT_BALANCE_DATE ?? "")
      ? (process.env.CREDIT_BALANCE_DATE as string)
      : "0000-00-00";
    const spentSince = Object.entries(store.days)
      .filter(([day]) => day >= since)
      .reduce((sum, [, usd]) => sum + usd, 0);
    balance = {
      startingUsd: starting,
      since,
      spentSinceUsd: spentSince,
      remainingUsd: starting - spentSince,
    };
  }

  return {
    todayUsd: store.days[d] ?? 0,
    monthUsd: monthTotal,
    allTimeUsd: allTime,
    requests: store.requests,
    balance,
  };
}
