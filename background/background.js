/* global browser, AgentSnapMarkdown, AgentSnapZip, Image */

const AGENTSNAP_STORAGE_KEYS = {
  projects: "projects",
  activeProjectId: "activeProjectId"
};
const DOCK_HIDDEN_KEY = "agentsnapDockHidden";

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
    name: requireString(element.name).slice(0, 200)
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
  if (!activeTab.url || !activeTab.url.startsWith("moz-extension://")) return activeTab;

  const windowTabs = await browser.tabs.query({ currentWindow: true });
  const pageTab = windowTabs.find((tab) => tab.url && !tab.url.startsWith("moz-extension://"));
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
  if (!browser.scripting) throw new Error("Firefox scripting API is unavailable");
  await browser.scripting.insertCSS({
    target: { tabId },
    files: ["content/content.css"]
  });
  await browser.scripting.executeScript({
    target: { tabId },
    files: ["content/content.js"]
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
      throw new Error(`Could not start capture on this page. Reload the tab and try again; Firefox internal pages are not supported. (${secondError.message || firstError.message})`);
    }
  }
  return { started: true, mode: captureMode };
}

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not decode captured screenshot"));
    image.src = dataUrl;
  });
}

function cropBounds(rect, viewport, imageWidth, imageHeight) {
  const scaleX = imageWidth / Math.max(1, viewport.width);
  const scaleY = imageHeight / Math.max(1, viewport.height);
  const startX = Math.max(0, Math.floor(rect.x * scaleX));
  const startY = Math.max(0, Math.floor(rect.y * scaleY));
  const endX = Math.min(imageWidth, Math.ceil((rect.x + rect.width) * scaleX));
  const endY = Math.min(imageHeight, Math.ceil((rect.y + rect.height) * scaleY));
  const width = endX - startX;
  const height = endY - startY;
  if (width < 1 || height < 1) throw new Error("Capture rectangle is outside the visible viewport");
  return { x: startX, y: startY, width, height };
}

async function cropScreenshot(dataUrl, rect, viewport) {
  const image = await loadImageFromDataUrl(dataUrl);
  const crop = cropBounds(rect, viewport, image.naturalWidth || image.width, image.naturalHeight || image.height);
  const canvas = document.createElement("canvas");
  canvas.width = crop.width;
  canvas.height = crop.height;
  const context = canvas.getContext("2d");
  context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return canvas.toDataURL("image/png");
}

async function captureScreenshot(sender, payload) {
  if (!payload.screenshotRect || !payload.viewport) return null;
  if (!sender.tab || typeof sender.tab.windowId !== "number") {
    throw new Error("Capture did not come from a browser tab");
  }
  const dataUrl = await browser.tabs.captureVisibleTab(sender.tab.windowId, { format: "png" });
  return cropScreenshot(dataUrl, payload.screenshotRect, payload.viewport);
}

async function captureScreenshotForMessage(payload, sender) {
  const request = sanitizeScreenshotRequest(payload);
  const screenshotDataUrl = await captureScreenshot(sender, request);
  if (!screenshotDataUrl) throw new Error("Screenshot capture returned no image");
  return { screenshotDataUrl };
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
  return { entry: entrySummary(entry), project: projectSummary(project) };
}

async function addCaptureToEntry(projectId, entryId, payload) {
  const state = await loadState();
  const project = state.projects[projectId];
  if (!project) throw new Error("Project not found");
  const entry = (project.entries || []).find((item) => item.id === entryId);
  if (!entry) throw new Error("Issue not found");

  const capturePayload = sanitizeCaptureItem(payload);
  const prepared = prepareCaptureForStorage(capturePayload, entry.number, entry.captures.length, entry.note);
  entry.captures.push(prepared.capture);
  entry.updatedAt = new Date().toISOString();
  project.updatedAt = entry.updatedAt;
  state.projects[project.id] = project;
  await storeScreenshots([prepared]);
  await saveState(state);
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
  const files = [
    {
      name: `${rootFolder}/ISSUES.md`,
      data: markdown,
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
  const objectUrl = URL.createObjectURL(zipBlob);
  const filename = `${projectSlug}-agent-snap.zip`;
  try {
    const downloadId = await browser.downloads.download({
      url: objectUrl,
      filename,
      saveAs: false
    });
    return { downloadId, filename };
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}

async function exportActiveProject() {
  const state = await loadState();
  if (!state.activeProjectId) throw new Error("No active project to export");
  return exportProject(state.activeProjectId);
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
    case "agentsnap:save-capture":
      return saveCapture(message.payload);
    case "agentsnap:add-capture":
      return addCaptureToEntry(message.projectId, message.entryId, message.payload);
    case "agentsnap:update-entry-note":
      return updateEntryNote(message.projectId, message.entryId, message.note);
    case "agentsnap:export-project":
      return exportProject(message.projectId);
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
