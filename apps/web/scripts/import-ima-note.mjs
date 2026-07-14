#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function buildImaPayload(record) {
  if (record?.id == null || String(record.id).trim() === "") {
    throw new Error("IMA record id is required");
  }
  const hasUrl = typeof record.url === "string" && /^https?:\/\//.test(record.url);
  const markdown = typeof record.markdown === "string" ? record.markdown : "";
  return {
    type: hasUrl ? "url" : "text",
    content: hasUrl ? record.url : markdown,
    channel: "ima",
    extracted: { title: record.title, content: markdown },
    external: {
      id: String(record.id),
      source_path: record.source_path,
      source_name: "IMA",
      imported_at: record.imported_at || new Date().toISOString(),
    },
  };
}

export async function importImaRecord(payload, { endpoint, token, fetchImpl = fetch }) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `IMA import failed: ${response.status}`);
  return body;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const args = process.argv.slice(2);
  const printPayload = args[0] === "--print-payload";
  const file = printPayload ? args[1] : args[0];
  const raw = file ? await readFile(file, "utf8") : await readStdin();
  const payload = buildImaPayload(JSON.parse(raw));

  if (printPayload) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  const baseUrl = process.env.OSBORN_PA_URL;
  const token = process.env.INTEGRATION_TOKEN || process.env.INBOX_TOKEN;
  if (!baseUrl || !token) {
    throw new Error("OSBORN_PA_URL and INTEGRATION_TOKEN (or INBOX_TOKEN) are required");
  }
  const endpoint = `${baseUrl.replace(/\/$/, "")}/api/knowledge-save`;
  const result = await importImaRecord(payload, { endpoint, token });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
