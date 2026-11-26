import { NextResponse } from "next/server";
import { getUsageSummary } from "@/lib/usageStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getUsageSummary());
}
