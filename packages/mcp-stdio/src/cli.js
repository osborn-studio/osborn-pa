#!/usr/bin/env node
// stdio entrypoint: newline-delimited JSON-RPC on stdin/stdout (the MCP stdio framing:
// one message per line, no Content-Length headers). All diagnostics go to stderr.

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { BIN_NAME, PRODUCT_NAME } from "./product.js";
import { ConfigError, createForwarder } from "./forwarder.js";

const EXIT_CONFIG = 2;

function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  } catch {
    return "0.0.0";
  }
}

const banner = () => `${PRODUCT_NAME} ${packageVersion()}`;

function usage() {
  return `${banner()}

Thin stdio forwarder to the OSBORN PA Agent Gateway (remote MCP endpoint).

Usage: ${BIN_NAME} [--verbose] [--help] [--version]

Environment:
  PA_AGENT_TOKEN   required; agent token created at /settings/agents (43 base64url characters)
  PA_BASE_URL      optional; default https://osbornpa.com (https only, http allowed for localhost)

Options:
  --verbose, -v    log method names and HTTP statuses to stderr (never the token or message bodies)
  --help, -h       show this help
  --version, -V    show the version
`;
}

function main(argv, env) {
  let verbose = false;
  for (const arg of argv) {
    if (arg === "--verbose" || arg === "-v") verbose = true;
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(usage());
      return 0;
    } else if (arg === "--version" || arg === "-V") {
      process.stdout.write(`${banner()}\n`);
      return 0;
    } else {
      process.stderr.write(`${BIN_NAME}: unknown argument ${JSON.stringify(arg)}\n`);
      return EXIT_CONFIG;
    }
  }

  let forwarder;
  try {
    forwarder = createForwarder({
      token: env.PA_AGENT_TOKEN,
      baseUrl: env.PA_BASE_URL,
      verbose,
      log: (line) => process.stderr.write(`[${BIN_NAME}] ${line}\n`),
      userAgent: `${BIN_NAME}/${packageVersion()}`,
      timeoutMs: Number(env.PA_REQUEST_TIMEOUT_MS) > 0 ? Number(env.PA_REQUEST_TIMEOUT_MS) : undefined,
    });
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${BIN_NAME}: ${error.message}\n`);
      return EXIT_CONFIG;
    }
    throw error;
  }

  if (verbose) process.stderr.write(`[${BIN_NAME}] ${banner()} -> ${forwarder.endpoint}\n`);

  const inflight = new Set();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on("line", (line) => {
    const task = forwarder
      .handleLine(line)
      .then((out) => {
        if (out !== null) process.stdout.write(`${JSON.stringify(out)}\n`);
      })
      .catch((error) => {
        // Unexpected internal failure: stderr only, never the token (it is not in error messages).
        process.stderr.write(`[${BIN_NAME}] internal error: ${error?.name || "Error"}\n`);
      })
      .finally(() => inflight.delete(task));
    inflight.add(task);
  });

  // Host closed stdin: finish outstanding requests, then let the event loop drain and exit 0.
  rl.on("close", () => {
    Promise.allSettled([...inflight]).then(() => {
      process.exitCode = 0;
    });
  });

  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));
  return null;
}

const code = main(process.argv.slice(2), process.env);
if (code !== null) process.exitCode = code;
