/* global browser, AgentSnapMarkdown, AgentSnapZip, AgentSnapIssues, AgentSnapPlatform */

const AGENTSNAP_STORAGE_KEYS = {
  projects: "projects",
  activeProjectId: "activeProjectId"
};
const DOCK_HIDDEN_KEY = "agentsnapDockHidden";
const AGENT_INBOX_KEYS = {
  url: "agentInboxUrl",
  token: "agentInboxToken",
  autoSend: "agentInboxAutoSend"
};

function createId(prefix) {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function requireString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function sanitizeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function sanitizeRect(rect) {
  if (!rect || typeof rect !== "object") return null;
  return {
    x: sanitizeNumber(rect.x),
    y: sanitizeNumber(rect.y),
    width: Math.max(0, sanitizeNumber(rect.width)),
    height: Math.max(0, sanitizeNumber(rect.height))
  };
}

function sanitizeViewport(viewport) {
  if (!viewport || typeof viewport !== "object") return null;
  return {
    width: Math.max(1, sanitizeNumber(viewport.width, 1)),
    height: Math.max(1, sanitizeNumber(viewport.height, 1)),
    scrollX: sanitizeNumber(viewport.scrollX),
    scrollY: sanitizeNumber(viewport.scrollY),
    devicePixelRatio: Math.max(0.1, sanitizeNumber(viewport.devicePixelRatio, 1))
  };
}

function sanitizeComputedStyle(style) {
  if (!style || typeof style !== "object") return null;
  const output = {};
  const keys = Object.keys(style).slice(0, 80);
  for (const key of keys) {
    if (!/^[a-z-]{1,64}$/.test(key)) continue;
    const value = requireString(style[key]).slice(0, 500);
    if (value) output[key] = value;
  }
  return Object.keys(output).length > 0 ? output : null;
}

function sanitizeScrollInfo(info) {
  if (!info || typeof info !== "object") return null;
  return {
    scrollTop: sanitizeNumber(info.scrollTop),
    scrollLeft: sanitizeNumber(info.scrollLeft),
    scrollHeight: Math.max(0, sanitizeNumber(info.scrollHeight)),
    scrollWidth: Math.max(0, sanitizeNumber(info.scrollWidth)),
    clientHeight: Math.max(0, sanitizeNumber(info.clientHeight)),
    clientWidth: Math.max(0, sanitizeNumber(info.clientWidth))
  };
}

function sanitizeVisibility(visibility) {
  if (!visibility || typeof visibility !== "object") return null;
  const state = ["fully-visible", "partially-visible", "offscreen", "hidden", "unknown"].includes(visibility.state)
    ? visibility.state
    : "unknown";
  const documentScroll = visibility.documentScroll && typeof visibility.documentScroll === "object"
    ? {
        x: sanitizeNumber(visibility.documentScroll.x),
        y: sanitizeNumber(visibility.documentScroll.y),
        width: Math.max(0, sanitizeNumber(visibility.documentScroll.width)),
        height: Math.max(0, sanitizeNumber(visibility.documentScroll.height))
      }
    : null;
  const ancestor = visibility.scrollableAncestor && typeof visibility.scrollableAncestor === "object"
    ? {
        selector: requireString(visibility.scrollableAncestor.selector).slice(0, 600),
        ...sanitizeScrollInfo(visibility.scrollableAncestor)
      }
    : null;
  return {
    state,
    intersectionRatio: Math.max(0, Math.min(1, sanitizeNumber(visibility.intersectionRatio))),
    intersectionRect: sanitizeRect(visibility.intersectionRect),
    documentScroll,
    elementScroll: sanitizeScrollInfo(visibility.elementScroll),
    scrollableAncestor: ancestor && ancestor.selector ? ancestor : null
  };
}

function sanitizeElement(element) {
  if (!element || typeof element !== "object") return null;
  return {
    displayName: requireString(element.displayName).slice(0, 300),
    cssSelector: requireString(element.cssSelector).slice(0, 1200),
    xpath: requireString(element.xpath).slice(0, 1200),
    tagName: requireString(element.tagName).slice(0, 100),
    id: requireString(element.id).slice(0, 200),
    className: requireString(element.className).slice(0, 500),
    textSnippet: requireString(element.textSnippet).slice(0, 600),
    outerHtmlSnippet: requireString(element.outerHtmlSnippet).slice(0, 3000),
    parentPath: requireString(element.parentPath).slice(0, 600),
    role: requireString(element.role).slice(0, 200),
    ariaLabel: requireString(element.ariaLabel).slice(0, 300),
    testId: requireString(element.testId).slice(0, 200),
    name: requireString(element.name).slice(0, 200),
    frameUrl: AgentSnapIssues.redactUrl(requireString(element.frameUrl)).slice(0, 2000),
    computedStyle: sanitizeComputedStyle(element.computedStyle),
    visibility: sanitizeVisibility(element.visibility)
  };
}

function sanitizeEnvironment(environment) {
  if (!environment || typeof environment !== "object") return null;
  const languages = Array.isArray(environment.languages)
    ? environment.languages.filter((item) => typeof item === "string").slice(0, 8).map((item) => item.slice(0, 50))
    : [];
  const colorScheme = ["dark", "light"].includes(environment.prefersColorScheme) ? environment.prefersColorScheme : "";
  return {
    browserName: requireString(environment.browserName).slice(0, 100),
    browserVersion: requireString(environment.browserVersion).slice(0, 100),
    userAgent: requireString(environment.userAgent).slice(0, 500),
    platform: requireString(environment.platform).slice(0, 200),
    language: requireString(environment.language).slice(0, 50),
    languages,
    timezone: requireString(environment.timezone).slice(0, 100),
    prefersColorScheme: colorScheme,
    online: typeof environment.online === "boolean" ? environment.online : null,
    viewport: sanitizeViewport(environment.viewport),
    capturedAt: requireString(environment.capturedAt).slice(0, 64)
  };
}

function sanitizeDiagnosticsEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const message = requireString(entry.message).slice(0, 500);
  if (!message) return null;
  return {
    message,
    url: AgentSnapIssues.redactUrl(requireString(entry.url)).slice(0, 2000),
    source: AgentSnapIssues.redactUrl(requireString(entry.source)).slice(0, 2000),
    line: Math.max(0, Math.min(100000, sanitizeNumber(entry.line))),
    column: Math.max(0, Math.min(100000, sanitizeNumber(entry.column))),
    timestamp: sanitizeNumber(entry.timestamp)
  };
}

