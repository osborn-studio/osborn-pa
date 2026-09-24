import { NextResponse } from "next/server";
import { configuredWriterRoot } from "../writer-config.js";

export const dynamic = "force-dynamic";
export async function GET() {
  const available = Boolean(await configuredWriterRoot());
  return NextResponse.json(available ? { ok: true } : { error: "vault_writer_unavailable" }, {
    status: available ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
