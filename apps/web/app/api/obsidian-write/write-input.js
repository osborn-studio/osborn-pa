export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_CONTENT_BYTES = 1024 * 1024;
const MODES = new Set(["append", "replace", "section", "append-to-section"]);
function fail(status, code) { throw Object.assign(new Error(code), { status, code }); }
function stringField(value, maxBytes) {
  if (typeof value !== "string" || !value.isWellFormed()) fail(400, "invalid_write_request");
  if (Buffer.byteLength(value, "utf8") > maxBytes) fail(413, "write_request_too_large");
}

export async function readWriteInput(request) {
  const reader = request.body?.getReader();
  if (!reader) fail(400, "invalid_write_request");
  const chunks = [];
  let size = 0;
  let body;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) fail(413, "write_request_too_large");
      chunks.push(value);
    }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch (error) {
    // Do not await cancellation: a remote stream may never acknowledge it.
    void reader.cancel().catch(() => {});
    if (error?.code === "write_request_too_large") throw error;
    fail(400, "invalid_write_request");
  } finally {
    reader.releaseLock();
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "invalid_write_request");
  const { path, content, mode = "append", section } = body;
  stringField(path, 4096);
  stringField(content, MAX_CONTENT_BYTES);
  if (!path.trim() || path === "." || /[\u0000-\u001f\u007f]/u.test(path) || !MODES.has(mode)) {
    fail(400, "invalid_write_request");
  }
  if (section !== undefined) {
    stringField(section, 1024);
    if (!/^#{1,6} [^\s].*$/u.test(section) || /[\u0000-\u001f\u007f\u2028\u2029]/u.test(section)) {
      fail(400, "invalid_write_request");
    }
  }
  if ((mode === "section" || mode === "append-to-section") && section === undefined) {
    fail(400, "invalid_write_request");
  }
  return { path, content, mode, section };
}
