# PA data definitions

## Energy / mood / focus (domain v1, strict validation)

Source: `energy_entries`, owner-scoped daily slot observations. Unit: user
self-rating, integer number 0–10 inclusive. Zero is a valid observation; it
never means missing. Null, boolean, strings (including numeric strings),
fractions, non-finite and out-of-range values are invalid. Ingest rejects them
before database writes. Historical invalid samples remain untouched and are
excluded from both sum and denominator. Review reports their count. No valid
samples means unknown, not zero. Daily charts round the valid-sample mean.

## Source state

- `loading`: no current response yet; show no invented counts.
- `ready`: successfully fetched and validated; an empty array is known empty.
- `partial`: cached observations without a successful current refresh; stale.
- `unavailable`: no usable observation; counts and averages are unknown.

Review scopes source status to the selected week. A failed source cannot become
an empty successful response. It does not allow saving over a weekly review
whose prior state failed to load. Dates use the user's IANA timezone, Monday
week start; this is independent of UTC event elapsed-time windows.

## Health / schedule

Shared Life Horizon v1 remains a compatibility contract. An explicit v2 adapter
must carry validation/unknown states rather than silently changing v1 numeric
field types. Sleep requires a declared observation window and minutes within
that window. HRV requires a declared source domain; without it the signal is
unknown. Rain probability is a number in [0,1]. Readiness alone cannot establish
recovery stability. A schedule block without valid elapsed duration cannot be
converted to an assumed 60 minutes. These are provenance/domain rules, not new
medical thresholds.

## Product metrics v2

Explicit opt-in `metricsVersion=2`. Unit: unique owner-scoped canonical entity,
not capture event count. Seven days is 604800000 elapsed milliseconds, inclusive
of boundaries, relative to a proven first capture. Windowed event rows alone do
not prove a first capture: unproven entities are excluded, coverage is partial.
Zero denominator => null rate. Provide eligible/scored/invalid/excluded counts.
Pagination caps are explicit and imply partial coverage; v1 stays compatible.
