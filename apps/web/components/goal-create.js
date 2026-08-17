import { GOAL_HORIZONS } from "@osborn-pa/domain";

export function buildGoalCreatePayload(text, columnOrOptions) {
  const normalizedText = typeof text === "string" ? text.trim() : "";
  if (!normalizedText) throw new Error("text is required");

  const options = typeof columnOrOptions === "object" && columnOrOptions !== null
    ? columnOrOptions
    : { column: columnOrOptions };
  const { column, source = "manual", ...extra } = options;

  if (!column) throw new Error("column is required");
  if (!GOAL_HORIZONS.includes(column)) throw new Error(`invalid column: ${column}`);

  return { text: normalizedText, column, source, ...extra };
}