function sanitizeDiagnosticsList(list, allowStatus) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).map((entry) => {
    const sanitized = sanitizeDiagnosticsEntry(entry);
    if (!sanitized) return null;
    if (allowStatus) {
      sanitized.status = Math.max(0, Math.min(999, sanitizeNumber(entry.status)));
      sanitized.method = requireString(entry.method).slice(0, 16);
    }
    return sanitized;
  }).filter(Boolean);
}

function sanitizeDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== "object") return null;
  return {
    errors: sanitizeDiagnosticsList(diagnostics.errors),
    rejections: sanitizeDiagnosticsList(diagnostics.rejections),
    consoleErrors: sanitizeDiagnosticsList(diagnostics.consoleErrors),
    consoleWarnings: sanitizeDiagnosticsList(diagnostics.consoleWarnings),
    resourceErrors: sanitizeDiagnosticsList(diagnostics.resourceErrors),
    network: sanitizeDiagnosticsList(diagnostics.network, true)
  };
}

function sanitizeScreenshotDataUrl(value) {
  if (typeof value !== "string") return null;
  if (!value.startsWith("data:image/png;base64,")) return null;
  if (value.length > 25_000_000) return null;
  return value;
}

function sanitizeScreenshotRequest(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Missing screenshot request");
  const screenshotRect = sanitizeRect(payload.screenshotRect);
  const viewport = sanitizeViewport(payload.viewport);
  if (!screenshotRect || !viewport) throw new Error("Missing screenshot geometry");
  if (screenshotRect.width < 1 || screenshotRect.height < 1) throw new Error("Screenshot rectangle is empty");
  return { screenshotRect, viewport };
}

function sanitizeCaptureItem(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Missing capture payload");
  const type = payload.type === "region" ? "region" : "element";
  return {
    type,
    url: requireString(payload.url).slice(0, 2000),
    pageTitle: requireString(payload.pageTitle).slice(0, 500),
    capturedAt: requireString(payload.capturedAt, new Date().toISOString()),
    rect: sanitizeRect(payload.rect),
    viewport: sanitizeViewport(payload.viewport),
    element: type === "element" ? sanitizeElement(payload.element) : null,
    environment: sanitizeEnvironment(payload.environment),
    diagnostics: sanitizeDiagnostics(payload.diagnostics),
    screenshotDataUrl: sanitizeScreenshotDataUrl(payload.screenshotDataUrl),
    screenshotError: requireString(payload.screenshotError).slice(0, 500) || null
  };
}

function sanitizeIssuePayload(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Missing issue payload");
  const note = requireString(payload.note).trim();
  if (!note) throw new Error("A user note is required");
  const captures = Array.isArray(payload.captures) ? payload.captures.map(sanitizeCaptureItem) : [];
  if (captures.length === 0) throw new Error("At least one capture is required");
  return {
    note: note.slice(0, 5000),
    captures
  };
}

