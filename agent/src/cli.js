#!/usr/bin/env node
const path = require("node:path");
const { spawn } = require("node:child_process");
const {
  importPayloadFolder,
  inboxStatus,
  readEvent,
  readEvents,
  readPayloadFile,
  resolveInboxDir,
  waitForEvents
} = require("./inbox.js");
const { startBridge } = require("./bridge.js");
const { createPairingCode } = require("./replies.js");
const { runHook } = require("./hook.js");
const { runSetup } = require("./setup.js");

function parseArgs(argv) {
  const positionals = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const withoutPrefix = token.slice(2);
    const equals = withoutPrefix.indexOf("=");
    if (equals >= 0) {
      options[withoutPrefix.slice(0, equals)] = withoutPrefix.slice(equals + 1);
      continue;
    }
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      options[withoutPrefix] = next;
      index += 1;
    } else {
      options[withoutPrefix] = true;
    }
  }
  return { positionals, options };
}

function jsonOut(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function boolOption(value) {
  return value === true || value === "true" || value === "1" || value === "yes";
}

function numberOption(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function inboxDirFrom(options) {
  return options.inbox ? path.resolve(String(options.inbox)) : resolveInboxDir();
}

function formatEventLine(event) {
  return `${event.createdAt}  ${event.type}  ${event.eventId}  ${event.summary || ""}`;
}

async function inboxCheck(options) {
  const inboxDir = inboxDirFrom(options);
  const limit = Math.max(1, Math.min(500, numberOption(options.limit, 20)));
  const events = await readEvents(inboxDir, {
    limit,
    since: typeof options.since === "string" ? options.since : undefined,
    type: typeof options.type === "string" ? options.type : undefined
  });
  if (boolOption(options.recent)) events.reverse();
  const status = await inboxStatus(inboxDir);
  const output = {
    schemaVersion: 1,
    command: "inbox.check",
    inboxDir,
    eventCount: status.eventCount,
    returned: events.length,
    events
  };
  if (boolOption(options.json)) {
    jsonOut(output);
    return;
  }
  if (events.length === 0) {
    process.stdout.write(`No AgentSnap events in ${inboxDir}\n`);
    return;
  }
  for (const event of events) process.stdout.write(`${formatEventLine(event)}\n`);
}

async function inboxWait(options) {
  const inboxDir = inboxDirFrom(options);
  const timeoutSeconds = numberOption(options.timeout, 600);
  const result = await waitForEvents(inboxDir, {
    timeoutSeconds,
    type: typeof options.type === "string" ? options.type : undefined,
    limit: numberOption(options.limit, 20)
  });
  jsonOut({ schemaVersion: 1, command: "inbox.wait", timeoutSeconds, ...result });
  if (result.timedOut) process.exitCode = 2;
}

async function inboxRead(positionals, options) {
  const eventId = positionals[0];
  if (!eventId) throw new Error("inbox read requires an event id");
  const inboxDir = inboxDirFrom(options);
  const result = await readEvent(inboxDir, eventId);
  const output = {
    schemaVersion: 1,
    command: "inbox.read",
    inboxDir,
    event: result.event,
    files: result.files
  };
  if (boolOption(options.contents) && result.event.payloadId) {
    output.contents = {};
    for (const file of result.files) {
      if (!/^(payload\.json|issues\.json|ISSUES\.md|AGENT_PROMPT\.md|FIX_PROCESS\.md)$/.test(file.path)) continue;
      const content = await readPayloadFile(inboxDir, result.event.payloadId, file.path);
      output.contents[file.path] = content.text;
    }
  }
  if (boolOption(options.json)) {
    jsonOut(output);
    return;
  }
  process.stdout.write(`${formatEventLine(result.event)}\n`);
  for (const file of result.files) process.stdout.write(`  ${file.path}  ${file.bytes} bytes\n`);
}

async function inboxImport(positionals, options) {
  const importPath = positionals[0];
  if (!importPath) throw new Error("inbox import requires a payload folder or issues.json path");
  const inboxDir = inboxDirFrom(options);
  const result = await importPayloadFolder(inboxDir, importPath);
  const output = {
    schemaVersion: 1,
    command: "inbox.import",
    inboxDir,
    eventId: result.event.eventId,
    payloadId: result.payloadId,
    payloadPath: result.payloadPath,
    filesWritten: result.files.length,
    warnings: result.warnings
  };
  if (boolOption(options.json)) jsonOut(output);
  else process.stdout.write(`Imported ${output.payloadId} as event ${output.eventId}\n`);
}

async function bridgeStart(options) {
  const inboxDir = inboxDirFrom(options);
  const bridge = await startBridge({
    inboxDir,
    port: options.port === undefined ? undefined : numberOption(options.port, 0),
    token: typeof options.token === "string" ? options.token : undefined,
    url: typeof options.url === "string" ? options.url : undefined,
    host: typeof options.host === "string" ? options.host : undefined
  });
  const output = {
    schemaVersion: 1,
    command: "bridge.start",
    url: bridge.url,
    port: bridge.port,
    inboxDir,
    connectionPath: bridge.connectionPath
  };
  if (boolOption(options.json)) jsonOut(output);
  else {
    process.stdout.write(`AgentSnap bridge listening at ${bridge.url}\n`);
    process.stdout.write(`Connection details for the extension popup: ${bridge.connectionPath}\n`);
  }

  const shutdown = () => {
    bridge.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

function runMcp() {
  const serverPath = path.join(__dirname, "mcp-server.mjs");
  const child = spawn(process.execPath, [serverPath], { stdio: "inherit" });
  child.on("error", (error) => {
    process.stderr.write(`${error.message || error}\n`);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    if (signal) process.exitCode = 1;
    else process.exitCode = code || 0;
  });
}

function help() {
  process.stdout.write(`AgentSnap local agent tooling\n\nCommands:\n  inbox check [--recent] [--limit 20] [--type type] [--since eventOrTime] [--json]\n  inbox wait [--timeout 600] [--type type] [--limit 20] [--json]\n  inbox read <eventId> [--contents] [--json]\n  inbox import <payload-folder-or-issues.json> [--json]\n  bridge start [--port 0] [--token token] [--url http://127.0.0.1:47821] [--host 127.0.0.1] [--json]\n  mcp                (also what runs with no command, for MCP clients)\n  setup [--hook]     Register the MCP server; --hook adds the Claude Code wake-up hook\n  pair               Print a pairing code for the extension\n  hook [--timeout 3500]   Wait for the browser, then exit 2\n\nOptions:\n  --inbox <dir>  Override the inbox directory for this command\n\nConfiguration:\n  agent/.env is loaded automatically. Process environment variables override it.\n\nEnvironment:\n  AGENTSNAP_INBOX_DIR       Default inbox directory override\n  AGENTSNAP_BRIDGE_URL      Default bridge loopback URL\n  AGENTSNAP_BRIDGE_HOST     Default bridge loopback host\n  AGENTSNAP_BRIDGE_PORT     Default bridge port\n  AGENTSNAP_BRIDGE_TOKEN    Default bridge bearer token\n  AGENTSNAP_ENV_FILE        Optional alternate .env file path\n`);
}

async function main(argv) {
  const { positionals, options } = parseArgs(argv);
  const [area, command, ...rest] = positionals;
  if (!area && !boolOption(options.help) && !process.stdin.isTTY) return runMcp();
  if (!area || boolOption(options.help) || area === "help") {
    help();
    return;
  }
  if (area === "inbox" && command === "check") return inboxCheck(options);
  if (area === "inbox" && command === "wait") return inboxWait(options);
  if (area === "inbox" && command === "read") return inboxRead(rest, options);
  if (area === "inbox" && command === "import") return inboxImport(rest, options);
  if (area === "bridge" && command === "start") return bridgeStart(options);
  if (area === "mcp") return runMcp();
  if (area === "setup") {
    process.stdout.write(`${await runSetup({ hook: boolOption(options.hook) })}\n`);
    return;
  }
  if (area === "pair") {
    const pairing = await createPairingCode(inboxDirFrom(options));
    process.stdout.write(`Pairing code: ${pairing.code} (valid for 2 minutes)\n`);
    return;
  }
  if (area === "hook") {
    const result = await runHook(inboxDirFrom(options), numberOption(options.timeout, 3500));
    if (result.message) process.stderr.write(result.message);
    process.exitCode = result.code;
    return;
  }
  throw new Error(`Unknown AgentSnap command: ${positionals.join(" ")}`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message || error}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs };
