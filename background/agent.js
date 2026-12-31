/* global browser, AgentSnapMarkdown, AgentSnapIssues, AgentSnapSettings */

/* Everything that talks to the local AgentSnap bridge. */

const AGENT_INBOX_KEYS = {
  url: "agentInboxUrl",
  token: "agentInboxToken",
  autoSend: "agentInboxAutoSend"
};
const AGENT_STATE_KEY = "agentsnapAgentState";
/* Same list as the bridge (agent/src/bridge.js). */
const BRIDGE_URLS = ["http://127.0.0.1:47821", "http://127.0.0.1:38123", "http://127.0.0.1:27183"];
const AGENT_SYNC_MIN_MS = 4000;
let agentSyncPromise = null;
let agentSyncAt = 0;

function normalizeBridgeUrl(value) {
  const text = requireString(value).trim();
  if (!text) throw new Error("Bridge URL is required");
  let url;
  try {
    url = new URL(text);
  } catch (_error) {
    throw new Error("Bridge URL is not valid");
  }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname)) {
    throw new Error("Bridge URL must use http on 127.0.0.1, localhost, or ::1");
  }
  if (url.username || url.password) throw new Error("Bridge URL must not contain credentials");
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("Bridge URL must be the bridge origin only");
  return url.origin;
}

function normalizeBridgeToken(value) {
  const token = requireString(value).trim();
  if (token.length < 16 || token.length > 256 || /\s/.test(token)) {
    throw new Error("Bridge token must be 16 to 256 characters with no whitespace");
  }
  return token;
}

async function getAgentInboxSettings() {
  const stored = await browser.storage.local.get([
    AGENT_INBOX_KEYS.url,
    AGENT_INBOX_KEYS.token,
    AGENT_INBOX_KEYS.autoSend
  ]);
  const url = requireString(stored[AGENT_INBOX_KEYS.url]).trim();
  const token = requireString(stored[AGENT_INBOX_KEYS.token]).trim();
  return {
    agentInboxUrl: url,
    agentInboxToken: token,
    agentInboxAutoSend: Boolean(stored[AGENT_INBOX_KEYS.autoSend]),
    configured: Boolean(url && token)
  };
}

async function saveAgentInboxSettings(payload) {
  const rawUrl = requireString(payload && payload.agentInboxUrl).trim();
  const rawToken = requireString(payload && payload.agentInboxToken).trim();
  const autoSend = Boolean(payload && payload.agentInboxAutoSend);
  if (!rawUrl && !rawToken) {
    await browser.storage.local.set({
      [AGENT_INBOX_KEYS.url]: "",
      [AGENT_INBOX_KEYS.token]: "",
      [AGENT_INBOX_KEYS.autoSend]: autoSend
    });
    await browser.storage.local.remove(AGENT_STATE_KEY);
    return { configured: false, agentInboxAutoSend: autoSend };
  }
  const normalizedUrl = normalizeBridgeUrl(rawUrl);
  const normalizedToken = normalizeBridgeToken(rawToken);
  await browser.storage.local.set({
    [AGENT_INBOX_KEYS.url]: normalizedUrl,
    [AGENT_INBOX_KEYS.token]: normalizedToken,
    [AGENT_INBOX_KEYS.autoSend]: autoSend
  });
  agentSyncAt = 0;
  return { configured: true, agentInboxAutoSend: autoSend };
}

async function setAutoSend(value) {
  await browser.storage.local.set({ [AGENT_INBOX_KEYS.autoSend]: Boolean(value) });
  return { agentInboxAutoSend: Boolean(value) };
}

