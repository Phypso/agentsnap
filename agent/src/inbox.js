const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  createId,
  metadataObject,
  normalizeIngestBody,
  sanitizeRelativePath
} = require("./payload.js");
const { envValue } = require("./config.js");

const EVENT_LOG_MAX_BYTES = 1024 * 1024;
const WAIT_POLL_MS = 250;
const ROOT_TEXT_FILES = new Set(["payload.json", "issues.json", "ISSUES.md", "AGENT_PROMPT.md", "FIX_PROCESS.md"]);

function resolveInboxDir() {
  const override = envValue("AGENTSNAP_INBOX_DIR");
  if (override) {
    return path.resolve(override);
  }
  const home = os.homedir();
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return path.join(base, "AgentSnap", "agent-inbox");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "AgentSnap", "agent-inbox");
  }
  return path.join(home, ".local", "share", "agentsnap", "agent-inbox");
}

function inboxPaths(inboxDir) {
  return {
    root: inboxDir,
    events: path.join(inboxDir, "events.jsonl"),
    archive: path.join(inboxDir, "events.archive.jsonl"),
    connection: path.join(inboxDir, "connection.json"),
    payloads: path.join(inboxDir, "payloads")
  };
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (_error) {
    return false;
  }
}

async function ensureInbox(inboxDir = resolveInboxDir()) {
  const paths = inboxPaths(inboxDir);
  await fs.mkdir(paths.payloads, { recursive: true });
  const handle = await fs.open(paths.events, "a");
  await handle.close();
  return paths;
}

