import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "..");
const repoRoot = resolve(webRoot, "../..");
const read = (path) => readFileSync(resolve(webRoot, path), "utf8");

describe("PA framework security migration", () => {
  const rootPackage = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
  const webPackage = JSON.parse(read("package.json"));

  it("pins the supported framework and security releases", () => {
    expect(rootPackage.engines?.node).toBe(">=22.0.0");
    expect(webPackage.dependencies.next).toBe("16.2.11");
    expect(webPackage.dependencies.react).toBe("19.2.7");
    expect(webPackage.dependencies["react-dom"]).toBe("19.2.7");
    expect(webPackage.dependencies["next-intl"]).toBe("4.13.2");
    expect(webPackage.dependencies["@chenglou/pretext"]).toBe("0.0.8");
    expect(webPackage.dependencies.xlsx).toContain("xlsx-0.20.3.tgz");
  });

  it("uses the Next 16 proxy convention for the Supabase auth gate", () => {
    expect(existsSync(resolve(webRoot, "middleware.js"))).toBe(false);
    expect(existsSync(resolve(webRoot, "proxy.js"))).toBe(true);
    expect(read("proxy.js")).toMatch(/export async function proxy\(request\)/);
  });

  it("awaits the Next 16 searchParams promise", () => {
    const home = read("app/page.js");
    expect(home).toMatch(/export default async function Home/);
    expect(home).toMatch(/await searchParams/);
  });
});
