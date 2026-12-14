/* global browser */

const ENTRIES_PER_PAGE = 10;
const DOCK_HIDDEN_KEY = "agentsnapDockHidden";

const elements = {
  projectName: document.getElementById("project-name"),
  createProject: document.getElementById("create-project"),
  createPanel: document.getElementById("create-panel"),
  welcomeText: document.getElementById("welcome-text"),
  newProjectRow: document.getElementById("new-project-row"),
  createProjectCta: document.getElementById("create-project-cta"),
  takeTourLink: document.getElementById("take-tour-link"),
  takeTourMenu: document.getElementById("take-tour-menu"),
  overflowWrap: document.getElementById("overflow-wrap"),
  projectPanel: document.getElementById("project-panel"),
  entriesPanel: document.getElementById("entries-panel"),
  newProjectToggle: document.getElementById("new-project-toggle"),
  overflowMenuButton: document.getElementById("overflow-menu-button"),
  overflowMenu: document.getElementById("overflow-menu"),
  projectSelect: document.getElementById("project-select"),
  activeProjectMeta: document.getElementById("active-project-meta"),
  captureElement: document.getElementById("capture-element"),
  captureRegion: document.getElementById("capture-region"),
  toggleDock: document.getElementById("toggle-dock"),
  exportProject: document.getElementById("export-project"),
  copyProjectMarkdown: document.getElementById("copy-project-markdown"),
  copyProjectJson: document.getElementById("copy-project-json"),
  sendProjectAgent: document.getElementById("send-project-agent"),
  agentSettingsMenu: document.getElementById("agent-settings-menu"),
  agentSettingsPanel: document.getElementById("agent-settings-panel"),
  agentSettingsClose: document.getElementById("agent-settings-close"),
  agentInboxUrl: document.getElementById("agent-inbox-url"),
  agentInboxToken: document.getElementById("agent-inbox-token"),
  agentInboxAutoSend: document.getElementById("agent-inbox-autosend"),
  saveAgentSettings: document.getElementById("save-agent-settings"),
  deleteProject: document.getElementById("delete-project"),
  entryCount: document.getElementById("entry-count"),
  entriesEmpty: document.getElementById("entries-empty"),
  entriesList: document.getElementById("entries-list"),
  entriesPagination: document.getElementById("entries-pagination"),
  status: document.getElementById("status")
};

let popupState = {
  projects: [],
  activeProjectId: null,
  activeProject: null
};
let currentPage = 1;
let editingEntryId = null;
let confirmDeleteId = null;
let confirmDeleteTimer = null;
let projectDeleteArmed = false;
let projectDeleteTimer = null;
let dockHidden = false;
let inlineCreateVisible = false;

async function sendMessage(type, extra = {}) {
  const response = await browser.runtime.sendMessage({ type, ...extra });
  if (!response || !response.ok) {
    throw new Error(response && response.error ? response.error : "AgentSnap request failed");
  }
  return response;
}

function setStatus(message, isError = false) {
  elements.status.textContent = message || "";
  elements.status.classList.toggle("error", Boolean(isError));
}

function updateDockToggle() {
  elements.toggleDock.textContent = dockHidden ? "Show floating shortcuts" : "Hide floating shortcuts";
  elements.toggleDock.classList.toggle("dock-toggle-hidden", dockHidden);
}

async function loadDockHidden() {
  const stored = await browser.storage.local.get(DOCK_HIDDEN_KEY);
  dockHidden = Boolean(stored[DOCK_HIDDEN_KEY]);
  updateDockToggle();
}

async function toggleDockHidden() {
  dockHidden = !dockHidden;
  updateDockToggle();
  try {
    await sendMessage("agentsnap:set-dock-hidden", { hidden: dockHidden });
    setStatus(dockHidden ? "Floating shortcuts hidden." : "Floating shortcuts visible.");
  } catch (error) {
    dockHidden = !dockHidden;
    updateDockToggle();
    setStatus(error.message || String(error), true);
  }
}

function activeProject() {
  return popupState.activeProject || null;
}