function legacyCaptureFromEntry(entry) {
  return {
    id: entry.id,
    type: entry.type === "region" ? "region" : "element",
    url: requireString(entry.url),
    pageTitle: requireString(entry.pageTitle),
    capturedAt: requireString(entry.capturedAt),
    rect: entry.rect || null,
    viewport: entry.viewport || null,
    element: entry.element || null,
    environment: entry.environment || null,
    diagnostics: entry.diagnostics || null,
    assetPath: entry.assetPath || null,
    screenshotError: entry.screenshotError || null
  };
}

function normalizeEntry(entry) {
  const captures = Array.isArray(entry.captures) && entry.captures.length > 0
    ? entry.captures
    : [legacyCaptureFromEntry(entry)];
  return {
    id: entry.id,
    number: entry.number,
    note: requireString(entry.note),
    capturedAt: entry.capturedAt || captures[0].capturedAt || new Date().toISOString(),
    updatedAt: entry.updatedAt || entry.capturedAt || captures[0].capturedAt || new Date().toISOString(),
    captures
  };
}

function normalizeProject(project) {
  if (!project) return null;
  return {
    ...project,
    entries: (project.entries || []).map(normalizeEntry)
  };
}

const NETWORK_DIAGNOSTICS_TTL_MS = 5 * 60 * 1000;
const NETWORK_DIAGNOSTICS_MAX_PER_TAB = 50;
const networkDiagnosticsByTab = new Map();
const networkDiagnosticsQueueByTab = new Map();

function pruneNetworkDiagnostics(list, now) {
  return list.filter((entry) => now - entry.timestamp <= NETWORK_DIAGNOSTICS_TTL_MS);
}

function networkDiagnosticsStorageKey(tabId) {
  return `networkDiagnostics:${tabId}`;
}

function sessionNetworkDiagnosticsAvailable() {
  return Boolean(browser.storage && browser.storage.session);
}

async function readNetworkDiagnosticsList(tabId) {
  if (!sessionNetworkDiagnosticsAvailable()) {
    return networkDiagnosticsByTab.get(tabId) || [];
  }
  const key = networkDiagnosticsStorageKey(tabId);
  const stored = await browser.storage.session.get(key);
  return Array.isArray(stored[key]) ? stored[key] : [];
}

async function writeNetworkDiagnosticsList(tabId, list) {
  if (!sessionNetworkDiagnosticsAvailable()) {
    if (list.length > 0) networkDiagnosticsByTab.set(tabId, list);
    else networkDiagnosticsByTab.delete(tabId);
    return;
  }
  const key = networkDiagnosticsStorageKey(tabId);
  if (list.length > 0) await browser.storage.session.set({ [key]: list });
  else await browser.storage.session.remove(key);
}

function queueNetworkDiagnosticsUpdate(tabId, update) {
  if (typeof tabId !== "number" || tabId < 0) return Promise.resolve([]);
  const previous = networkDiagnosticsQueueByTab.get(tabId) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    const now = Date.now();
    const current = pruneNetworkDiagnostics(await readNetworkDiagnosticsList(tabId), now);
    const updated = update(current.slice(), now) || [];
    const next = pruneNetworkDiagnostics(updated, now).slice(-NETWORK_DIAGNOSTICS_MAX_PER_TAB);
    await writeNetworkDiagnosticsList(tabId, next);
    return next;
  });
  const queued = task.catch(() => {});
  networkDiagnosticsQueueByTab.set(tabId, queued);
  queued.finally(() => {
    if (networkDiagnosticsQueueByTab.get(tabId) === queued) networkDiagnosticsQueueByTab.delete(tabId);
  });
  return task;
}

function recordNetworkDiagnostic(tabId, entry) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const now = Date.now();
  const diagnostic = {
    message: requireString(entry.message).slice(0, 300),
    url: AgentSnapIssues.redactUrl(requireString(entry.url)).slice(0, 2000),
    source: "",
    line: 0,
    column: 0,
    method: requireString(entry.method).slice(0, 16),
    status: Math.max(0, Math.min(999, sanitizeNumber(entry.status))),
    timestamp: now
  };
  queueNetworkDiagnosticsUpdate(tabId, (list) => {
    list.push(diagnostic);
    return list;
  }).catch((error) => {
    console.warn("AgentSnap network diagnostic could not be recorded", error && error.message ? error.message : error);
  });
}

