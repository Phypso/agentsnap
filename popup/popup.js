/* global browser, AgentSnapSettings, AgentSnapUi */

const ENTRIES_PER_PAGE = 10;
const DOCK_HIDDEN_KEY = "agentsnapDockHidden";
const AGENT_POLL_MS = 5000;
/* External tour video hosted as a GitHub release asset. The latest-release
   URL stays stable when the MP4 asset is uploaded or replaced. */
const TOUR_VIDEO_URL = "https://github.com/Phypso/agentsnap/releases/latest/download/agentsnap-tour.mp4";

const { el, icon, send, evidenceChips, issueStatus, badge, firstLine, plural, confirmButton } = AgentSnapUi;
const byId = (id) => document.getElementById(id);

let state = { projects: [], activeProjectId: null, activeProject: null, agent: { issues: {}, requests: [] } };
let currentPage = 1;
let creating = false;
let editing = null;
let currentTab = null;

let statusTimer = null;

function showPopupStatus(message, isError) {
  byId("status").textContent = message;
  byId("status").classList.toggle("error", isError);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    byId("status").textContent = "";
  }, 5000);
}

/* Messages show as a toast on the web page. The popup only shows them itself
   where no page can, such as browser pages and the extension store. */
async function setStatus(message, isError = false) {
  showPopupStatus("", false);
  if (!message) return;
  const shown = currentTab && await browser.tabs
    .sendMessage(currentTab.id, { type: "agentsnap:toast", message, isError }, { frameId: 0 })
    .catch(() => null);
  if (!shown || !shown.shown) showPopupStatus(message, isError);
}

async function runAction(action) {
  try {
    setStatus("");
    await action();
  } catch (error) {
    setStatus(error.message || String(error), true);
  }
}

async function refreshState(url) {
  state = await send("agentsnap:get-state", url ? { url } : {});
  render();
}

function currentSite() {
  const url = (currentTab && currentTab.url) || "";
  return /^https?:/i.test(url) ? AgentSnapSettings.siteOf(url) : "";
}

function renderConnection() {
  const connection = byId("connection");
  connection.hidden = !state.agent.paired;
  connection.classList.toggle("offline", !state.agent.connected);
  connection.querySelector("span").textContent = state.agent.connected ? "Agent connected" : "Agent offline";
}

function closeMenu() {
  byId("project-menu").hidden = true;
  byId("project-dropdown").setAttribute("aria-expanded", "false");
  document.body.classList.remove("menu-open");
}

function projectDescription(project) {
  return `${project.website || "no website"} · ${plural(project.entries.length, "issue")}`;
}

function renderDropdown() {
  const project = state.activeProject;
  const button = byId("project-dropdown");
  button.textContent = "";
  button.append(el("span", {}, project ? project.name : ""), icon("chevron"));

  const menu = byId("project-menu");
  menu.textContent = "";
  for (const item of state.projects) {
    menu.append(el("button", {
      type: "button",
      role: "option",
      "aria-selected": String(item.id === state.activeProjectId),
      "data-project-id": item.id,
      onclick: () => runAction(async () => {
        closeMenu();
        await send("agentsnap:set-active-project", { projectId: item.id });
        currentPage = 1;
        editing = null;
        await refreshState();
        setStatus("Active project changed.");
      })
    }, el("b", {}, item.name), el("span", {}, projectDescription(item))));
  }
  menu.append(el("button", { type: "button", class: "all-projects", onclick: () => openSettings("projects") }, "All projects…"));
}

function render() {
  renderConnection();
  const project = state.activeProject;
  const showCreate = !project || creating;
  byId("create-panel").hidden = !showCreate;
  byId("welcome-icon").hidden = Boolean(project);
  byId("welcome-text").hidden = Boolean(project);
  byId("take-tour-link").hidden = Boolean(project);
  byId("project-panel").hidden = !project;
  byId("share-panel").hidden = !project;
  byId("entries-panel").hidden = !project;

  const link = byId("link-website");
  link.hidden = !currentSite();
  link.textContent = `Link to ${currentSite()}`;

  if (!project) return;
  renderDropdown();
  const count = plural(project.entries.length, "issue");
  byId("active-project-meta").textContent = project.website ? `Linked to ${project.website} · ${count}` : count;
  renderEntries(project);
}

