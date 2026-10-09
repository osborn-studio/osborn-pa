// Legacy direct writer only. Queue consumers have their own authorization and
// retirement policy; this client does not fence them or certify a safe Vault.
// The writer call acts as the owner: it carries OWNER_INTEGRATION_TOKEN when set (the registered
// `service_principal:owner_integration`), else INTEGRATION_TOKEN (P0-c, design §3.2).
function privateWriterToken() {
  const token = process.env.OWNER_INTEGRATION_TOKEN?.trim() ? process.env.OWNER_INTEGRATION_TOKEN : process.env.INTEGRATION_TOKEN;
  if (!token?.trim()) return { blockedReason: "private_writer_not_configured" };
  if (token !== token.trim()) return { blockedReason: "private_writer_invalid_config" };
  if ([process.env.INBOX_TOKEN, process.env.NEXT_PUBLIC_INBOX_TOKEN].some((value) => value?.trim() === token)) {
    return { blockedReason: "private_writer_token_conflict" };
  }
  return { token };
}

async function requestWriter(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Never forward private credentials or note bodies through a redirect.
    const response = await fetch(url, { ...options, signal: controller.signal, redirect: "error" });
    if (response.body) void response.body.cancel().catch(() => {});
    return response.ok ? { ok: true } : { ok: false, failure: "http_rejected" };
  } catch {
    // The canonical record already exists. Preserve the queue fallback on
    // transport errors/timeouts without logging URLs, credentials or content.
    return { ok: false, failure: controller.signal.aborted ? "timeout" : "network_or_redirect" };
  } finally {
    clearTimeout(timer);
  }
}

export async function tryDirectVaultWrite(path, content) {
  const { token, blockedReason } = privateWriterToken();
  if (blockedReason) return { written: false, blockedReason: "private_writer_unavailable", outcome: "not_attempted" };
  const baseUrl = process.env.OBSIDIAN_WRITE_URL || "http://localhost:3000";
  const healthy = await requestWriter(`${baseUrl}/api/obsidian-write/health`, {}, 3000);
  if (!healthy.ok) return { written: false, outcome: "not_attempted", failure: healthy.failure };
  const result = await requestWriter(`${baseUrl}/api/obsidian-write`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ path, content, mode: "replace" }),
  }, 10000);
  return result.ok ? { written: true } : {
    written: false,
    outcome: result.failure === "http_rejected" ? "rejected" : "uncertain",
    failure: result.failure,
  };
}
