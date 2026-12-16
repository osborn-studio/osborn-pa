import { afterEach, describe, expect, it, vi } from "vitest";

// Mock the Supabase SDK so the client is never really constructed — on the
// CI Node runtime `@supabase/supabase-js` eagerly resolves a WebSocket
// constructor that isn't present, and these tests only care about the
// key-requirement + memoization logic, not a live client.
const { createClient } = vi.hoisted(() => ({ createClient: vi.fn(() => ({ __client: true })) }));
vi.mock("@supabase/supabase-js", () => ({ createClient }));

import { _resetClient, getMcpSupabase, getServiceSupabase } from "../app/api/lib/knowledge/supabase.js";

afterEach(() => {
  vi.unstubAllEnvs();
  _resetClient();
  createClient.mockClear();
});

describe("PA Cloud service Supabase client", () => {
  it("bounds only the dedicated MCP client and leaves other callers unchanged", () => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
    expect(getMcpSupabase()).toBe(getMcpSupabase());
    expect(getServiceSupabase()).not.toBe(getMcpSupabase());
    expect(createClient.mock.calls[0][2].db).toEqual({ timeout: 3500 });
    expect(createClient.mock.calls[1][2].db).toBeUndefined();
  });

  it("refuses to fall back to the anonymous key for RLS-protected writes", () => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("SUPABASE_ANON_KEY", "anon-key");
    expect(() => getServiceSupabase()).toThrow("SUPABASE_SERVICE_ROLE_KEY");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("creates a server-only client when the service role is configured", () => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
    const client = getServiceSupabase();
    expect(client).toBe(getServiceSupabase()); // memoized (createClient once)
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient.mock.calls[0][1]).toBe("service-role-key");
  });
});