function formatDate(value) {
  if (!value) return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function firstLine(value) {
  return String(value || "").split(/\r?\n/, 1)[0].trim() || "Untitled capture";
}

function createButton(className, text, onClick) {
  const button = document.createElement("button");
  button.className = className;
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function svgIconNode(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const addPath = (d) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  };
  if (name === "pencil") {
    addPath("M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L16.5 3.5Z");
  } else if (name === "copy") {
    addPath("M9 9h10v12H9z");
    addPath("M5 15V3h10");
  } else if (name === "trash") {
    addPath("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13");
  } else if (name === "check") {
    addPath("M4 12.5 9.5 18 20 6.5");
  }
  return svg;
}

function createIconButton(className, iconName, label, onClick) {
  const button = document.createElement("button");
  button.className = className;
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.appendChild(svgIconNode(iconName));
  button.addEventListener("click", onClick);
  return button;
}

function renderProjects() {
  elements.projectSelect.textContent = "";
  const projects = popupState.projects || [];

  if (projects.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No projects";
    elements.projectSelect.appendChild(option);
    elements.projectSelect.disabled = true;
    return;
  }

  elements.projectSelect.disabled = false;
  for (const project of projects) {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.name;
    elements.projectSelect.appendChild(option);
  }
  elements.projectSelect.value = popupState.activeProjectId || projects[0].id;
}

function clearDeleteConfirmation() {
  confirmDeleteId = null;
  if (confirmDeleteTimer) clearTimeout(confirmDeleteTimer);
  confirmDeleteTimer = null;
}

function setDeleteButtonArmed(button, armed) {
  button.textContent = "";
  button.appendChild(svgIconNode(armed ? "check" : "trash"));
  button.classList.toggle("entry-delete-confirm", armed);
  const label = armed ? "Click again to confirm deletion" : "Delete issue";
  button.title = label;
  button.setAttribute("aria-label", label);
}

function armDeleteButton(button, entry, project) {
  clearDeleteConfirmation();
  confirmDeleteId = entry.id;
  setDeleteButtonArmed(button, true);
  confirmDeleteTimer = setTimeout(() => {
    confirmDeleteId = null;
    render();
  }, 3000);
}

async function deleteEntry(button, entry, project) {
  if (confirmDeleteId !== entry.id) {
    armDeleteButton(button, entry, project);
    return;
  }
  clearDeleteConfirmation();
  await runAction(async () => {
    await sendMessage("agentsnap:delete-entry", { projectId: project.id, entryId: entry.id });
    if (editingEntryId === entry.id) editingEntryId = null;
    await refreshState();
    setStatus("Entry deleted.");
  });
}

function renderEditEditor(container, entry, project) {
  container.classList.add("entry-item-editing");
  container.textContent = "";

  const title = document.createElement("div");
  title.className = "entry-editor-title";
  const number = document.createElement("span");
  number.className = "entry-number";
  number.textContent = `#${entry.number}`;
  title.append(number, document.createTextNode(" Edit issue"));

  const captureRow = document.createElement("div");
  captureRow.className = "entry-editor-capture-row";
  const captureText = `${entry.captureCount || 0} capture${entry.captureCount === 1 ? "" : "s"} attached`;
  const captureSummary = document.createElement("span");
  captureSummary.className = "entry-editor-captures";
  captureSummary.textContent = captureText;
  const captureActions = document.createElement("div");
  captureActions.className = "entry-editor-capture-actions";
  const textarea = document.createElement("textarea");
  textarea.className = "entry-editor-textarea";
  textarea.rows = 5;
  textarea.value = entry.note || "";
  const saveDirtyNote = async () => {
    if (textarea.value.trim() && textarea.value !== entry.note) {
      await sendMessage("agentsnap:update-entry-note", {
        projectId: project.id,
        entryId: entry.id,
        note: textarea.value
      });
    }
  };
  const addElement = createButton("button-ghost entry-action-small", "Add element", async () => {
    await saveDirtyNote();
    await startCapture("element", entry.id);
  });
  const addRegion = createButton("button-ghost entry-action-small", "Add region", async () => {
    await saveDirtyNote();
    await startCapture("region", entry.id);
  });
  captureActions.append(addElement, addRegion);
  captureRow.append(captureSummary, captureActions);

  const actions = document.createElement("div");
  actions.className = "entry-editor-actions";
  const cancelButton = createButton("button button-secondary entry-action", "Cancel", () => {
    editingEntryId = null;
    render();
  });
  const saveButton = createButton("button button-primary entry-action", "Save note", async () => {
    await runAction(async () => {
      await sendMessage("agentsnap:update-entry-note", {
        projectId: project.id,
        entryId: entry.id,
        note: textarea.value
      });
      editingEntryId = null;
      await refreshState();
      setStatus("Issue updated.");
    });
  });
  actions.append(cancelButton, saveButton);

  container.append(title, captureRow, textarea, actions);
  setTimeout(() => textarea.focus(), 0);
}

function renderEntry(item, entry, project) {
  if (editingEntryId === entry.id) {
    renderEditEditor(item, entry, project);
    return;
  }

  const topLine = document.createElement("div");
  topLine.className = "entry-topline";

  const title = document.createElement("p");
  title.className = "entry-title";
  title.title = entry.note || "";
  const number = document.createElement("span");
  number.className = "entry-number";
  number.textContent = `#${entry.number}`;
  const note = document.createElement("span");
  note.className = "entry-note-preview";
  note.textContent = firstLine(entry.note);
  title.append(number, note);

  const actions = document.createElement("div");
  actions.className = "entry-actions";
  const editButton = createIconButton("entry-icon-button entry-edit", "pencil", "Edit issue", () => {
    clearDeleteConfirmation();
    editingEntryId = entry.id;
    render();
  });
  const copyButton = createIconButton("entry-icon-button entry-copy", "copy", "Copy issue markdown", () => copyIssueMarkdown(entry, project));
  const deleteButton = createIconButton("entry-icon-button entry-delete", "trash", "Delete issue", () => deleteEntry(deleteButton, entry, project));
  if (confirmDeleteId === entry.id) setDeleteButtonArmed(deleteButton, true);
  actions.append(editButton, copyButton, deleteButton);
  topLine.append(title, actions);

  const meta = document.createElement("div");
  meta.className = "entry-meta";
  const captureCount = entry.captureCount || 0;
  const types = [...new Set(entry.captureTypes || [])].join(" + ") || "capture";
  const screenshotText = entry.hasScreenshots ? "screenshots" : "no screenshot";
  meta.textContent = `${captureCount} capture${captureCount === 1 ? "" : "s"} · ${types} · `;
  const screenshot = document.createElement("span");
  screenshot.className = entry.hasScreenshots ? "entry-screenshot" : "entry-no-screenshot";
  screenshot.textContent = screenshotText;
  meta.append(screenshot);

  item.append(topLine, meta);
}

function renderPagination(totalEntries) {
  elements.entriesPagination.textContent = "";
  const pageCount = Math.max(1, Math.ceil(totalEntries / ENTRIES_PER_PAGE));
  if (pageCount <= 1) return;

  const newer = createButton("pagination-button", "← Newer", () => {
    currentPage -= 1;
    render();
  });
  newer.disabled = currentPage <= 1;

  const label = document.createElement("span");
  label.className = "pagination-label";
  label.textContent = `Page ${currentPage}/${pageCount}`;

  const older = createButton("pagination-button", "Older →", () => {
    currentPage += 1;
    render();
  });
  older.disabled = currentPage >= pageCount;

  elements.entriesPagination.append(newer, label, older);
}

function renderEntries(project) {
  const entries = project && project.entries ? [...project.entries].sort((a, b) => b.number - a.number) : [];
  elements.entriesList.textContent = "";
  elements.entryCount.textContent = String(entries.length);
  elements.entriesEmpty.style.display = entries.length === 0 ? "block" : "none";

  const pageCount = Math.max(1, Math.ceil(entries.length / ENTRIES_PER_PAGE));
  currentPage = Math.min(Math.max(1, currentPage), pageCount);
  const visible = entries.slice((currentPage - 1) * ENTRIES_PER_PAGE, currentPage * ENTRIES_PER_PAGE);

  for (const entry of visible) {
    const item = document.createElement("li");
    item.className = "entry-item";
    renderEntry(item, entry, project);
    elements.entriesList.appendChild(item);
  }
  renderPagination(entries.length);
}

function openOverflowMenu() {
  elements.overflowMenu.hidden = false;
  elements.overflowMenuButton.setAttribute("aria-expanded", "true");
}

function closeOverflowMenu() {
  if (elements.overflowMenu.hidden) return;
  elements.overflowMenu.hidden = true;
  elements.overflowMenuButton.setAttribute("aria-expanded", "false");
}

function render() {
  resetProjectDelete();
  renderProjects();
  const project = activeProject();
  const hasProject = Boolean(project);
  const entryTotal = project && project.entries ? project.entries.length : 0;

  elements.createPanel.hidden = hasProject && !inlineCreateVisible;
  elements.welcomeText.hidden = hasProject;
  elements.createProjectCta.hidden = hasProject || inlineCreateVisible;
  elements.newProjectRow.hidden = !inlineCreateVisible;
  elements.takeTourLink.hidden = hasProject;
  elements.overflowWrap.hidden = !hasProject;
  elements.projectPanel.hidden = !hasProject;
  elements.entriesPanel.hidden = !hasProject;
  if (!hasProject) elements.agentSettingsPanel.hidden = true;

  elements.activeProjectMeta.textContent = project
    ? `${entryTotal} entries · created ${formatDate(project.createdAt)}`
    : "";
  renderEntries(project);
}

async function refreshState() {
  const state = await sendMessage("agentsnap:get-state");
  popupState = state;
  render();
}

async function runAction(action) {
  try {
    setStatus("");
    await action();
  } catch (error) {
    setStatus(error.message || String(error), true);
  }
}

async function createProject() {
  const name = elements.projectName.value.trim();
  await runAction(async () => {
    await sendMessage("agentsnap:create-project", { name });
    elements.projectName.value = "";
    currentPage = 1;
    editingEntryId = null;
    inlineCreateVisible = false;
    await refreshState();
    setStatus("Project created and activated.");
  });
}

async function startCapture(mode, entryId = null) {
  const project = activeProject();
  if (!project) return;
  await runAction(async () => {
    await sendMessage("agentsnap:start-capture", {
      mode,
      projectId: project.id,
      entryId
    });
    window.close();
  });
}

async function exportActiveProject() {
  const project = activeProject();
  if (!project) return;
  await runAction(async () => {
    setStatus("Preparing zip export…");
    const result = await sendMessage("agentsnap:export-project", { projectId: project.id });
    setStatus(`Export started: ${result.filename}`);
  });
}

async function copyTextForAgent(text, successMessage) {
  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
    throw new Error("Clipboard access is unavailable in this popup context");
  }
  await navigator.clipboard.writeText(text);
  setStatus(successMessage);
}

