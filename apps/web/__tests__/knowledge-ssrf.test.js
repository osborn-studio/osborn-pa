// __tests__/knowledge-ssrf.test.js — SSRF protection tests (SS-01 to SS-04)
import { isInternalUrl } from "../app/api/lib/knowledge/extract.js";

describe("SSRF protection — isInternalUrl", () => {
  it("SS-01: rejects localhost", () => {
    expect(isInternalUrl("http://localhost/admin")).toBe(true);
    expect(isInternalUrl("http://localhost:3000/api")).toBe(true);
  });

  it("SS-02: rejects 127.0.0.1", () => {
    expect(isInternalUrl("http://127.0.0.1/")).toBe(true);
    expect(isInternalUrl("http://127.0.0.1:8080/secret")).toBe(true);
  });

  it("SS-03: rejects private IPs", () => {
    expect(isInternalUrl("http://192.168.1.1/")).toBe(true);
    expect(isInternalUrl("http://10.0.0.1/")).toBe(true);
    expect(isInternalUrl("http://172.16.0.1/")).toBe(true);
    expect(isInternalUrl("http://169.254.169.254/latest/meta-data")).toBe(true);
  });

  it("SS-04: allows public URLs", () => {
    expect(isInternalUrl("https://example.com")).toBe(false);
    expect(isInternalUrl("https://www.google.com")).toBe(false);
    expect(isInternalUrl("https://mp.weixin.qq.com/s/abc123")).toBe(false);
  });
});
