import { resolveAuthorizedUser } from "../../lib/auth/resolve-user.js";
import { getServiceSupabase } from "../../lib/knowledge/supabase.js";
import {
  knowledgeReaderEnabled,
  readerError,
  readerResponse,
} from "../../lib/knowledge/reader-api.js";
import { isCalendarDate } from "../../lib/knowledge/calendar-date.js";
export const runtime = "nodejs";
export async function GET(request) {
  if (!(await knowledgeReaderEnabled())) return readerError("NOT_FOUND", 404);
  try {
    const { userId } = await resolveAuthorizedUser(request);
    if (!userId) return readerError("UNAUTHORIZED", 401);
    if (!(await knowledgeReaderEnabled(userId))) return readerError("NOT_FOUND", 404);
    const params = new URL(request.url).searchParams,
      from = params.get("from"),
      to = params.get("to");
    if (
      !isCalendarDate(from) ||
      !isCalendarDate(to) ||
      to < from ||
      (Date.parse(to) - Date.parse(from)) / 86400000 > 365
    )
      return readerError("INVALID_DATE_RANGE", 400);
    const { data, error } = await getServiceSupabase().rpc(
      "knowledge_activity",
      { p_user: userId, p_from: from, p_to: to },
    );
    if (error) return readerError("TEMPORARILY_UNAVAILABLE", 503);
    return readerResponse({
      days: data,
      counting_version: "first-manual-v1",
      from,
      to,
      explanation:
        "仅统计已确认的首次主动收藏；导入、重复收藏和未采用的发现不计数。",
    });
  } catch {
    return readerError("TEMPORARILY_UNAVAILABLE", 503);
  }
}
