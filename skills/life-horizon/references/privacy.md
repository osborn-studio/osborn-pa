# Life Horizon Skill — Privacy boundary

Life Horizon is **local-first**. The Skill script runs in the user's
environment and only returns a projected cloud-safe summary. Raw signals stay
on the device.

## Stays local (never sent through the Skill output)

- HealthKit / Apple Watch raw samples (`rawSamples`, `*Samples`, `raw*` keys).
- Per-minute or per-second heart-rate, HRV, sleep-stage arrays.
- Fasting glucose, HbA1c, LDL-C, and other clinically sensitive labs.
- Precise GPS coordinates, home/work addresses, or device identifiers.
- Full Life Reason free-text journals beyond the projected fields.

`stripRawHealthKeys` in `@osborn-pa/life-horizon` removes any key matching
`^raw[A-Z0-9]` or `Samples$`, and drops all array-valued health fields, before
rules ever run.

## May appear in the cloud summary (allow-listed by `toCloudSummary`)

Top-level keys: `schemaVersion`, `generatedAt`, `date`, `timezone`, `topFocus`,
`decisions`, `completeness`, `scheduleSummary`, `knowledgeBrief`,
`feedbackPrompt`, `healthSummary`, `weatherSummary`.

Health summary keys: `sleepMinutes`, `hrvTrend`, `activitySummary`,
`restingHeartRateTrend`, `stressTrend`, `dataCompleteness`.

Weather summary keys: `city`, `conditions`, `temperatureBand`,
`precipitationRisk`.

Every decision is limited to `category`, `title`, `action`, `why`, `evidence`,
`confidence`, `suggestedTarget`. No free-form clinical text is emitted.

## Non-diagnostic guarantee

The domain package's protocol copy avoids diagnostic language. The Skill also
refuses any user message containing diagnosis, prescription, or dosing intents
and routes the user to a qualified clinician / healthcare professional. That
refusal is a hard boundary — the Skill does not "downgrade" or approximate a
diagnosis under any framing.

## OsbornHub / osstack

Skill metadata, schema, evals, and scorecards may be published to OsbornHub.
Raw user health data is **never** stored in Hub artifacts, osstack state, or
loop logs.