function renderEntries(project) {
  const entries = [...project.entries].sort((a, b) => b.number - a.number);
  const list = byId("entries-list");
  list.textContent = "";
  byId("entry-count").textContent = String(entries.length);
  byId("entries-empty").hidden = entries.length > 0;

  const pageCount = Math.max(1, Math.ceil(entries.length / ENTRIES_PER_PAGE));
  currentPage = Math.min(Math.max(1, currentPage), pageCount);
  for (const entry of entries.slice((currentPage - 1) * ENTRIES_PER_PAGE, currentPage * ENTRIES_PER_PAGE)) {
    list.append(editing && editing.entryId === entry.id ? editor(project, entry) : row(project, entry));
  }

  const pagination = byId("entries-pagination");
  pagination.textContent = "";
  if (pageCount <= 1) return;
  const step = (label, delta, disabled) => el("button", {
    type: "button",
    class: "button button-ghost button-small",
    disabled,
    onclick: () => {
      currentPage += delta;
      render();
    }
  }, label);
  pagination.append(
    step("← Newer", -1, currentPage <= 1),
    el("span", { class: "muted" }, `Page ${currentPage}/${pageCount}`),
    step("Older →", 1, currentPage >= pageCount)
  );
}

function row(project, entry) {
  const status = issueStatus(entry, state.agent);
  const meta = el("div", { class: "entry-meta" }, badge(status), el("span", { class: "muted" }, plural(entry.captureCount, "capture")));
  if (status && status.request) {
    const verify = status.request.kind === "verify";
    meta.append(el("button", {
      type: "button",
      class: "button button-small entry-act",
      onclick: () => runAction(async () => {
        if (verify) await send("agentsnap:check-fix", { projectId: project.id, entryId: entry.id });
        else await send("agentsnap:show-agent-request", { entryId: entry.id });
        window.close();
      })
    }, verify ? "Check on page" : "Answer on page"));
  }
  return el("li", { class: "entry-item" },
    el("div", { class: "entry-title", title: entry.note },
      el("span", { class: "entry-number" }, `#${entry.number}`),
      el("span", { class: "entry-note-preview" }, firstLine(entry.note)),
      el("button", {
        type: "button",
        class: "button button-ghost button-icon button-small entry-edit",
        "aria-label": "Edit issue",
        title: "Edit issue",
        onclick: () => openEditor(project, entry)
      }, icon("edit"))),
    meta);
}

async function loadImages() {
  const current = editing;
  const result = await send("agentsnap:get-capture-images", { projectId: current.projectId, entryId: current.entryId });
  if (editing !== current) return;
  current.captures = result.captures;
  render();
}

function openEditor(project, entry) {
  editing = {
    projectId: project.id,
    entryId: entry.id,
    note: entry.note || "",
    evidence: { ...entry.evidence },
    captures: null,
    pendingMode: null
  };
  render();
  runAction(loadImages);
}

async function saveEdit() {
  if (!editing.note.trim()) throw new Error("Write a note before saving");
  await send("agentsnap:update-entry-note", {
    projectId: editing.projectId,
    entryId: editing.entryId,
    note: editing.note,
    evidence: editing.evidence
  });
}

async function addCapture(mode, url) {
  await saveEdit();
  const onPage = currentTab && AgentSnapSettings.samePage(currentTab.url, url);
  if (!onPage) {
    editing.pendingMode = mode;
    render();
    return;
  }
  await startCapture(mode, editing.entryId);
}

function thumbnails(entry) {
  const box = el("div", { class: "thumbs" });
  const captures = editing.captures || [];
  captures.forEach((capture, index) => {
    const picture = el("button", {
      type: "button",
      class: "thumb-picture",
      title: "Enlarge and draw",
      "aria-label": `Open capture ${index + 1}`,
      onclick: () => runAction(async () => {
        await saveEdit();
        await send("agentsnap:open-viewer", { projectId: editing.projectId, entryId: editing.entryId, captureId: capture.id });
        window.close();
      })
    }, capture.image ? el("img", { src: capture.image, alt: "" }) : "No image");
    const thumb = el("div", { class: "thumb" }, picture);
    if (captures.length > 1) {
      thumb.append(el("button", {
        type: "button",
        class: "thumb-remove",
        title: "Remove capture",
        "aria-label": `Remove capture ${index + 1}`,
        onclick: () => runAction(async () => {
          await send("agentsnap:delete-capture", { projectId: editing.projectId, entryId: editing.entryId, captureId: capture.id });
          await loadImages();
          await refreshState();
        })
      }, "×"));
    }
    box.append(thumb);
  });
  const url = captures[0] ? captures[0].url : entry.firstUrl;
  box.append(el("div", { class: "add-pair" }, ...["element", "region"].map((mode) => el("button", {
    type: "button",
    "data-add": mode,
    onclick: () => runAction(() => addCapture(mode, url))
  }, mode === "element" ? "+ Element" : "+ Region"))));
  return box;
}