async function copyProjectMarkdown() {
  const project = activeProject();
  if (!project) return;
  await runAction(async () => {
    const result = await sendMessage("agentsnap:get-project-markdown", { projectId: project.id });
    await copyTextForAgent(result.markdown, "Project markdown copied for your agent.");
  });
}

async function copyProjectJson() {
  const project = activeProject();
  if (!project) return;
  await runAction(async () => {
    const result = await sendMessage("agentsnap:get-project-json", { projectId: project.id });
    await copyTextForAgent(result.json, "issues.json copied for your agent.");
  });
}

async function copyIssueMarkdown(entry, project) {
  await runAction(async () => {
    const result = await sendMessage("agentsnap:get-issue-markdown", { projectId: project.id, entryId: entry.id });
    await copyTextForAgent(result.markdown, `Issue #${entry.number} markdown copied for your agent.`);
  });
}

async function loadAgentInboxSettings() {
  const settings = await sendMessage("agentsnap:get-agent-inbox-settings");
  elements.agentInboxUrl.value = settings.agentInboxUrl || "";
  elements.agentInboxToken.value = settings.agentInboxToken || "";
  elements.agentInboxAutoSend.checked = Boolean(settings.agentInboxAutoSend);
}

async function openAgentInboxSettings() {
  await runAction(async () => {
    await loadAgentInboxSettings();
    elements.agentSettingsPanel.hidden = false;
    elements.agentInboxUrl.focus();
  });
}

