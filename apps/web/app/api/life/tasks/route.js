// app/api/life/tasks/route.js — canonical tasks.
// Auth: authenticatedUser + the life_completion grant (second-user design §3.2; session, private
// integration bearer or service_principal:owner_integration); every read and write is scoped to the
// resolved user. 401 anonymous, 403 without the grant, 409 on a session/credential conflict.
import { NextResponse } from "next/server";
import { authenticatedUser, authFailure } from "../../lib/auth/route-auth.js";
import { createTask, listTasks, updateTask } from "../../lib/services/canonical-tasks.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";

async function userScope(request) {
  const auth = await authenticatedUser(request, { feature: "life_completion" });
  return auth.ok ? { scope: { userId: auth.userId, scopeReads: true } } : { refused: authFailure(auth) };
}

function failure(err) {
  const status = err.statusCode || 500;
  return NextResponse.json(
    { error: status >= 500 ? "internal_error" : "validation_error", ...(status < 500 ? { message: err.message } : {}) },
    { status },
  );
}

export async function GET(request) {
  const { scope, refused } = await userScope(request);
  if (refused) return refused;
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const url = new URL(request.url);
  try {
    return NextResponse.json(await listTasks({
      status: url.searchParams.get("status") || undefined,
      from: url.searchParams.get("from") || undefined,
      to: url.searchParams.get("to") || undefined,
    }, scope));
  } catch (err) { return failure(err); }
}

export async function POST(request) {
  const { scope, refused } = await userScope(request);
  if (refused) return refused;
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  try { return NextResponse.json(await createTask(body, scope), { status: 201 }); } catch (err) { return failure(err); }
}

export async function PATCH(request) {
  const { scope, refused } = await userScope(request);
  if (refused) return refused;
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const id = new URL(request.url).searchParams.get("id");
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  try { return NextResponse.json(await updateTask(id, body, scope)); } catch (err) { return failure(err); }
}

export const dynamic = "force-dynamic";