async function clearNetworkDiagnostics(tabId) {
  try {
    await queueNetworkDiagnosticsUpdate(tabId, () => []);
  } catch (_error) {
  }
}

async function networkDiagnosticsForTab(tabId) {
  const list = await queueNetworkDiagnosticsUpdate(tabId, (current) => current);
  return { network: list };
}

if (browser.webRequest) {
  browser.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.type === "main_frame" && details.frameId === 0) {
        clearNetworkDiagnostics(details.tabId);
      }
    },
    { urls: ["<all_urls>"] }
  );
  browser.webRequest.onCompleted.addListener(
    (details) => {
      if (details.statusCode >= 400) {
        recordNetworkDiagnostic(details.tabId, {
          message: `HTTP ${details.statusCode}`,
          url: details.url,
          method: details.method,
          status: details.statusCode
        });
      }
    },
    { urls: ["<all_urls>"] }
  );
  browser.webRequest.onErrorOccurred.addListener(
    (details) => {
      if (!details.error || AgentSnapPlatform.isIgnoredWebRequestError(details.error)) return;
      recordNetworkDiagnostic(details.tabId, {
        message: `Request failed: ${details.error}`,
        url: details.url,
        method: details.method,
        status: 0
      });
    },
    { urls: ["<all_urls>"] }
  );
}

browser.tabs.onRemoved.addListener((tabId) => {
  clearNetworkDiagnostics(tabId);
});

function fallbackBrowserInfo() {
  const navigatorRef = typeof navigator !== "undefined" ? navigator : null;
  return AgentSnapPlatform.detectBrowserFromUserAgent(
    navigatorRef ? navigatorRef.userAgent : "",
    navigatorRef ? navigatorRef.userAgentData : null
  );
}

const browserInfoPromise = (async () => {
  if (browser.runtime.getBrowserInfo) {
    try {
      const info = await browser.runtime.getBrowserInfo();
      if (info) return info;
    } catch (_error) {
    }
  }
  return fallbackBrowserInfo();
})();

async function applyBrowserInfo(environment) {
  if (!environment) return environment;
  const info = await browserInfoPromise;
  if (info) {
    if (!environment.browserName) environment.browserName = requireString(info.name).slice(0, 100);
    if (!environment.browserVersion) environment.browserVersion = requireString(info.version).slice(0, 100);
  }
  return environment;
}

async function loadState() {
  const stored = await browser.storage.local.get([
    AGENTSNAP_STORAGE_KEYS.projects,
    AGENTSNAP_STORAGE_KEYS.activeProjectId
  ]);
  const projects = {};
  for (const [id, project] of Object.entries(stored[AGENTSNAP_STORAGE_KEYS.projects] || {})) {
    projects[id] = normalizeProject(project);
  }
  return {
    projects,
    activeProjectId: stored[AGENTSNAP_STORAGE_KEYS.activeProjectId] || null
  };
}

async function saveState(state) {
  await browser.storage.local.set({
    [AGENTSNAP_STORAGE_KEYS.projects]: state.projects,
    [AGENTSNAP_STORAGE_KEYS.activeProjectId]: state.activeProjectId
  });
}

function entrySummary(entry) {
  const captures = entry.captures || [];
  return {
    id: entry.id,
    number: entry.number,
    note: entry.note,
    capturedAt: entry.capturedAt,
    updatedAt: entry.updatedAt,
    captureCount: captures.length,
    captureTypes: captures.map((capture) => capture.type),
    firstUrl: captures[0] ? captures[0].url : "",
    hasScreenshots: captures.some((capture) => Boolean(capture.assetPath))
  };
}

function projectSummary(project) {
  if (!project) return null;
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    entries: (project.entries || []).map(entrySummary)
  };
}

function stateForPopup(state) {
  const projects = Object.values(state.projects)
    .map(projectSummary)
    .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  return {
    projects,
    activeProjectId: state.activeProjectId,
    activeProject: state.activeProjectId ? projectSummary(state.projects[state.activeProjectId]) : null
  };
}

async function getActiveTab() {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tabs || !tabs[0]) throw new Error("No active tab found");
  const activeTab = tabs[0];
  if (!activeTab.url || !AgentSnapPlatform.isExtensionPageUrl(activeTab.url)) return activeTab;

  const windowTabs = await browser.tabs.query({ currentWindow: true });
  const pageTab = windowTabs.find((tab) => tab.url && !AgentSnapPlatform.isExtensionPageUrl(tab.url));
  return pageTab || activeTab;
}

async function sendStartCaptureMessage(tabId, captureMode, entryId, projectId) {
  await browser.tabs.sendMessage(tabId, {
    type: "agentsnap:start-capture",
    mode: captureMode,
    entryId: entryId || null,
    projectId: projectId || null
  });
}

