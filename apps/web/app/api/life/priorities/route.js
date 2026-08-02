import { NextResponse } from "next/server";
import { resolveMorningPriorities } from "@osborn-pa/domain";
import { privilegedAuth } from "../../lib/auth/integration-auth.js";
import { resolveAuthorizedUser } from "../../lib/auth/resolve-user.js";
import { listGoals } from "../../lib/services/canonical-goals.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";
import { DEFAULT_TIMEZONE } from "../../../../lib/i18n/timezone.js";

export async function GET(request) {
  if (!(await privilegedAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  try {
    const { userId } = await resolveAuthorizedUser(request);
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const goals = await listGoals({ userId, scopeReads: true });
    return NextResponse.json({
      timezone: DEFAULT_TIMEZONE,
      generatedAt: new Date().toISOString(),
      priorities: resolveMorningPriorities(goals),
    });
  } catch (err) {
    console.error("[life-priorities] GET failed:", err.message);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
