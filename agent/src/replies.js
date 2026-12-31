/* What the agent tells the browser, and what the user answers. Kept in the
   inbox folder so every agent process and the bridge see the same state. */
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { appendEvent, ensureInbox, readEvents, readPayloadFile } = require("./inbox.js");
const { createId } = require("./payload.js");

const PAIRING_TTL_MS = 2 * 60 * 1000;
const PAIRING_MAX_ATTEMPTS = 5;
const MAX_REQUESTS = 100;
const MAX_ISSUES = 500;
const MAX_TEXT = 2000;
const LOCK_STALE_MS = 5000;
const STATUSES = ["seen", "working", "fixed"];
const EVIDENCE_KINDS = ["css", "html", "console", "network", "environment"];
const VERDICTS = ["verified", "still-broken"];

function statePath(inboxDir) {
  return path.join(inboxDir, "agent-state.json");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanText(value) {
  return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : "";
}

async function readState(inboxDir) {
  let stored = {};
  try {
    stored = JSON.parse(await fs.readFile(statePath(inboxDir), "utf8"));
  } catch (_error) {
    stored = {};
  }
  return {
    issues: stored.issues && typeof stored.issues === "object" ? stored.issues : {},
    requests: Array.isArray(stored.requests) ? stored.requests : [],
    pairing: stored.pairing || null
  };
}

async function acquireLock(lockPath) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await (await fs.open(lockPath, "wx")).close();
      return;
    } catch (error) {
      if (error.code !== "EEXIST" && error.code !== "EPERM") throw error;
      const stat = await fs.stat(lockPath).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) await fs.rm(lockPath, { force: true });
      else await sleep(20);
    }
  }
  throw new Error("AgentSnap state is locked by another process");
}