async function setDockHidden(hidden) {
  const value = Boolean(hidden);
  await browser.storage.local.set({ [DOCK_HIDDEN_KEY]: value });
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map(async (tab) => {
    if (!tab.id || !tab.url || !/^https?:/.test(tab.url)) return;
    try {
      await browser.tabs.sendMessage(tab.id, {
        type: "agentsnap:set-dock-visibility",
        hidden: value
      });
    } catch (_error) {
    }
  }));
  return { hidden: value };
}

async function injectContentScript(tabId) {
  if (!browser.scripting) throw new Error("Browser scripting API is unavailable");
  await browser.scripting.insertCSS({
    target: { tabId },
    files: ["content/content.css"]
  });
  await browser.scripting.executeScript({
    target: { tabId },
    files: ["content/diagnostics-page.js"],
    world: "MAIN"
  });
  await browser.scripting.executeScript({
    target: { tabId },
    files: ["content/diagnostics.js"],
    world: "ISOLATED"
  });
  await browser.scripting.executeScript({
    target: { tabId },
    files: ["shared/selectors.js", "shared/screenshot.js", "content/content.js"],
    world: "ISOLATED"
  });
}

async function startCapture(mode, entryId, projectId) {
  const tab = await getActiveTab();
  if (!tab.id) throw new Error("Active tab cannot be captured");
  const captureMode = mode === "region" ? "region" : "element";
  try {
    await sendStartCaptureMessage(tab.id, captureMode, entryId, projectId);
  } catch (firstError) {
    try {
      await injectContentScript(tab.id);
      await sendStartCaptureMessage(tab.id, captureMode, entryId, projectId);
    } catch (secondError) {
      throw new Error(`Could not start capture on this page. Reload the tab and try again; browser internal pages are not supported. (${secondError.message || firstError.message})`);
    }
  }
  return { started: true, mode: captureMode };
}

async function captureScreenshot(sender, payload) {
  if (!payload.screenshotRect || !payload.viewport) return null;
  if (!sender.tab || typeof sender.tab.windowId !== "number") {
    throw new Error("Capture did not come from a browser tab");
  }
  return browser.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" });
}

async function captureScreenshotForMessage(payload, sender) {
  const request = sanitizeScreenshotRequest(payload);
  const rawScreenshotDataUrl = await captureScreenshot(sender, request);
  if (!rawScreenshotDataUrl) throw new Error("Screenshot capture returned no image");
  return { rawScreenshotDataUrl };
}

function nextEntryNumber(entries) {
  return entries.reduce((highest, entry) => Math.max(highest, Number(entry.number) || 0), 0) + 1;
}

function makeAssetPath(entryNumber, captureIndex, note) {
  const issue = String(entryNumber).padStart(3, "0");
  const capture = String(captureIndex + 1).padStart(2, "0");
  const slug = AgentSnapMarkdown.slugify(note, "capture");
  return `assets/${issue}-${capture}-${slug}.png`;
}

function screenshotKey(captureId) {
  return `screenshot:${captureId}`;
}

function prepareCaptureForStorage(capture, entryNumber, captureIndex, note) {
  const captureId = createId("capture");
  const screenshotDataUrl = capture.screenshotDataUrl || null;
  const stored = {
    id: captureId,
    type: capture.type,
    url: capture.url,
    pageTitle: capture.pageTitle,
    capturedAt: capture.capturedAt || new Date().toISOString(),
    rect: capture.rect,
    viewport: capture.viewport,
    element: capture.element,
    environment: capture.environment,
    diagnostics: capture.diagnostics,
    assetPath: screenshotDataUrl ? makeAssetPath(entryNumber, captureIndex, note) : null,
    screenshotError: capture.screenshotError || null
  };
  return {
    capture: stored,
    screenshotDataUrl
  };
}

async function storeScreenshots(preparedCaptures) {
  const values = {};
  for (const item of preparedCaptures) {
    if (item.screenshotDataUrl) {
      values[screenshotKey(item.capture.id)] = item.screenshotDataUrl;
    }
  }
  if (Object.keys(values).length > 0) {
    await browser.storage.local.set(values);
  }
}

