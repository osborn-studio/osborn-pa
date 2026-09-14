import { describe, expect, it } from "vitest";
import { syncLinkedCompletion } from "../app/api/lib/services/completion-sync.js";

// Complements, rather than copies, completion-sync.test.js's explicit-true
// goal completion and event reopening tests. Repositories are in-memory fakes.
describe("R43.01 legacy completion-link opt-out contract", () => {
  for (const source of ["goal", "event"]) {
    const target = source === "goal" ? "event" : "goal";
    const listMethod = source === "goal" ? "listByGoal" : "listByEvent";

    it.each([true, false])(`${source}: explicit false prevents all target writes when done=%s`, async done => {
      const result = await syncLinkedCompletion({ source, sourceId: "synthetic-source", done }, {
        linkRepo: { [listMethod]: async () => [{ [`${target}_id`]: "synthetic-target", sync_completion: false }] },
        [`${target}Repo`]: {
          updateCompletion() { throw new Error("An opted-out target must not be written"); },
        },
      });
      expect(result).toEqual({ synced: 0, target });
    });

    it.each([true, false])(`${source}: missing/null legacy flags remain enabled when done=%s`, async done => {
      const records = new Map(["omitted", "null", "disabled"].map(id => [id, { done: !done }]));
      const result = await syncLinkedCompletion({ source, sourceId: "synthetic-source", done }, {
        linkRepo: { [listMethod]: async () => [
          { [`${target}_id`]: "omitted" },
          { [`${target}_id`]: "null", sync_completion: null },
          { [`${target}_id`]: "disabled", sync_completion: false },
        ] },
        [`${target}Repo`]: {
          async updateCompletion(ids, nextDone) {
            for (const id of ids) records.set(id, { done: nextDone });
          },
        },
      });
      expect(result).toEqual({ synced: 2, target });
      expect(Object.fromEntries(records)).toEqual({
        omitted: { done }, null: { done }, disabled: { done: !done },
      });
    });
  }
});
