import { REPOSITORY_CONTRACTS, assertRepositoryContract } from "@osborn-pa/domain";

describe("repository contracts", () => {
  it("exports the expected repository names", () => {
    expect(Object.keys(REPOSITORY_CONTRACTS)).toEqual([
      "goal",
      "schedule",
      "knowledge",
      "inbox",
      "agent",
    ]);
  });

  it("accepts a valid goal repository implementation", () => {
    const repo = {
      list: () => [],
      create: () => ({}),
      update: () => ({}),
      archive: () => true,
    };

    expect(assertRepositoryContract("goal", repo)).toBe(repo);
  });

  it("rejects repositories with missing methods", () => {
    expect(() => assertRepositoryContract("knowledge", {
      getByUrl: () => null,
      create: () => ({}),
    })).toThrow(/missing methods/);
  });
});
