# Legacy vault lexical path boundary

Legacy queue sync used a string prefix to test containment. A sibling such as
`vault-other/file.md` passed when the root was `vault`. The HTTP consumer also
created directories before testing containment. Both paths now resolve and reject
invalid/outside paths before mkdir, reads or writes. The standalone extraction
refresh and shared goal/calendar/knowledge note writer use the same check.

Absolute path parts, backslashes, control characters, empty parts, the vault root
itself and filesystem-root vault configuration are rejected with VAULT_PATH_INVALID.
A relative `.` folder and ordinary nested/CJK note paths remain valid. No folder
is invented by clients; canonical path ownership remains with PA Cloud.

This is a lexical traversal fix for trusted local legacy deployment, not a claim
of protection from symlink swaps, hostile local directory changes or overwrite of
edited legacy notes. Those consumers still require retirement; the canonical
Python materializer separately uses directory descriptors, O_NOFOLLOW and atomic
no-replace writes. The legacy API still has its old queue-state semantics; it does
not gain account fencing, retries or queue reconciliation in this change.

A successful cloud extraction stays labelled extracted if local note validation or
writing fails; a separate bounded warning reports that materialization failed. The
cloud body is not discarded or relabelled as an unextracted bookmark. A retirement
home lookup returning ENOENT is a configuration error, not an absent marker.

The legacy standalone queue marks a rejected path failed; the HTTP API reports it
and leaves its dequeued status unchanged. These pre-existing differences require
explicit queue reconciliation; repeated requests are not a repair mechanism.
