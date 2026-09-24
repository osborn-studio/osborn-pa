# CP2a Claude audit and disposition

Claude CLI actual model `claude-opus-5-5`, tools disabled and strict empty MCP config. Only repository code and synthetic tests provided. Claude performed static review; Codex executed tests. [Round1](CP2A-OPUS-ROUND1.md) contains hypotheses, not automatically accepted findings.

| Finding | Disposition |
|---|---|
| Unknown server public-token behavior | Verified existing obsidian-write calls privilegedAuth; helper accepts only private bearer or owner session. Existing integration-auth suite included in final65 focused checks. CP1b host gating is separate PR55, not claimed delivered here. |
| Silent fallback and uncertain write ACK | Added response-only coarse direct_write_outcome/direct_write_failure. No raw URLs, tokens, content or exceptions disclosed. Unknown POST delivery is uncertain; HTTP rejected means negative ACK, not proof of no server-side mutation. Queue replay remains an explicit rollout gate. |
| Route deadline versus13 seconds HTTP work | No maxDuration found in checked route/Vercel source. Actual deployment limit unknown, added gate to verify extraction/classification/DB/HTTP budget and recovery. No platform-wide deadline or exactly-once claim. |
| Plain HTTP / implicit localhost | Existing endpoint semantics retained in this small slice. Production checklist requires final explicit endpoint and HTTPS for non-loopback; no automatic endpoint change or new URL policy asserted. |
| Conflict-specific response hints at secret equality | Public-facing configuration reason now generic private_writer_unavailable for all rejected configurations. |
| Timeout test lower bounds; missing health/URL/route tests | Added 9999ms/2999ms pending assertions, health rejection without POST, URL metadata, route-level public capture with no private writer, and absence of configuration reason on transport failure. New route fixture initially used unsupported channel web; corrected to valid telegram, with no production validation change. |
| Body cancellation only indirectly covered | Real loopback HTTP exercises actual Response bodies; fake transport tests exercise deadline failures. No body durability claim made. |
| URL response indentation | Corrected. |

Remaining pre-production work is in CP2A-PRIVATE-WRITER.md. This patch does not stop legacy workers, coordinate writes with editors, or make database-save and queue insertion atomic.

## Final review attempt — blocked by authentication

The second Claude CLI invocation returned is_error=true: OAuth session expired and could not be refreshed. It reported no model usage and produced no code-review verdict. Do not count this as a completed second audit or approval. The first review is complete; its changes were locally verified (65 focused tests,5029 full tests, build and governance). Reauthenticate Claude CLI interactively, then review the current diff and this disposition before marking the draft ready. No credentials were inspected, replaced or committed to work around the failure.
