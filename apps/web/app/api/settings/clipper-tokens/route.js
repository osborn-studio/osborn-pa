// app/api/settings/clipper-tokens/route.js — personal clipper credentials (P0-c).
// GET lists the signed-in user's active clipper tokens (metadata only); POST issues one and returns
// the plaintext once; DELETE revokes one. See lib/settings/clipper-tokens.js.
import { createClipperTokensHandler } from "../../lib/settings/clipper-tokens.js";

export const dynamic = "force-dynamic";

const handler = createClipperTokensHandler();
export const GET = handler.GET;
export const POST = handler.POST;
export const DELETE = handler.DELETE;
