import { NextResponse } from "next/server";
import { REVIEW_ACTIONS } from "@osborn-pa/domain";
import { unauthorized } from "../lib/notion.js";
import { resolveAuthorizedUser, buildScope } from "../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../lib/knowledge/supabase.js";
import { createActivityRepository } from "../lib/repositories/activity-supabase.js";
import { createKnowledgeActionLinkRepository } from "../lib/repositories/knowledge-action-links-supabase.js";
import { createKnowledgeRepository } from "../lib/repositories/knowledge-supabase.js";
import { createReviewRepository } from "../lib/repositories/review-supabase.js";
import { createScheduleItem } from "../lib/services/canonical-schedule.js";
import { actionizeKnowledge } from "../lib/services/knowledge-actionize.js";

export async function POST(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) return unauthorized();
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
  if (body.action === "create_goal") {
    return NextResponse.json({ error: "GOAL_CONFIRMATION_REQUIRED", endpoint: "/api/knowledge-goal" }, { status: 409 });
  }
  const sb = getServiceSupabase();
  let result;
  try {
    result = await actionizeKnowledge({
      userId,
      knowledgeId: body.knowledge_id,
      reviewId: body.review_id,
      action: body.action,
      input: body.input || {},
    }, {
      linkRepo: createKnowledgeActionLinkRepository(sb),
      knowledgeRepo: createKnowledgeRepository({}, { supabase: sb }),
      reviewRepo: createReviewRepository(sb),
      activityRepo: createActivityRepository(sb),
      scheduleService: { create: (payload) => createScheduleItem(payload, buildScope({ userId })) },
    });
  } catch (error) {
    if (error?.statusCode === 404) return NextResponse.json({ error: "knowledge_not_found" }, { status: 404 });
    throw error;
  }
  return NextResponse.json(result);
}