async function saveCapture(payload) {
  const state = await loadState();
  const project = state.activeProjectId ? state.projects[state.activeProjectId] : null;
  if (!project) throw new Error("Create or select a project before capturing");

  const issue = sanitizeIssuePayload(payload);
  await Promise.all(issue.captures.map((capture) => applyBrowserInfo(capture.environment)));
  const number = nextEntryNumber(project.entries || []);
  const prepared = issue.captures.map((capture, index) => prepareCaptureForStorage(capture, number, index, issue.note));
  const now = new Date().toISOString();
  const entry = {
    id: createId("entry"),
    number,
    note: issue.note,
    capturedAt: prepared[0].capture.capturedAt || now,
    updatedAt: now,
    captures: prepared.map((item) => item.capture)
  };

  project.entries = project.entries || [];
  project.entries.push(entry);
  project.updatedAt = now;
  state.projects[project.id] = project;
  await storeScreenshots(prepared);
  await saveState(state);
  maybeAutoSendIssue(project.id, entry.id);
  return { entry: entrySummary(entry), project: projectSummary(project) };
}

async function addCaptureToEntry(projectId, entryId, payload) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = (project.entries || []).find((item) => item.id === entryId);
  if (!entry) throw new Error("Issue not found");

  const capturePayload = sanitizeCaptureItem(payload);
  await applyBrowserInfo(capturePayload.environment);
  const prepared = prepareCaptureForStorage(capturePayload, entry.number, entry.captures.length, entry.note);
  entry.captures.push(prepared.capture);
  entry.updatedAt = new Date().toISOString();
  project.updatedAt = entry.updatedAt;
  state.projects[project.id] = project;
  await storeScreenshots([prepared]);
  await saveState(state);
  maybeAutoSendIssue(project.id, entry.id);
  return { entry: entrySummary(entry), project: projectSummary(project) };
}

async function updateEntryNote(projectId, entryId, noteValue) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = (project.entries || []).find((item) => item.id === entryId);
  if (!entry) throw new Error("Issue not found");
  const note = requireString(noteValue).trim();
  if (!note) throw new Error("A user note is required");
  entry.note = note.slice(0, 5000);
  entry.updatedAt = new Date().toISOString();
  project.updatedAt = entry.updatedAt;
  state.projects[project.id] = project;
  await saveState(state);
  return { entry: entrySummary(entry), project: projectSummary(project) };
}

async function createProject(name) {
  const state = await loadState();
  const now = new Date().toISOString();
  const trimmedName = requireString(name).trim();
  const projectName = trimmedName || `Capture ${new Date().toLocaleString()}`;
  const project = {
    id: createId("project"),
    name: projectName,
    slug: AgentSnapMarkdown.slugify(projectName, "project"),
    createdAt: now,
    updatedAt: now,
    entries: []
  };
  state.projects[project.id] = project;
  state.activeProjectId = project.id;
  await saveState(state);
  return { project: projectSummary(project) };
}

async function setActiveProject(projectId) {
  const state = await loadState();
  if (!state.projects[projectId]) throw new Error("Project not found");
  state.activeProjectId = projectId;
  state.projects[projectId].updatedAt = state.projects[projectId].updatedAt || state.projects[projectId].createdAt;
  await saveState(state);
  return { activeProject: projectSummary(state.projects[projectId]) };
}

function entryScreenshotKeys(entry) {
  return (entry.captures || []).map((capture) => screenshotKey(capture.id));
}

async function deleteEntry(projectId, entryId) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = (project.entries || []).find((item) => item.id === entryId);
  const keys = entry ? entryScreenshotKeys(entry) : [];
  project.entries = (project.entries || []).filter((item) => item.id !== entryId);
  project.updatedAt = new Date().toISOString();
  state.projects[projectId] = project;
  await saveState(state);
  if (keys.length > 0) await browser.storage.local.remove(keys);
  return { project: projectSummary(project) };
}

async function deleteProject(projectId) {
  const state = await loadState();
  if (!state.projects[projectId]) throw new Error("Project not found");
  const screenshotKeys = (state.projects[projectId].entries || []).flatMap(entryScreenshotKeys);
  delete state.projects[projectId];
  if (state.activeProjectId === projectId) {
    const remaining = Object.values(state.projects).sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
    state.activeProjectId = remaining[0] ? remaining[0].id : null;
  }
  await saveState(state);
  if (screenshotKeys.length > 0) await browser.storage.local.remove(screenshotKeys);
  return stateForPopup(state);
}