async function updateState(inboxDir, change) {
  await ensureInbox(inboxDir);
  const lockPath = `${statePath(inboxDir)}.lock`;
  await acquireLock(lockPath);
  try {
    const state = await readState(inboxDir);
    const result = change(state);
    state.requests = state.requests.slice(-MAX_REQUESTS);
    const ids = Object.keys(state.issues);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_ISSUES))) delete state.issues[id];
    const temporary = `${statePath(inboxDir)}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temporary, statePath(inboxDir));
    return result;
  } finally {
    await fs.rm(lockPath, { force: true });
  }
}

/* Looks the issue up in what the browser sent, newest first. */
async function findIssue(inboxDir, issueId) {
  const events = await readEvents(inboxDir, { limit: 500 });
  for (const event of events.reverse()) {
    if (!event.payloadId) continue;
    let document;
    try {
      document = JSON.parse((await readPayloadFile(inboxDir, event.payloadId, "issues.json")).text);
    } catch (_error) {
      continue;
    }
    const issue = (document.issues || []).find((item) => item.id === issueId);
    if (issue && document.project) {
      return { projectId: document.project.id, projectName: document.project.name, entryId: issue.id, issueNumber: issue.number };
    }
  }
  throw new Error(`Unknown issue id: ${issueId}. Use an id from the issues.json of a payload the browser sent.`);
}

function addRequest(state, issue, fields) {
  state.requests = state.requests.filter((item) => item.response || item.entryId !== issue.entryId || item.kind !== fields.kind);
  const request = {
    id: createId("req"),
    projectId: issue.projectId,
    entryId: issue.entryId,
    issueNumber: issue.issueNumber,
    createdAt: new Date().toISOString(),
    ...fields
  };
  state.requests.push(request);
  return request;
}

async function updateIssue(inboxDir, issueId, status, message) {
  if (!STATUSES.includes(status)) throw new Error(`Status must be one of: ${STATUSES.join(", ")}`);
  const issue = await findIssue(inboxDir, issueId);
  return updateState(inboxDir, (state) => {
    delete state.issues[issueId];
    state.issues[issueId] = { status, message: cleanText(message), at: new Date().toISOString() };
    state.requests = state.requests.filter((item) => item.response || item.entryId !== issueId || item.kind !== "verify");
    const request = status === "fixed" ? addRequest(state, issue, { kind: "verify", message: cleanText(message) }) : null;
    return { issueNumber: issue.issueNumber, status, requestId: request ? request.id : null };
  });
}

async function askUser(inboxDir, issueId, question) {
  const message = cleanText(question);
  if (!message) throw new Error("The question is empty");
  const issue = await findIssue(inboxDir, issueId);
  return updateState(inboxDir, (state) => addRequest(state, issue, { kind: "question", message }));
}

async function requestEvidence(inboxDir, issueId, evidence, reason) {
  const kinds = EVIDENCE_KINDS.filter((kind) => Array.isArray(evidence) && evidence.includes(kind));
  if (kinds.length === 0) throw new Error(`Evidence must include at least one of: ${EVIDENCE_KINDS.join(", ")}`);
  const issue = await findIssue(inboxDir, issueId);
  return updateState(inboxDir, (state) => addRequest(state, issue, { kind: "evidence", evidence: kinds, message: cleanText(reason) }));
}

async function pendingUpdates(inboxDir) {
  const state = await readState(inboxDir);
  return { issues: state.issues, requests: state.requests.filter((item) => !item.response) };
}

async function getRequest(inboxDir, requestId) {
  const request = (await readState(inboxDir)).requests.find((item) => item.id === requestId);
  if (!request) throw new Error(`Unknown request id: ${requestId}`);
  return request;
}

async function waitForReply(inboxDir, requestId, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let request = await getRequest(inboxDir, requestId);
  while (!request.response && Date.now() < deadline) {
    await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
    request = await getRequest(inboxDir, requestId);
  }
  return { timedOut: !request.response, request };
}

/* The user's answer. Also logged as an event so waiting agents wake up. */
async function recordResponse(inboxDir, body) {
  const requestId = body && body.requestId;
  const response = { at: new Date().toISOString() };
  if (typeof body.accepted === "boolean") response.accepted = body.accepted;
  if (cleanText(body.answer)) response.answer = cleanText(body.answer);
  if (VERDICTS.includes(body.verdict)) response.verdict = body.verdict;
  if (Array.isArray(body.evidence)) response.evidence = EVIDENCE_KINDS.filter((kind) => body.evidence.includes(kind));

  const request = await updateState(inboxDir, (state) => {
    const found = state.requests.find((item) => item.id === requestId);
    if (!found) throw new Error("Unknown AgentSnap request");
    if (found.response) throw new Error("This request was already answered");
    found.response = response;
    if (response.verdict) state.issues[found.entryId] = { status: response.verdict, message: "", at: response.at };
    return found;
  });

  let outcome = response.answer || response.verdict || "";
  if (!outcome) outcome = response.accepted === false ? "declined" : `sent ${(response.evidence || []).join(", ")}`;
  await appendEvent(inboxDir, {
    type: "agentsnap.user.replied",
    source: "extension",
    issue: { id: request.entryId, number: request.issueNumber, requestId: request.id },
    summary: `Issue #${request.issueNumber} (${request.kind}): ${outcome}`
  });
  return request;
}

async function createPairingCode(inboxDir) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const expiresAt = Date.now() + PAIRING_TTL_MS;
  await updateState(inboxDir, (state) => {
    state.pairing = { code, expiresAt, attempts: 0 };
  });
  return { code, expiresAt: new Date(expiresAt).toISOString() };
}

/* One code, a few tries, two minutes. Returns true exactly once. */
async function redeemPairingCode(inboxDir, presented) {
  return updateState(inboxDir, (state) => {
    const pairing = state.pairing;
    if (!pairing || Date.now() > pairing.expiresAt || pairing.attempts >= PAIRING_MAX_ATTEMPTS) {
      state.pairing = null;
      return false;
    }
    pairing.attempts += 1;
    const given = Buffer.from(String(presented || ""), "utf8");
    const expected = Buffer.from(pairing.code, "utf8");
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
    state.pairing = null;
    return true;
  });
}

module.exports = {
  PAIRING_MAX_ATTEMPTS,
  EVIDENCE_KINDS,
  STATUSES,
  askUser,
  createPairingCode,
  findIssue,
  getRequest,
  pendingUpdates,
  recordResponse,
  redeemPairingCode,
  requestEvidence,
  updateIssue,
  waitForReply
};