function safeJoin(root, relativePath) {
  const safeRelative = sanitizeRelativePath(relativePath);
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, safeRelative);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Unsafe payload path: ${relativePath}`);
  }
  return resolved;
}

async function writeFileAtomic(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(temporary, data);
  await fs.rename(temporary, filePath);
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function cleanUndefined(value) {
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) output[key] = item;
  }
  return output;
}

function parseEventLine(line) {
  if (!line || !line.trim()) return null;
  try {
    const event = JSON.parse(line);
    if (!event || event.schemaVersion !== 1 || typeof event.eventId !== "string" || typeof event.type !== "string") return null;
    return event;
  } catch (_error) {
    return null;
  }
}

async function appendEvent(inboxDir, input, options = {}) {
  const paths = await ensureInbox(inboxDir);
  const event = cleanUndefined({
    schemaVersion: 1,
    eventId: createId("evt"),
    type: input.type,
    createdAt: new Date().toISOString(),
    source: typeof input.source === "string" && input.source ? input.source.slice(0, 80) : "unknown",
    project: metadataObject(input.project),
    issue: metadataObject(input.issue),
    capture: metadataObject(input.capture),
    summary: typeof input.summary === "string" ? input.summary.slice(0, 500) : "",
    payloadId: input.payloadId,
    payloadPath: input.payloadPath
  });
  const line = `${JSON.stringify(event)}\n`;
  const lineBytes = Buffer.byteLength(line, "utf8");
  const maxBytes = options.maxBytes || EVENT_LOG_MAX_BYTES;
  const stat = await fs.stat(paths.events).catch(() => ({ size: 0 }));
  if (stat.size > 0 && stat.size + lineBytes > maxBytes) {
    await fs.rm(paths.archive, { force: true });
    await fs.rename(paths.events, paths.archive);
  }
  await fs.appendFile(paths.events, line, "utf8");
  return event;
}

async function readEvents(inboxDir, options = {}) {
  const paths = await ensureInbox(inboxDir);
  const text = await fs.readFile(paths.events, "utf8").catch(() => "");
  const lines = text.split("\n");
  const events = [];
  for (const line of lines) {
    const event = parseEventLine(line.replace(/\r$/, ""));
    if (event) events.push(event);
  }

  let filtered = events;
  if (typeof options.since === "string" && options.since) {
    if (options.since.startsWith("evt_")) {
      const index = filtered.findIndex((event) => event.eventId === options.since);
      filtered = index >= 0 ? filtered.slice(index + 1) : [];
    } else {
      filtered = filtered.filter((event) => String(event.createdAt) > options.since);
    }
  }
  if (typeof options.type === "string" && options.type) {
    filtered = filtered.filter((event) => event.type === options.type);
  }
  if (options.limit === 0) return filtered;
  const limit = Math.max(1, Math.min(500, Number(options.limit) || 100));
  return filtered.slice(-limit);
}

async function readEventsAfterOffset(inboxDir, offset, options = {}) {
  const paths = await ensureInbox(inboxDir);
  const stat = await fs.stat(paths.events);
  if (stat.size < offset) throw new Error("AgentSnap event log rotated while waiting; start a new wait");
  if (stat.size === offset) return [];
  const length = stat.size - offset;
  const buffer = Buffer.alloc(length);
  const handle = await fs.open(paths.events, "r");
  try {
    await handle.read(buffer, 0, length, offset);
  } finally {
    await handle.close();
  }
  const text = buffer.toString("utf8");
  const lines = text.split("\n");
  if (!text.endsWith("\n")) lines.pop();
  const events = [];
  for (const line of lines) {
    const event = parseEventLine(line.replace(/\r$/, ""));
    if (!event) continue;
    if (options.type && event.type !== options.type) continue;
    events.push(event);
  }
  return events;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForEvents(inboxDir, options = {}) {
  const timeoutSeconds = Math.max(0.2, Math.min(3600, Number(options.timeoutSeconds ?? 600)));
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 20));
  const type = typeof options.type === "string" && options.type ? options.type : null;
  const startedAt = Date.now();
  const paths = await ensureInbox(inboxDir);
  const startOffset = (await fs.stat(paths.events)).size;
  const matches = [];

  while (Date.now() - startedAt < timeoutSeconds * 1000) {
    const appended = await readEventsAfterOffset(inboxDir, startOffset, { type });
    for (const event of appended) {
      if (matches.length < limit) matches.push(event);
    }
    if (matches.length > 0) {
      return {
        timedOut: false,
        events: matches,
        count: matches.length,
        inboxDir,
        waitedMs: Date.now() - startedAt
      };
    }
    const remaining = timeoutSeconds * 1000 - (Date.now() - startedAt);
    if (remaining <= 0) break;
    await sleep(Math.min(WAIT_POLL_MS, remaining));
  }

  return {
    timedOut: true,
    events: [],
    count: 0,
    inboxDir,
    waitedMs: Date.now() - startedAt
  };
}

function validatePayloadId(payloadId) {
  if (typeof payloadId !== "string" || !/^payload_[A-Za-z0-9-]{8,80}$/.test(payloadId)) {
    throw new Error("Invalid AgentSnap payload id");
  }
  return payloadId;
}

function payloadDirForId(inboxDir, payloadId) {
  const id = validatePayloadId(payloadId);
  return path.join(inboxPaths(inboxDir).payloads, id);
}

async function getEvent(inboxDir, eventId) {
  if (typeof eventId !== "string" || !eventId.startsWith("evt_")) throw new Error("Invalid AgentSnap event id");
  const events = await readEvents(inboxDir, { limit: 0 });
  const event = events.find((item) => item.eventId === eventId);
  if (!event) throw new Error(`AgentSnap event not found: ${eventId}`);
  return event;
}

async function listPayloadFiles(inboxDir, payloadId) {
  const payloadDir = payloadDirForId(inboxDir, payloadId);
  const files = [];
  async function walk(directory, depth) {
    if (depth > 3 || files.length >= 250) return;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= 250) break;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile() && !entry.name.includes(".tmp")) {
        const stat = await fs.stat(fullPath);
        files.push({
          path: path.relative(payloadDir, fullPath).split(path.sep).join("/"),
          bytes: stat.size
        });
      }
    }
  }
  await walk(payloadDir, 0);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

async function readEvent(inboxDir, eventId) {
  const event = await getEvent(inboxDir, eventId);
  const files = event.payloadId ? await listPayloadFiles(inboxDir, event.payloadId) : [];
  return { event, files };
}

function payloadFileAllowed(relativePath) {
  const safePath = sanitizeRelativePath(relativePath);
  if (ROOT_TEXT_FILES.has(safePath)) return safePath;
  if (/^assets\/[A-Za-z0-9._-]+\.png$/.test(safePath)) return safePath;
  throw new Error(`Payload file is not whitelisted for agent reads: ${relativePath}`);
}

async function readPayloadFile(inboxDir, payloadId, relativePath) {
  const safePath = payloadFileAllowed(relativePath);
  const payloadDir = payloadDirForId(inboxDir, payloadId);
  const filePath = safeJoin(payloadDir, safePath);
  const data = await fs.readFile(filePath);
  const isPng = safePath.endsWith(".png");
  return {
    path: safePath,
    bytes: data.length,
    mediaType: isPng ? "image/png" : safePath.endsWith(".json") ? "application/json" : "text/markdown",
    text: isPng ? null : data.toString("utf8"),
    base64: isPng ? data.toString("base64") : null
  };
}

async function writePayloadFiles(inboxDir, payloadId, files) {
  const payloadDir = payloadDirForId(inboxDir, payloadId);
  await fs.mkdir(payloadDir, { recursive: false });
  const written = [];
  for (const file of files) {
    const target = safeJoin(payloadDir, file.path);
    await writeFileAtomic(target, file.data);
    written.push({
      path: file.path,
      bytes: file.byteLength,
      mediaType: file.mediaType,
      sha256: sha256(file.data)
    });
  }
  return { payloadDir, written };
}

function parseIssuesDocument(files) {
  const issuesFile = files.find((file) => file.path === "issues.json");
  if (!issuesFile) return null;
  try {
    return JSON.parse(issuesFile.data.toString("utf8"));
  } catch (_error) {
    return null;
  }
}

async function ingestPayload(inboxDir, body, source = "bridge") {
  const normalized = normalizeIngestBody(body);
  const paths = await ensureInbox(inboxDir);
  const payloadId = createId("payload");
  const createdAt = new Date().toISOString();
  let written;
  let payloadDir;
  try {
    const result = await writePayloadFiles(inboxDir, payloadId, normalized.files);
    payloadDir = result.payloadDir;
    written = result.written;
    const structuredDocument = normalized.payload !== undefined ? normalized.payload : parseIssuesDocument(normalized.files);
    const payloadDocument = cleanUndefined({
      schemaVersion: 1,
      payloadId,
      type: normalized.type,
      createdAt,
      source,
      project: normalized.project,
      issue: normalized.issue,
      capture: normalized.capture,
      summary: normalized.summary,
      warnings: normalized.warnings,
      files: written,
      data: structuredDocument || null
    });
    await writeFileAtomic(path.join(payloadDir, "payload.json"), `${JSON.stringify(payloadDocument, null, 2)}\n`);
  } catch (error) {
    await fs.rm(path.join(paths.payloads, payloadId), { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  const event = await appendEvent(inboxDir, {
    type: normalized.type,
    source,
    project: normalized.project,
    issue: normalized.issue,
    capture: normalized.capture,
    summary: normalized.summary,
    payloadId,
    payloadPath: `payloads/${payloadId}`
  });

  return {
    event,
    payloadId,
    payloadPath: `payloads/${payloadId}`,
    payloadDir,
    files: written,
    warnings: normalized.warnings,
    totalBytes: normalized.totalBytes
  };
}

async function importPayloadFolder(inboxDir, importPath) {
  const resolved = path.resolve(importPath);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat) throw new Error(`Import path does not exist: ${importPath}`);

  const files = [];
  async function readTextFile(filePath, outputPath) {
    files.push({ path: outputPath, text: await fs.readFile(filePath, "utf8") });
  }

  let issuesPath;
  if (stat.isFile()) {
    if (path.basename(resolved) !== "issues.json") throw new Error("Single-file import must be an issues.json file");
    issuesPath = resolved;
  } else if (stat.isDirectory()) {
    issuesPath = path.join(resolved, "issues.json");
    for (const name of ["ISSUES.md", "AGENT_PROMPT.md", "FIX_PROCESS.md"]) {
      const filePath = path.join(resolved, name);
      if (await pathExists(filePath)) await readTextFile(filePath, name);
    }
    const assetsDir = path.join(resolved, "assets");
    if ((await fs.stat(assetsDir).catch(() => null))?.isDirectory()) {
      for (const entry of await fs.readdir(assetsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".png")) continue;
        const relative = sanitizeRelativePath(`assets/${entry.name}`);
        const data = await fs.readFile(path.join(assetsDir, entry.name));
        files.push({ path: relative, dataUrl: `data:image/png;base64,${data.toString("base64")}` });
      }
    }
  } else {
    throw new Error("Import path must be a payload folder or an issues.json file");
  }

  if (!(await pathExists(issuesPath))) throw new Error("Import folder does not contain issues.json");
  const issuesText = await fs.readFile(issuesPath, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(issuesText);
  } catch (_error) {
    throw new Error("issues.json is not valid JSON");
  }
  files.unshift({ path: "issues.json", text: issuesText });

  const project = metadataObject(parsed.project);
  const issueCount = Array.isArray(parsed.issues) ? parsed.issues.length : 0;
  const projectName = project && project.name ? project.name : "imported project";
  return ingestPayload(inboxDir, {
    type: "agentsnap.payload.imported",
    project,
    summary: `Imported AgentSnap payload for '${projectName}' (${issueCount} issue${issueCount === 1 ? "" : "s"})`,
    files,
    payload: parsed
  }, "cli");
}

async function writeConnectionFile(inboxDir, connection) {
  const paths = await ensureInbox(inboxDir);
  await writeFileAtomic(paths.connection, `${JSON.stringify({ schemaVersion: 1, ...connection }, null, 2)}\n`);
  return paths.connection;
}

async function readConnectionFile(inboxDir) {
  const paths = inboxPaths(inboxDir);
  try {
    return JSON.parse(await fs.readFile(paths.connection, "utf8"));
  } catch (_error) {
    return null;
  }
}

async function inboxStatus(inboxDir = resolveInboxDir()) {
  const paths = inboxPaths(inboxDir);
  const exists = await pathExists(paths.root);
  const events = exists ? await readEvents(inboxDir, { limit: 0 }) : [];
  return {
    inboxDir,
    exists,
    eventCount: events.length,
    latestEvent: events[events.length - 1] || null,
    connection: exists ? await readConnectionFile(inboxDir) : null
  };
}

module.exports = {
  EVENT_LOG_MAX_BYTES,
  ROOT_TEXT_FILES,
  appendEvent,
  ensureInbox,
  getEvent,
  importPayloadFolder,
  inboxPaths,
  inboxStatus,
  ingestPayload,
  listPayloadFiles,
  payloadDirForId,
  readConnectionFile,
  readEvent,
  readEvents,
  readPayloadFile,
  resolveInboxDir,
  safeJoin,
  validatePayloadId,
  waitForEvents,
  writeConnectionFile
};