async function exportProject(projectId) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");

  const projectSlug = AgentSnapMarkdown.slugify(project.slug || project.name, "agentsnap-project");
  const rootFolder = `${projectSlug}-agent-snap`;
  const markdown = AgentSnapMarkdown.buildIssueReport(project);
  const exportedAt = new Date().toISOString();
  const files = [
    {
      name: `${rootFolder}/FIX_PROCESS.md`,
      data: AgentSnapMarkdown.buildFixProcess(project, exportedAt),
      modified: exportedAt
    },
    {
      name: `${rootFolder}/ISSUES.md`,
      data: markdown,
      modified: project.updatedAt || project.createdAt
    },
    {
      name: `${rootFolder}/issues.json`,
      data: AgentSnapIssues.serializeIssuesJson(project, exportedAt),
      modified: project.updatedAt || project.createdAt
    },
    {
      name: `${rootFolder}/AGENT_PROMPT.md`,
      data: AgentSnapMarkdown.buildAgentPrompt(project, AgentSnapIssues.SCHEMA_VERSION),
      modified: project.updatedAt || project.createdAt
    }
  ];

  const capturesWithAssets = (project.entries || []).flatMap((entry) => entry.captures || []).filter((capture) => capture.assetPath);
  const screenshotKeys = capturesWithAssets.map((capture) => screenshotKey(capture.id));
  const screenshots = screenshotKeys.length > 0 ? await browser.storage.local.get(screenshotKeys) : {};

  for (const capture of capturesWithAssets) {
    const screenshotDataUrl = screenshots[screenshotKey(capture.id)];
    if (screenshotDataUrl) {
      files.push({
        name: `${rootFolder}/${capture.assetPath}`,
        data: AgentSnapZip.dataUrlToBytes(screenshotDataUrl),
        modified: capture.capturedAt
      });
    }
  }

  const zipBlob = await AgentSnapZip.createZipBlob(files);
  const filename = `${projectSlug}-agent-snap.zip`;
  let objectUrl = null;
  let downloadUrl;
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    objectUrl = URL.createObjectURL(zipBlob);
    downloadUrl = objectUrl;
  } else if (typeof FileReader !== "undefined") {
    downloadUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not encode export zip for download"));
      reader.readAsDataURL(zipBlob);
    });
  } else {
    throw new Error("This browser cannot create a downloadable export URL");
  }
  try {
    const downloadId = await browser.downloads.download({
      url: downloadUrl,
      filename,
      saveAs: false
    });
    return { downloadId, filename };
  } finally {
    if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}

async function exportActiveProject() {
  const state = await loadState();
  if (!state.activeProjectId) throw new Error("No active project to export");
  return exportProject(state.activeProjectId);
}

async function projectMarkdownForMessage(projectId) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  return { markdown: AgentSnapMarkdown.buildIssueReport(project) };
}

async function issueMarkdownForMessage(projectId, entryId) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = (project.entries || []).find((item) => item.id === entryId);
  if (!entry) throw new Error("Issue not found");
  const singleIssueView = { ...project, entries: [entry] };
  return { markdown: AgentSnapMarkdown.buildIssueReport(singleIssueView) };
}

async function projectJsonForMessage(projectId) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  return { json: AgentSnapIssues.serializeIssuesJson(project, new Date().toISOString()) };
}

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
      [AGENT_INBOX_KEYS.autoSend]: false
    });
    return { configured: false, agentInboxAutoSend: false };
  }
  const normalizedUrl = normalizeBridgeUrl(rawUrl);
  const normalizedToken = normalizeBridgeToken(rawToken);
  await browser.storage.local.set({
    [AGENT_INBOX_KEYS.url]: normalizedUrl,
    [AGENT_INBOX_KEYS.token]: normalizedToken,
    [AGENT_INBOX_KEYS.autoSend]: autoSend
  });
  return { configured: true, agentInboxAutoSend: autoSend };
}

function agentProjectMetadata(project) {
  return {
    id: requireString(project.id),
    name: requireString(project.name),
    slug: requireString(project.slug)
  };
}

