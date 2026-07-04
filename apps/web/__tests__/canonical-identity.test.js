// Canonical identity derivation — the stable ID that survives re-saves,
// overwrites, and note renames. Unlike saved_urls.id (a per-row PK), the
// canonical_id must be a deterministic function of the dedup signals so the
// same source resolves to the same identity every time it enters the system.
//
// Identity model is aligned with dedup.js (title-primary): two saves share a
// canonical_id iff dedup.js would call them the same article.

import { describe, it, expect } from "vitest";
import {
  deriveCanonicalIdentity,
  canonicalIdForKey,
} from "../app/api/lib/knowledge/canonical-identity.js";
import { classifyPair } from "../app/api/lib/knowledge/dedup.js";

describe("deriveCanonicalIdentity — stability", () => {
  it("returns the same canonical_id for the same URL re-saved later", () => {
    const first = deriveCanonicalIdentity({
      title: "GraphRAG explained",
      url: "https://example.com/graphrag",
      content: "First capture of the body.",
    });
    const again = deriveCanonicalIdentity({
      title: "GraphRAG explained",
      url: "https://example.com/graphrag",
      content: "Body text edited slightly on the second save.",
    });
    expect(again.canonicalId).toBe(first.canonicalId);
  });

  it("is stable across tracking-param drift on the URL (reuses dedup normalizeUrl)", () => {
    const clean = deriveCanonicalIdentity({
      title: "A tweet",
      url: "https://x.com/user/status/123",
    });
    const tracked = deriveCanonicalIdentity({
      title: "A tweet",
      url: "https://x.com/user/status/123?s=52&t=abc",
    });
    expect(tracked.canonicalId).toBe(clean.canonicalId);
  });

  it("produces a stable RFC-4122 UUID shape", () => {
    const { canonicalId } = deriveCanonicalIdentity({
      title: "x",
      url: "https://example.com/x",
    });
    expect(canonicalId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe("deriveCanonicalIdentity — title-primary (consistent with dedup)", () => {
  it("gives DIFFERENT ids when the title differs, even if the URL matches", () => {
    const a = deriveCanonicalIdentity({
      title: "Original headline",
      url: "https://example.com/same",
    });
    const b = deriveCanonicalIdentity({
      title: "A totally different headline",
      url: "https://example.com/same",
    });
    expect(b.canonicalId).not.toBe(a.canonicalId);

    // sanity: dedup.js agrees these are distinct
    expect(
      classifyPair(
        { title: "Original headline", url: "https://example.com/same" },
        { title: "A totally different headline", url: "https://example.com/same" },
      ).verdict,
    ).toBe("distinct");
  });

  it("gives the SAME id for same title + same content when URL is absent (note clips)", () => {
    const a = deriveCanonicalIdentity({
      title: "My private note",
      content: "The exact same note body.",
    });
    const b = deriveCanonicalIdentity({
      title: "My private note",
      content: "The exact same note body.",
    });
    expect(b.canonicalId).toBe(a.canonicalId);
  });

  it("gives different ids for same title but genuinely different content and no URL", () => {
    const a = deriveCanonicalIdentity({ title: "Untitled", content: "Body one is here." });
    const b = deriveCanonicalIdentity({ title: "Untitled", content: "Body two is different." });
    expect(b.canonicalId).not.toBe(a.canonicalId);
  });
});

describe("deriveCanonicalIdentity — signal reporting", () => {
  it("reports url as the corroborating signal when a URL is present", () => {
    const { signal } = deriveCanonicalIdentity({ title: "t", url: "https://e.com/a" });
    expect(signal).toBe("url");
  });

  it("reports content when there is no URL but there is a body", () => {
    const { signal } = deriveCanonicalIdentity({ title: "t", content: "some body text here" });
    expect(signal).toBe("content");
  });

  it("falls back to title-only when neither URL nor content is present", () => {
    const { signal } = deriveCanonicalIdentity({ title: "just a title" });
    expect(signal).toBe("title-only");
  });

  it("keys a URL-only bookmark (no title) on the normalized URL", () => {
    const { signal, canonicalId } = deriveCanonicalIdentity({ url: "https://e.com/bookmark" });
    expect(signal).toBe("url-only");
    expect(canonicalId).toBeTruthy();
  });

  it("throws when there is no usable identity signal at all", () => {
    expect(() => deriveCanonicalIdentity({})).toThrow(/identity signal/i);
  });
});

describe("canonicalIdForKey", () => {
  it("is a pure deterministic function of the key string", () => {
    expect(canonicalIdForKey("hello")).toBe(canonicalIdForKey("hello"));
    expect(canonicalIdForKey("hello")).not.toBe(canonicalIdForKey("world"));
  });
});
