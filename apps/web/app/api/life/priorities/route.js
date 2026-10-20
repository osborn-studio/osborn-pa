// app/api/life/priorities/route.js — morning priorities from the user's canonical goals.
// Auth: authenticatedUser + the life_completion grant (second-user design §3.2); scoped to the user.
import { NextResponse } from "next/server";
import { resolveMorningPriorities } from "@osborn-pa/domain";
import { authenticatedUser, authFailure } from "../../lib/auth/route-auth.js";
import { listGoals } from "../../lib/services/canonical-goals.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";
import { DEFAULT_TIMEZONE } from "../../../../lib/i18n/timezone.js";

export async function GET(request) {
  const auth = await authenticatedUser(request, { feature: "life_completion" });
  if (!auth.ok) return authFailure(auth);
  const { userId } = auth;
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();

  try {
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