async function buildAgentInboxPayload(project, entry) {
  const scopedProject = entry ? { ...project, entries: [entry] } : project;
  const exportedAt = new Date().toISOString();
  const entries = scopedProject.entries || [];
  const files = [
    { path: "FIX_PROCESS.md", text: AgentSnapMarkdown.buildFixProcess(scopedProject, exportedAt) },
    { path: "ISSUES.md", text: AgentSnapMarkdown.buildIssueReport(scopedProject) },
    { path: "issues.json", text: AgentSnapIssues.serializeIssuesJson(scopedProject, exportedAt) },
    { path: "AGENT_PROMPT.md", text: AgentSnapMarkdown.buildAgentPrompt(scopedProject, AgentSnapIssues.SCHEMA_VERSION) }
  ];

  const capturesWithAssets = entries.flatMap((item) => item.captures || []).filter((capture) => capture.assetPath);
  const screenshotKeys = capturesWithAssets.map((capture) => screenshotKey(capture.id));
  const screenshots = screenshotKeys.length > 0 ? await browser.storage.local.get(screenshotKeys) : {};
  for (const capture of capturesWithAssets) {
    const screenshotDataUrl = screenshots[screenshotKey(capture.id)];
    if (screenshotDataUrl) files.push({ path: capture.assetPath, dataUrl: screenshotDataUrl });
  }

  const issueCount = entries.length;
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

async function postAgentPayload(settings, payload) {
  if (!settings.configured) {
    throw new Error("Configure the AgentSnap bridge URL and token before sending to an agent");
  }
  let response;
  try {
    response = await fetch(`${settings.agentInboxUrl}/v1/payloads`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${settings.agentInboxToken}`
      },
      body: JSON.stringify(payload)
    });
  } catch (_error) {
    throw new Error(`Could not reach the AgentSnap bridge at ${settings.agentInboxUrl}. Start the bridge and try again.`);
  }

  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch (_error) {
    body = {};
  }
  if (!response.ok) {
    const detail = body && body.error ? body.error : `HTTP ${response.status}`;
    throw new Error(`AgentSnap bridge rejected the payload: ${detail}`);
  }
  return body;
}

async function sendAgentPayloadForProject(projectId, entryId = null) {
  const [state, settings] = await Promise.all([loadState(), getAgentInboxSettings()]);
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = entryId ? (project.entries || []).find((item) => item.id === entryId) : null;
  if (entryId && !entry) throw new Error("Issue not found");
  const payload = await buildAgentInboxPayload(project, entry);
  const result = await postAgentPayload(settings, payload);
  return {
    eventId: result.eventId || "",
    payloadId: result.payloadId || "",
    payloadPath: result.payloadPath || "",
    filesWritten: Number(result.filesWritten) || 0,
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
    summary: payload.summary
  };
}

async function sendProjectToAgent(projectId) {
  return sendAgentPayloadForProject(projectId);
}

async function sendIssueToAgent(projectId, entryId) {
  return sendAgentPayloadForProject(projectId, entryId);
}

async function maybeAutoSendIssue(projectId, entryId) {
  try {
    const settings = await getAgentInboxSettings();
    if (!settings.agentInboxAutoSend || !settings.configured) return;
    await sendIssueToAgent(projectId, entryId);
  } catch (error) {
    console.warn("AgentSnap auto-send failed", error && error.message ? error.message : error);
  }
}

async function handleMessage(message, sender) {
  switch (message.type) {
    case "agentsnap:get-state":
      return stateForPopup(await loadState());
    case "agentsnap:create-project":
      return createProject(message.name);
    case "agentsnap:set-active-project":
      return setActiveProject(message.projectId);
    case "agentsnap:delete-entry":
      return deleteEntry(message.projectId, message.entryId);
    case "agentsnap:delete-project":
      return deleteProject(message.projectId);
    case "agentsnap:set-dock-hidden":
      return setDockHidden(message.hidden);
    case "agentsnap:start-capture":
      return startCapture(message.mode, message.entryId, message.projectId);
    case "agentsnap:capture-screenshot":
      return captureScreenshotForMessage(message.payload, sender);
    case "agentsnap:get-network-diagnostics":
      return networkDiagnosticsForTab(sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : -1);
    case "agentsnap:save-capture":
      return saveCapture(message.payload);
    case "agentsnap:add-capture":
      return addCaptureToEntry(message.projectId, message.entryId, message.payload);
    case "agentsnap:update-entry-note":
      return updateEntryNote(message.projectId, message.entryId, message.note);
    case "agentsnap:export-project":
      return exportProject(message.projectId);
    case "agentsnap:get-project-markdown":
      return projectMarkdownForMessage(message.projectId);
    case "agentsnap:get-issue-markdown":
      return issueMarkdownForMessage(message.projectId, message.entryId);
    case "agentsnap:get-project-json":
      return projectJsonForMessage(message.projectId);
    case "agentsnap:get-agent-inbox-settings":
      return getAgentInboxSettings();
    case "agentsnap:save-agent-inbox-settings":
      return saveAgentInboxSettings(message);
    case "agentsnap:send-project-to-agent":
      return sendProjectToAgent(message.projectId);
    case "agentsnap:send-issue-to-agent":
      return sendIssueToAgent(message.projectId, message.entryId);
    case "agentsnap:export-active-project":
      return exportActiveProject();
    default:
      throw new Error(`Unknown AgentSnap message type: ${message.type}`);
  }
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== "string" || !message.type.startsWith("agentsnap:")) {
    return undefined;
  }
  return handleMessage(message, sender).then(
    (data) => ({ ok: true, ...data }),
    (error) => ({ ok: false, error: error.message || String(error) })
  );
});