async function bridgeRequest(url, path, options = {}) {
  let response;
  try {
    response = await fetch(`${url}${path}`, {
      method: options.method || "GET",
      headers: {
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });
  } catch (_error) {
    throw new Error(`Could not reach the AgentSnap bridge at ${url}. Start your agent and try again.`);
  }
  let body = {};
  try {
    body = JSON.parse(await response.text());
  } catch (_error) {
    body = {};
  }
  if (!response.ok) {
    throw new Error(`AgentSnap bridge rejected the request: ${body.error || `HTTP ${response.status}`}`);
  }
  return body;
}

async function pairWithAgent(code, urlValue) {
  const settings = await getAgentInboxSettings();
  const cleaned = requireString(code).replace(/\D/g, "");
  if (cleaned.length !== 6) throw new Error("The pairing code has 6 digits");
  const given = requireString(urlValue).trim();
  const urls = given ? [normalizeBridgeUrl(given)] : [...new Set([...BRIDGE_URLS, settings.agentInboxUrl].filter(Boolean))];
  let failure = null;
  for (const url of urls) {
    try {
      const result = await bridgeRequest(url, "/v1/pair", { method: "POST", body: { code: cleaned } });
      await saveAgentInboxSettings({
        agentInboxUrl: url,
        agentInboxToken: result.token,
        agentInboxAutoSend: settings.agentInboxAutoSend
      });
      return { agent: await syncAgent(true) };
    } catch (error) {
      /* A bridge that answered and refused says more than a closed port. */
      if (!failure || /rejected/.test(error.message)) failure = error;
    }
  }
  throw failure;
}

async function disconnectAgent() {
  const settings = await getAgentInboxSettings();
  await saveAgentInboxSettings({ agentInboxAutoSend: settings.agentInboxAutoSend });
  return { agent: { paired: false, connected: false, issues: {}, requests: [] } };
}

async function cachedAgentState() {
  const [settings, stored] = await Promise.all([
    getAgentInboxSettings(),
    browser.storage.local.get(AGENT_STATE_KEY)
  ]);
  const state = stored[AGENT_STATE_KEY] || {};
  return {
    paired: settings.configured,
    connected: settings.configured && Boolean(state.connected),
    url: settings.agentInboxUrl,
    issues: state.issues || {},
    requests: settings.configured ? state.requests || [] : []
  };
}

async function fetchAgentState() {
  const settings = await getAgentInboxSettings();
  if (!settings.configured) return;
  const stored = await browser.storage.local.get(AGENT_STATE_KEY);
  const previous = stored[AGENT_STATE_KEY] || {};
  let next;
  try {
    const body = await bridgeRequest(settings.agentInboxUrl, "/v1/updates", { token: settings.agentInboxToken });
    next = {
      connected: true,
      issues: body.issues && typeof body.issues === "object" ? body.issues : {},
      requests: await allowedRequests(settings, Array.isArray(body.requests) ? body.requests : [])
    };
  } catch (_error) {
    next = { ...previous, connected: false };
  }
  if (JSON.stringify(next) !== JSON.stringify(previous)) {
    await browser.storage.local.set({ [AGENT_STATE_KEY]: next });
  }
}

/* Evidence requests are declined on the user's behalf when asking is turned off. */
async function allowedRequests(settings, requests) {
  const [state, global] = await Promise.all([loadState(), loadSettings()]);
  const allowed = [];
  for (const request of requests.slice(0, 50)) {
    const project = state.projects[request.projectId];
    if (request.kind === "evidence" && !AgentSnapSettings.agentMayAsk(global, project)) {
      await bridgeRequest(settings.agentInboxUrl, "/v1/responses", {
        method: "POST",
        token: settings.agentInboxToken,
        body: { requestId: request.id, accepted: false, answer: "The user has turned off evidence requests." }
      }).catch(() => {});
      continue;
    }
    allowed.push(request);
  }
  return allowed;
}

async function syncAgent(force = false) {
  if (!agentSyncPromise && (force || Date.now() - agentSyncAt >= AGENT_SYNC_MIN_MS)) {
    agentSyncAt = Date.now();
    agentSyncPromise = fetchAgentState().finally(() => {
      agentSyncPromise = null;
    });
  }
  if (agentSyncPromise) await agentSyncPromise;
  return cachedAgentState();
}

async function respondToAgent(requestId, fields) {
  const settings = await getAgentInboxSettings();
  if (!settings.configured) throw new Error("No agent is connected");
  await bridgeRequest(settings.agentInboxUrl, "/v1/responses", {
    method: "POST",
    token: settings.agentInboxToken,
    body: { requestId, ...fields }
  });
  return { agent: await syncAgent(true) };
}

/* The user accepted an evidence request: include it, send the issue, show the page. */
async function sendRequestedEvidence(request, kinds) {
  const state = await loadState();
  const project = state.projects[request.projectId];
  if (!project) throw new Error("Project not found");
  const entry = (project.entries || []).find((item) => item.id === request.entryId);
  if (!entry) throw new Error("Issue not found");
  const global = await loadSettings();
  const evidence = AgentSnapSettings.entryEvidence(global, project, entry);
  const chosen = AgentSnapSettings.EVIDENCE_KINDS.filter((kind) => (kinds || []).includes(kind));
  for (const kind of chosen) evidence[kind] = true;
  entry.evidence = evidence;
  await saveState(state);
  await sendAgentPayloadForProject(project.id, entry.id);
  await respondToAgent(request.id, { accepted: true, evidence: chosen });
  const url = entry.captures[0] && entry.captures[0].url;
  if (url) await openIssuePage(url).catch(() => {});
  return { sent: chosen };
}

function agentProjectMetadata(project) {
  return {
    id: requireString(project.id),
    name: requireString(project.name),
    slug: requireString(project.slug)
  };
}

async function buildAgentInboxPayload(project, entry) {
  const scoped = entry ? { ...project, entries: [entry] } : project;
  const filtered = AgentSnapSettings.applyEvidence(scoped, await loadSettings());
  const exportedAt = new Date().toISOString();
  const { project: bundled, assets } = await collectAssets(filtered);
  const files = [
    { path: "FIX_PROCESS.md", text: AgentSnapMarkdown.buildFixProcess(bundled, exportedAt) },
    { path: "ISSUES.md", text: AgentSnapMarkdown.buildIssueReport(bundled) },
    { path: "issues.json", text: AgentSnapIssues.serializeIssuesJson(bundled, exportedAt) },
    { path: "AGENT_PROMPT.md", text: AgentSnapMarkdown.buildAgentPrompt(bundled, AgentSnapIssues.SCHEMA_VERSION) },
    ...assets.map((asset) => ({ path: asset.path, dataUrl: asset.dataUrl }))
  ];

  const issueCount = bundled.entries.length;
  const firstCapture = entry && entry.captures && entry.captures[0] ? entry.captures[0] : null;
  return {
    type: entry ? "agentsnap.issue.created" : "agentsnap.project.sent",
    project: agentProjectMetadata(project),
    issue: entry ? { id: entry.id, number: entry.number } : undefined,
    capture: firstCapture ? { id: firstCapture.id, type: firstCapture.type } : undefined,
    summary: entry
      ? `Issue #${entry.number} from '${project.name}' sent to agent inbox`
      : `Project '${project.name}' sent to agent inbox (${issueCount} issue${issueCount === 1 ? "" : "s"})`,
    files
  };
}

async function sendAgentPayloadForProject(projectId, entryId = null) {
  const [state, settings] = await Promise.all([loadState(), getAgentInboxSettings()]);
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = entryId ? (project.entries || []).find((item) => item.id === entryId) : null;
  if (entryId && !entry) throw new Error("Issue not found");
  if (!settings.configured) {
    throw new Error("Connect your agent in AgentSnap settings before sending");
  }
  const payload = await buildAgentInboxPayload(project, entry);
  const result = await bridgeRequest(settings.agentInboxUrl, "/v1/payloads", {
    method: "POST",
    token: settings.agentInboxToken,
    body: payload
  });
  for (const item of entry ? [entry] : project.entries || []) item.sentAt = new Date().toISOString();
  await saveState(state);
  return {
    eventId: result.eventId || "",
    payloadId: result.payloadId || "",
    payloadPath: result.payloadPath || "",
    filesWritten: Number(result.filesWritten) || 0,
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
    summary: payload.summary
  };
}

async function maybeAutoSendIssue(projectId, entryId) {
  try {
    const settings = await getAgentInboxSettings();
    if (!settings.agentInboxAutoSend || !settings.configured) return;
    await sendAgentPayloadForProject(projectId, entryId);
  } catch (error) {
    console.warn("AgentSnap auto-send failed", error && error.message ? error.message : error);
  }
}
