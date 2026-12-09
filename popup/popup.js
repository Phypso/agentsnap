/* global browser */

const ENTRIES_PER_PAGE = 10;
const DOCK_HIDDEN_KEY = "agentsnapDockHidden";

const elements = {
  projectName: document.getElementById("project-name"),
  createProject: document.getElementById("create-project"),
  projectSelect: document.getElementById("project-select"),
  activeProjectMeta: document.getElementById("active-project-meta"),
  captureElement: document.getElementById("capture-element"),
  captureRegion: document.getElementById("capture-region"),
  toggleDock: document.getElementById("toggle-dock"),
  exportProject: document.getElementById("export-project"),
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

function armDeleteButton(button, entry, project) {
  clearDeleteConfirmation();
  confirmDeleteId = entry.id;
  button.textContent = "Confirm";
  button.classList.add("entry-delete-confirm");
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

  const textarea = document.createElement("textarea");
  textarea.className = "entry-editor-textarea";
  textarea.rows = 5;
  textarea.value = entry.note || "";

  const captureText = `${entry.captureCount || 0} capture${entry.captureCount === 1 ? "" : "s"} attached`;
  const captureSummary = document.createElement("div");
  captureSummary.className = "entry-editor-captures";
  captureSummary.textContent = captureText;

  const actions = document.createElement("div");
  actions.className = "entry-editor-actions";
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
  const cancelButton = createButton("button button-secondary entry-action", "Cancel", () => {
    editingEntryId = null;
    render();
  });
  actions.append(saveButton, cancelButton);

  const captureActions = document.createElement("div");
  captureActions.className = "entry-editor-actions entry-editor-capture-actions";
  const saveDirtyNote = async () => {
    if (textarea.value.trim() && textarea.value !== entry.note) {
      await sendMessage("agentsnap:update-entry-note", {
        projectId: project.id,
        entryId: entry.id,
        note: textarea.value
      });
    }
  };
  const addElement = createButton("button button-secondary entry-action", "Add element", async () => {
    await saveDirtyNote();
    await startCapture("element", entry.id);
  });
  const addRegion = createButton("button button-secondary entry-action", "Add region", async () => {
    await saveDirtyNote();
    await startCapture("region", entry.id);
  });
  captureActions.append(addElement, addRegion);

  container.append(title, textarea, captureSummary, actions, captureActions);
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
  const editButton = createButton("entry-edit", "Edit", () => {
    clearDeleteConfirmation();
    editingEntryId = entry.id;
    render();
  });
  const deleteButton = createButton("entry-delete", confirmDeleteId === entry.id ? "Confirm" : "Delete", () => deleteEntry(deleteButton, entry, project));
  if (confirmDeleteId === entry.id) deleteButton.classList.add("entry-delete-confirm");
  actions.append(editButton, deleteButton);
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

function render() {
  resetProjectDelete();
  renderProjects();
  const project = activeProject();
  const hasProject = Boolean(project);
  const entryTotal = project && project.entries ? project.entries.length : 0;

  elements.captureElement.disabled = !hasProject;
  elements.captureRegion.disabled = !hasProject;
  elements.exportProject.disabled = !hasProject;
  elements.deleteProject.disabled = !hasProject;

  elements.activeProjectMeta.textContent = project
    ? `${entryTotal} entries · created ${formatDate(project.createdAt)}`
    : "No project yet.";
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
  await runAction(async () => {
    await sendMessage("agentsnap:delete-project", { projectId: project.id });
    currentPage = 1;
    editingEntryId = null;
    await refreshState();
    setStatus("Project deleted.");
  });
}

function bindEvents() {
  elements.createProject.addEventListener("click", createProject);
  elements.projectName.addEventListener("keydown", (event) => {
    if (event.key === "Enter") createProject();
  });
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
  elements.toggleDock.addEventListener("click", toggleDockHidden);
  elements.exportProject.addEventListener("click", exportActiveProject);
  elements.deleteProject.addEventListener("click", deleteActiveProject);
}

bindEvents();
loadDockHidden().catch(() => updateDockToggle());
refreshState().catch((error) => setStatus(error.message || String(error), true));
