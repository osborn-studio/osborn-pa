import { NextResponse } from "next/server";
import { REVIEW_ACTIONS } from "@osborn-pa/domain";
import { auth, unauthorized } from "../lib/notion.js";
import { resolveUserIdOrOwner, buildScope } from "../lib/auth/resolve-user.js";
import { getSupabase } from "../lib/knowledge/supabase.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";
import { createKnowledgeActionLinkRepository } from "../lib/repositories/knowledge-action-links-supabase.js";
import { createKnowledgeRepository } from "../lib/repositories/knowledge-supabase.js";
import { createReviewRepository } from "../lib/repositories/review-supabase.js";
import { createGoal } from "../lib/services/canonical-goals.js";
import { createScheduleItem } from "../lib/services/canonical-schedule.js";
import { actionizeKnowledge } from "../lib/services/knowledge-actionize.js";

export async function POST(request) {
  if (!auth(request)) return unauthorized();
  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!body.knowledge_id || !body.review_id || !REVIEW_ACTIONS.includes(body.action)) {
    return NextResponse.json({ error: "invalid_actionization_request" }, { status: 400 });
  }
  if (["snooze", "dismiss"].includes(body.action)) {
    return NextResponse.json({ error: "use_review_queue_for_this_action" }, { status: 400 });
  }
  const { userId } = await resolveUserIdOrOwner(request);
  if (!userId) return NextResponse.json({ error: "user_scope_required" }, { status: 503 });
  const sb = getSupabase();
  const result = await actionizeKnowledge({
    userId,
    knowledgeId: body.knowledge_id,
    reviewId: body.review_id,
    action: body.action,
    input: body.input || {},
  }, {
    linkRepo: createKnowledgeActionLinkRepository(sb),
    knowledgeRepo: createKnowledgeRepository(),
    reviewRepo: createReviewRepository(sb),
    activityRepo: createActivityRepository(sb),
    goalService: { create: (payload) => createGoal(payload, buildScope({ userId })) },
    scheduleService: { create: (payload) => createScheduleItem(payload, buildScope({ userId })) },
  });
  return NextResponse.json(result);
}