async function saveAgentInboxSettings() {
  await runAction(async () => {
    const result = await sendMessage("agentsnap:save-agent-inbox-settings", {
      agentInboxUrl: elements.agentInboxUrl.value,
      agentInboxToken: elements.agentInboxToken.value,
      agentInboxAutoSend: elements.agentInboxAutoSend.checked
    });
    setStatus(result.configured ? "Agent inbox settings saved." : "Agent inbox settings cleared.");
  });
}

async function sendProjectToAgent() {
  const project = activeProject();
  if (!project) return;
  await runAction(async () => {
    setStatus("Sending project to agent inbox…");
    const result = await sendMessage("agentsnap:send-project-to-agent", { projectId: project.id });
    const warningText = result.warnings && result.warnings.length > 0 ? " Some assets were omitted by the bridge size cap." : "";
    setStatus(`Project sent to agent inbox.${warningText}`);
  });
}

function resetProjectDelete() {
  projectDeleteArmed = false;
  if (projectDeleteTimer) clearTimeout(projectDeleteTimer);
  projectDeleteTimer = null;
  elements.deleteProject.textContent = "Delete project";
  elements.deleteProject.classList.remove("project-delete-confirm");
}

async function deleteActiveProject() {
  const project = activeProject();
  if (!project) return;
  if (!projectDeleteArmed) {
    projectDeleteArmed = true;
    elements.deleteProject.textContent = "Confirm delete";
    elements.deleteProject.classList.add("project-delete-confirm");
    projectDeleteTimer = setTimeout(resetProjectDelete, 4000);
    setStatus(`Click Confirm delete to remove "${project.name}" and all its captures.`);
    return;
  }

  resetProjectDelete();
  closeOverflowMenu();
  await runAction(async () => {
    await sendMessage("agentsnap:delete-project", { projectId: project.id });
    currentPage = 1;
    editingEntryId = null;
    await refreshState();
    setStatus("Project deleted.");
  });
}

