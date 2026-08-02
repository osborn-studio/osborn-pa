import { NextResponse } from "next/server";
import { privilegedAuth } from "../../lib/auth/integration-auth.js";
import { resolveAuthorizedUser } from "../../lib/auth/resolve-user.js";
import { createTask, listTasks, updateTask } from "../../lib/services/canonical-tasks.js";
import { isCanonicalEnabled, canonicalDisabledResponse } from "../_canonical-flag.js";

async function ownerScope(request) {
  if (!(await privilegedAuth(request))) return null;
  const { userId } = await resolveAuthorizedUser(request);
  return userId ? { userId, scopeReads: true } : null;
}

function failure(err) {
  const status = err.statusCode || 500;
  return NextResponse.json(
    { error: status >= 500 ? "internal_error" : "validation_error", ...(status < 500 ? { message: err.message } : {}) },
    { status },
  );
}

export async function GET(request) {
  const scope = await ownerScope(request);
  if (!scope) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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
  const scope = await ownerScope(request);
  if (!scope) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  try { return NextResponse.json(await createTask(body, scope), { status: 201 }); } catch (err) { return failure(err); }
}

export async function PATCH(request) {
  const scope = await ownerScope(request);
  if (!scope) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isCanonicalEnabled()) return canonicalDisabledResponse();
  const id = new URL(request.url).searchParams.get("id");
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }
  try { return NextResponse.json(await updateTask(id, body, scope)); } catch (err) { return failure(err); }
}

export const dynamic = "force-dynamic";
