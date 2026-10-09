// POST /api/knowledge-outcome — before/after reading labels and calibration report (item 9).
import { createOutcomeHandler } from "../lib/knowledge/outcome-api.js";

export const maxDuration = 15;
const handle = createOutcomeHandler();

export async function POST(request) {
  return handle(request);
}