/* External tour video hosted as a GitHub release asset. The latest-release
   URL stays stable when the MP4 asset is uploaded or replaced. */
const TOUR_VIDEO_URL = "https://github.com/Phypso/agentsnap/releases/latest/download/agentsnap-tour.mp4";

function openTour() {
  if (!TOUR_VIDEO_URL) {
    setStatus("The tour video is not available yet.");
    return;
  }
  browser.tabs.create({ url: TOUR_VIDEO_URL });
  window.close();
}

function bindEvents() {
  elements.createProject.addEventListener("click", createProject);
  elements.projectName.addEventListener("keydown", (event) => {
    if (event.key === "Enter") createProject();
    if (event.key === "Escape") {
      inlineCreateVisible = false;
      render();
    }
  });
  elements.createProjectCta.addEventListener("click", () => {
    inlineCreateVisible = true;
    render();
    elements.projectName.focus();
  });
  elements.takeTourLink.addEventListener("click", openTour);
  elements.takeTourMenu.addEventListener("click", openTour);
  elements.projectSelect.addEventListener("change", async () => {
    await runAction(async () => {
      await sendMessage("agentsnap:set-active-project", { projectId: elements.projectSelect.value });
      currentPage = 1;
      editingEntryId = null;
      await refreshState();
      setStatus("Active project changed.");
    });
  });
  elements.captureElement.addEventListener("click", () => startCapture("element"));
  elements.captureRegion.addEventListener("click", () => startCapture("region"));
  elements.newProjectToggle.addEventListener("click", () => {
    inlineCreateVisible = !inlineCreateVisible;
    render();
    if (inlineCreateVisible) elements.projectName.focus();
  });
  elements.overflowMenuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    if (elements.overflowMenu.hidden) openOverflowMenu();
    else closeOverflowMenu();
  });
  document.addEventListener("click", (event) => {
    if (!elements.overflowMenu.hidden && !event.target.closest(".overflow-wrap")) closeOverflowMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeOverflowMenu();
  });
  for (const item of elements.overflowMenu.querySelectorAll(".menu-item")) {
    if (item !== elements.deleteProject) item.addEventListener("click", closeOverflowMenu);
  }
  elements.toggleDock.addEventListener("click", toggleDockHidden);
  elements.exportProject.addEventListener("click", exportActiveProject);
  elements.copyProjectMarkdown.addEventListener("click", copyProjectMarkdown);
  elements.copyProjectJson.addEventListener("click", copyProjectJson);
  elements.sendProjectAgent.addEventListener("click", sendProjectToAgent);
  elements.agentSettingsMenu.addEventListener("click", openAgentInboxSettings);
  elements.agentSettingsClose.addEventListener("click", () => {
    elements.agentSettingsPanel.hidden = true;
  });
  elements.saveAgentSettings.addEventListener("click", saveAgentInboxSettings);
  elements.deleteProject.addEventListener("click", deleteActiveProject);
}

bindEvents();
loadDockHidden().catch(() => updateDockToggle());
refreshState().catch((error) => setStatus(error.message || String(error), true));
