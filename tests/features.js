/* Tests for the 1.2.0 features: evidence toggles, hiding, drawing, pairing and replies. */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const settings = require("../shared/settings.js");
const redact = require("../shared/redact.js");
const annotate = require("../shared/annotate.js");
const replies = require("../agent/src/replies.js");
const inbox = require("../agent/src/inbox.js");
const { runHook } = require("../agent/src/hook.js");
const { addHook } = require("../agent/src/setup.js");
const { startBridge } = require("../agent/src/bridge.js");

const capture = {
  id: "c1",
  element: { cssSelector: "#a", computedStyle: { display: "block" }, outerHtmlSnippet: "<a></a>", textSnippet: "hi" },
  environment: { browserName: "Firefox" },
  diagnostics: { consoleErrors: [{ message: "boom" }], network: [{ message: "404" }] }
};

function testEvidence() {
  const project = { overrides: { console: true }, entries: [{ id: "e1", captures: [capture] }] };
  const off = settings.applyEvidence({ entries: project.entries }, null).entries[0];
  assert.equal(off.captures[0].element.computedStyle, null);
  assert.equal(off.captures[0].element.outerHtmlSnippet, "");
  assert.equal(off.captures[0].element.textSnippet, "hi");
  assert.equal(off.captures[0].environment, null);
  assert.equal(off.captures[0].diagnostics, null);
  assert.deepEqual(off.omittedEvidence, settings.EVIDENCE_KINDS);

  const overridden = settings.applyEvidence(project, null).entries[0];
  assert.equal(overridden.captures[0].diagnostics.consoleErrors.length, 1);
  assert.equal(overridden.captures[0].diagnostics.network.length, 0);

  const entry = { evidence: { console: false, css: true }, captures: [capture] };
  const perIssue = settings.entryEvidence(null, project, entry);
  assert.equal(perIssue.console, false);
  assert.equal(perIssue.css, true);
  assert.equal(capture.element.computedStyle.display, "block", "filtering must not change stored data");

  assert.equal(settings.agentMayAsk(null, null), true);
  assert.equal(settings.agentMayAsk(null, { overrides: { agentMayAsk: false } }), false);
  assert.equal(settings.siteOf("http://LocalHost:3000/x"), "localhost:3000");
  assert.equal(settings.projectForUrl([{ website: "localhost:3000" }], "http://localhost:3000/a").website, "localhost:3000");
  assert.equal(settings.projectForUrl([{ website: "" }], "http://localhost:3000/a"), null);
  assert.equal(settings.samePage("http://a.test/x?1", "http://a.test/x#2"), true);
  assert.equal(settings.samePage("http://a.test/x", "http://a.test/y"), false);
}

function testRedact() {
  const on = { passwords: true, emails: true, cards: true, tokens: true };
  assert.equal(redact.redactText("mail jane@example.com now", on), "mail [hidden] now");
  assert.equal(redact.redactText("card 4242 4242 4242 4242.", on), "card [hidden].");
  assert.equal(redact.redactText("order 1234567890123", on), "order 1234567890123", "not a card number");
  assert.equal(redact.redactText(`key sk_live_${"a1".repeat(12)}`, on), "key [hidden]");
  assert.equal(redact.redactText("jane@example.com", { emails: false }), "jane@example.com");
  assert.deepEqual(
    redact.redactValue({ a: ["pw hunter2!"], n: 3, z: null }, on, new Set(["hunter2!"])),
    { a: ["pw [hidden]"], n: 3, z: null }
  );
}

function testStrokes() {
  const strokes = annotate.sanitizeStrokes([
    { tool: "rect", color: "url(x)", size: 99, points: [["1", 2], [3, "x"]] },
    { tool: "evil", points: [[0, 0]] },
    { tool: "pen", points: [] }
  ]);
  assert.deepEqual(strokes, [{ tool: "rect", color: annotate.COLORS[0], size: 3, points: [[1, 2], [3, 0]] }]);
}

async function seedIssue(inboxDir) {
  await inbox.ingestPayload(inboxDir, {
    type: "agentsnap.issue.created",
    files: [{ path: "issues.json", text: JSON.stringify({ project: { id: "p1", name: "P" }, issues: [{ id: "e1", number: 4 }] }) }]
  }, "extension");
}