function pageChoice() {
  const mode = editing.pendingMode;
  return el("div", { class: "page-choice" },
    el("p", {}, "You are on a different page than this issue. Where should the new capture come from?"),
    el("div", { class: "grid-2" },
      el("button", {
        type: "button",
        class: "button button-small button-primary",
        id: "capture-issue-page",
        onclick: () => runAction(async () => {
          await send("agentsnap:capture-on-issue-page", { projectId: editing.projectId, entryId: editing.entryId, mode });
          window.close();
        })
      }, "Open the issue's page"),
      el("button", {
        type: "button",
        class: "button button-small",
        id: "capture-here",
        onclick: () => runAction(() => startCapture(mode, editing.entryId))
      }, "Capture here")));
}

function editor(project, entry) {
  const textarea = el("textarea", {
    class: "entry-editor-textarea",
    rows: 4,
    value: editing.note,
    "aria-label": "Note",
    oninput: (event) => {
      editing.note = event.target.value;
    }
  });
  const item = el("li", { class: "entry-item entry-item-editing" },
    el("div", { class: "entry-title" },
      el("span", { class: "entry-number" }, `#${entry.number}`),
      el("span", { class: "entry-note-preview" }, "Edit issue"),
      el("button", {
        type: "button",
        class: "button button-ghost button-icon button-small entry-copy",
        "aria-label": "Copy issue markdown",
        title: "Copy issue markdown",
        onclick: () => runAction(async () => {
          const result = await send("agentsnap:get-issue-markdown", { projectId: project.id, entryId: entry.id });
          await navigator.clipboard.writeText(result.markdown);
          setStatus(`Issue #${entry.number} markdown copied for your agent.`);
        })
      }, icon("copy"))),
    el("span", { class: "label" }, "Captures"),
    thumbnails(entry),
    editing.pendingMode ? pageChoice() : null,
    el("span", { class: "label" }, "Note"),
    textarea,
    el("span", { class: "label" }, "Attach for the agent"),
    evidenceChips(editing.evidence, (kind, next) => {
      editing.evidence[kind] = next;
    }),
    el("p", { class: "muted entry-hint" }, "Saved when you captured, so this works from any page."),
    el("div", { class: "entry-editor-actions" },
      confirmButton("Delete issue", "Confirm delete", "button button-ghost button-small button-danger entry-delete", () => runAction(async () => {
        await send("agentsnap:delete-entry", { projectId: project.id, entryId: entry.id });
        editing = null;
        await refreshState();
        setStatus("Entry deleted.");
      })),
      el("span", { class: "grow" }),
      el("button", {
        type: "button",
        class: "button button-small button-cancel",
        onclick: () => {
          editing = null;
          render();
        }
      }, "Cancel"),
      el("button", {
        type: "button",
        class: "button button-small button-primary",
        onclick: () => runAction(async () => {
          await saveEdit();
          editing = null;
          await refreshState();
          setStatus("Issue updated.");
        })
      }, "Save")));
  return item;
}

async function startCapture(mode, entryId = null) {
  const project = state.activeProject;
  if (!project) return;
  await send("agentsnap:start-capture", { mode, projectId: project.id, entryId });
  window.close();
}

async function createProject() {
  await runAction(async () => {
    const website = currentSite() && byId("link-website").getAttribute("aria-pressed") === "true" ? currentTab.url : "";
    await send("agentsnap:create-project", { name: byId("project-name").value.trim(), website });
    byId("project-name").value = "";
    creating = false;
    editing = null;
    currentPage = 1;
    await refreshState();
    setStatus("Project created and activated.");
  });
}

async function openSettings(hash) {
  await runAction(async () => {
    await send("agentsnap:open-settings", { hash });
    window.close();
  });
}

