# Brain model switching: PA side (knowledge loop item 10, phase 2 of LLM settings)

Owner decision (2026-10-08): option "allow-list + report".

## Brain repo
- The analysis model is a reviewed allow-list: `deepseek-flash` and `deepseek-v4-pro`.
- Switching is an operator step on the Brain host: a budget migration to a budget for the new model. That move also changes the configured provider model.
- Brain reports its configured model on every `claim`.

## PA repo (this change)
- **Migration `20261008150000_brain_machine_model`:** the table `brain_machine_private.runtime_model`, one row per owner, and a service-only RPC `brain_machine_model(get|report)`.
  - `get` returns the latest report. With none it returns `deepseek-flash` with `reported:false`.
- **Worker `claim`:** accepts an optional `model` from the allow-list.
  - A valid model is recorded best effort; a failed report never blocks the claim.
  - Older workers send no model and keep working.
- **Reader enqueue:** sends `model:"auto"`, which PA resolves to the reported model. IMA auto-analysis uses the reported model too.
  - A retried authorization reuses the model stored with it, so a lost-response retry replays identically even across a switch.
  - Explicit allow-listed models still pass through unchanged.
  - Any other model is rejected.
- **LLM settings page:** shows the Brain model read-only, with the time it was reported. PA never selects or switches the Brain model.

## Rollout order
1. Apply this migration and deploy PA. Until Brain reports, behaviour is unchanged (`deepseek-flash`).
2. Install the Brain release whose worker and relay send `model` on `claim`.
3. To switch models: drain the queue, run the Brain host budget migration, and resume. PA's new jobs follow automatically. Jobs queued before the switch keep their model; Brain holds them as `model_not_configured`, as it does today.
