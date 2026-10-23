import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRODUCT_NAME } from "../src/product.js";

describe("product name", () => {
  it("is defined in exactly two places that agree: package.json name and PRODUCT_NAME", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(PRODUCT_NAME).toBe(pkg.name);
  });

  it("the banner prints the product name", async () => {
    const { runSession } = await import("./helpers.js");
    const out = await runSession({ args: ["--version"], inheritToken: false }, []);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain(PRODUCT_NAME);
  });
});
