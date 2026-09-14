# Native focus synchronization

The full parent gate passed geometry, drag and storage, then a fresh gesture was
cancelled around native focus emulation changes. A focused rerun passed the native
blur test but failed immediately after returning focus from the second tab. The
failure moved across the same boundary; component cancellation remained correct.

The harness now waits for document.hasFocus and two animation frame boundaries
before starting the native blur gesture and after detaching its temporary CDP
session. It still requires a real captured pointer, a trusted native blur, width
restoration and unchanged storage. No synthetic event, headless fallback, skipped
assertion or product code change was introduced. External OS focus theft can still
invalidate a headed run; that must be reported, not accepted as a pass. Linux Xvfb
and final Node22/24 full gates remain required evidence.