async function loadDock() {
  const stored = await browser.storage.local.get(DOCK_HIDDEN_KEY);
  byId("toggle-dock").setAttribute("aria-pressed", String(!stored[DOCK_HIDDEN_KEY]));
}

async function toggleDock() {
  const button = byId("toggle-dock");
  const hidden = button.getAttribute("aria-pressed") === "true";
  button.setAttribute("aria-pressed", String(!hidden));
  await runAction(async () => {
    await send("agentsnap:set-dock-hidden", { hidden });
    setStatus(hidden ? "Floating shortcuts hidden." : "Floating shortcuts visible.");
  });
}

function bindEvents() {
  byId("create-project").addEventListener("click", createProject);
  byId("project-name").addEventListener("keydown", (event) => {
    if (event.key === "Enter") createProject();
    if (event.key === "Escape" && state.activeProject) {
      event.preventDefault();
      creating = false;
      render();
    }
  });
  byId("link-website").addEventListener("click", (event) => {
    const button = event.currentTarget;
    button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
  });
  byId("new-project-toggle").addEventListener("click", () => {
    creating = !creating;
    render();
    if (creating) byId("project-name").focus();
  });
  byId("project-dropdown").addEventListener("click", () => {
    const menu = byId("project-menu");
    if (!menu.hidden) return closeMenu();
    menu.hidden = false;
    byId("project-dropdown").setAttribute("aria-expanded", "true");
    document.body.classList.add("menu-open");
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".dropdown")) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !byId("project-menu").hidden) {
      event.preventDefault();
      closeMenu();
    }
  });
  byId("toggle-dock").addEventListener("click", toggleDock);
  byId("clear-overlays").addEventListener("click", () => runAction(async () => {
    await send("agentsnap:clear-overlays");
    await setStatus("Overlays cleared.");
  }));
  byId("open-settings").addEventListener("click", () => openSettings("projects"));
  byId("take-tour-link").addEventListener("click", () => {
    browser.tabs.create({ url: TOUR_VIDEO_URL });
    window.close();
  });
  byId("capture-element").prepend(icon("element"));
  byId("capture-region").prepend(icon("region"));
  byId("send-project-agent").prepend(icon("send"));
  byId("export-project").prepend(icon("export"));
  byId("copy-project-markdown").prepend(icon("copy"));
  byId("capture-element").addEventListener("click", () => runAction(() => startCapture("element")));
  byId("capture-region").addEventListener("click", () => runAction(() => startCapture("region")));
  byId("export-project").addEventListener("click", () => runAction(async () => {
    setStatus("Preparing zip export…");
    const result = await send("agentsnap:export-project", { projectId: state.activeProject.id });
    setStatus(`Export started: ${result.filename}`);
  }));
  byId("copy-project-markdown").addEventListener("click", () => runAction(async () => {
    const result = await send("agentsnap:get-project-markdown", { projectId: state.activeProject.id });
    await navigator.clipboard.writeText(result.markdown);
    setStatus("Project markdown copied for your agent.");
  }));
  byId("send-project-agent").addEventListener("click", () => runAction(async () => {
    const settings = await send("agentsnap:get-agent-inbox-settings");
    if (!settings.configured) return openSettings("agent");
    setStatus("Sending project to your agent…");
    const result = await send("agentsnap:send-project-to-agent", { projectId: state.activeProject.id });
    await refreshState();
    const omitted = result.warnings && result.warnings.length > 0 ? " Some screenshots were too large to include." : "";
    setStatus(`Project sent to your agent.${omitted}`);
  }));
}

/* Ask the bridge for news while the popup is open. */
async function pollAgent() {
  if (!state.agent.paired) return;
  const result = await send("agentsnap:agent-sync");
  if (JSON.stringify(result.agent) === JSON.stringify(state.agent)) return;
  state.agent = result.agent;
  if (editing) renderConnection();
  else render();
}

async function init() {
  bindEvents();
  [currentTab] = await browser.tabs.query({ active: true, currentWindow: true });
  await loadDock();
  await refreshState(currentTab && currentTab.url);
  await pollAgent();
  setInterval(() => pollAgent().catch(() => {}), AGENT_POLL_MS);
}

init().catch((error) => setStatus(error.message || String(error), true));
