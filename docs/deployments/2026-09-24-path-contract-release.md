# Path contract release and Sidebar investigation — 2026-09-24

## Scope and candidate

PR63 is merged at `5912180c7a03adc072dfd97fa439eebe9785af54`.
The pinned candidate uses that merge commit, without the later independently
merged PR64 Jev grant changes. No database migration is required for PR63.

- Candidate: `dpl_63WeHQyUdT13kH8eHXdP18jEAtmp`.
- URL: https://tidecalendar-h6c840omh-gilosbornhellos-projects.vercel.app
- Build: READY, production settings, initially `--skip-domain`, then promoted
  after both Node22/24 and workspace CI jobs completed successfully. The Vercel
  alias API confirms `osbornpa.com` points to this candidate.
- Eight candidate probes passed: login and valid Safari manifest 200; writer
  health 503; unauthenticated LH/capture/retention/learning 401; Reader 403 with
  SESSION_REQUIRED. Requests contain no private notes.
- Claude Opus5.5 source review and findings/dispositions:
  [path contract review](../handoffs/compass-pa/CP2-PATH-CONTRACT-2026-09-24.md).

## Sidebar finding and explicit user preference

User explicitly requested keeping the Sidebar switch off. No PA_SHELL_V3
configuration was added and the currently visible layout is intentionally retained.
The code remains in AppShell/ResizableShell. The project environment inventory,
current deployment and previous September23 deployment lack PA_SHELL_V3.
This establishes no evidence that the latest release removed a previously set
flag. Earlier deployment history and the user's previous sidebar entrypoint
are not established; no claim of deliberate product retirement is warranted.

Validation: 215 shell/route/layout/header unit tests passed. Local headless
Chromium timed out at trusted native blur, which requires headed mode. The headed
run passed native blur but timed out at a subsequent drag-width assertion. A
headed diagnostic rerun using the same component plus event logging passed all
nine groups, including breakpoint cancellation and storage faults. This is
intermittent local test behavior, not an unconditional clean local GUI run or
proof of a fixed root cause. The original test/component was not modified;
the temporary diagnostic copy was removed. Both Node22/24 CI sidebar steps passed.

## Activation boundary

CP2 OS isolation/root/credential and restore gates remain open. Brain's current
ledger rollout document still reports no production HTTPS service/personal
namespace. Reader/feedback learning and local personal materialization remain
disabled. This release does not close those gates or alter existing notes.

Production environment name inventory confirms PA_SHELL_V3, LH_V2_ENABLED,
BRAIN_READING_ENABLED, BRAIN_LEARNING_AUTOMATION, KNOWLEDGE_MATERIALIZER_V2 and
NOTIFY_CRON_ENABLED remain unset/default-off after promotion.

All eight probes also passed against the formal domain after promotion. An
empty-body request with the existing GCP reminder writer credential returned
401; no note path/body was sent. The writer fence remains effective.