async function testPairingAndReplies() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-replies-"));
  const bridge = await startBridge({ inboxDir, port: 0 });
  const call = async (route, { body, origin, token, method } = {}) => {
    const response = await fetch(`${bridge.url}${route}`, {
      method: method || (body ? "POST" : "GET"),
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(origin ? { origin } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: response.status, body: await response.json() };
  };
  const extension = "moz-extension://1234";
  try {
    const { code } = await replies.createPairingCode(inboxDir);
    assert.match(code, /^\d{6}$/);
    assert.equal((await call("/v1/pair", { body: { code }, origin: "https://evil.test" })).status, 403);
    assert.equal((await call("/v1/pair", { body: { code } })).status, 403, "no origin");
    const wrong = code === "000000" ? "111111" : "000000";
    assert.equal((await call("/v1/pair", { body: { code: wrong }, origin: extension })).status, 403);
    const paired = await call("/v1/pair", { body: { code }, origin: extension });
    assert.equal(paired.body.token, bridge.token);
    assert.equal((await call("/v1/pair", { body: { code }, origin: extension })).status, 403, "single use");

    const second = await replies.createPairingCode(inboxDir);
    const bad = second.code === "000000" ? "111111" : "000000";
    for (let i = 0; i < replies.PAIRING_MAX_ATTEMPTS; i += 1) await replies.redeemPairingCode(inboxDir, bad);
    assert.equal(await replies.redeemPairingCode(inboxDir, second.code), false, "locked after too many tries");

    await seedIssue(inboxDir);
    await assert.rejects(replies.askUser(inboxDir, "missing", "?"), /Unknown issue id/);
    const question = await replies.askUser(inboxDir, "e1", "Which width?");
    await replies.updateIssue(inboxDir, "e1", "working", "on it");
    const fixed = await replies.updateIssue(inboxDir, "e1", "fixed", "done");
    assert.equal((await call("/v1/updates")).status, 401);
    let updates = (await call("/v1/updates", { token: bridge.token })).body;
    assert.equal(updates.issues.e1.status, "fixed");
    assert.deepEqual(updates.requests.map((item) => item.kind).sort(), ["question", "verify"]);
    assert.equal(updates.requests[0].issueNumber, 4);

    assert.equal((await replies.waitForReply(inboxDir, question.id, 0.1)).timedOut, true);
    const answered = await call("/v1/responses", { token: bridge.token, body: { requestId: question.id, answer: "390px" } });
    assert.equal(answered.status, 200);
    assert.equal((await replies.waitForReply(inboxDir, question.id, 1)).request.response.answer, "390px");
    assert.equal((await call("/v1/responses", { token: bridge.token, body: { requestId: question.id, answer: "again" } })).status, 400);
    await replies.recordResponse(inboxDir, { requestId: fixed.requestId, verdict: "verified" });
    updates = (await call("/v1/updates", { token: bridge.token })).body;
    assert.equal(updates.requests.length, 0);
    assert.equal(updates.issues.e1.status, "verified");
    const events = await inbox.readEvents(inboxDir, { type: "agentsnap.user.replied" });
    assert.equal(events.length, 2);
    assert.match(events[0].summary, /Issue #4 \(question\): 390px/);

    const restarted = await startBridge({ inboxDir, port: 0 });
    assert.equal(restarted.token, bridge.token, "the token survives a restart");
    await restarted.close();
  } finally {
    await bridge.close();
    await fs.rm(inboxDir, { recursive: true, force: true });
  }
}

async function testHookEmptyInbox() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-hook-empty-"));
  try {
    const waiting = runHook(inboxDir, 8);
    setTimeout(() => seedIssue(inboxDir), 300);
    assert.equal((await waiting).code, 2, "the first event ever wakes the agent");
  } finally {
    await fs.rm(inboxDir, { recursive: true, force: true });
  }
}

async function testHook() {
  const inboxDir = await fs.mkdtemp(path.join(os.tmpdir(), "agentsnap-hook-"));
  try {
    await seedIssue(inboxDir);
    assert.equal((await runHook(inboxDir, 0.2)).code, 0, "old events do not wake the agent");
    const waiting = runHook(inboxDir, 8);
    setTimeout(() => seedIssue(inboxDir), 300);
    const result = await waiting;
    assert.equal(result.code, 2);
    assert.match(result.message, /news from the browser/);
    const first = addHook({ model: "x", hooks: { PostToolUse: [{ matcher: "Bash", hooks: [] }] } });
    assert.equal(first.settings.hooks.PostToolUse.length, 2);
    assert.equal(first.settings.model, "x");
    assert.equal(addHook(first.settings).added, false);
  } finally {
    await fs.rm(inboxDir, { recursive: true, force: true });
  }
}

async function testWiki() {
  const html = await fs.readFile(path.join(__dirname, "..", "options", "options.html"), "utf8");
  const names = [...html.matchAll(/data-article="([\w-]+)"/g)].map((match) => match[1]);
  assert.ok(names.length > 0, "the wiki has articles");
  assert.equal(new Set(names).size, names.length, "article names are unique");
  for (const [, target] of html.matchAll(/href="#help\/([\w-]+)/g)) assert.ok(names.includes(target), `wiki link to missing article: ${target}`);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, "no duplicate ids on the settings page");
}

module.exports = async function testFeatures() {
  testEvidence();
  await testWiki();
  testRedact();
  testStrokes();
  await testPairingAndReplies();
  await testHook();
  await testHookEmptyInbox();
};
