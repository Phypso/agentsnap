/* global browser, AgentSnapSettings, AgentSnapUi, AgentSnapViewer, AgentSnapWiki */

const DOCK_HIDDEN_KEY = "agentsnapDockHidden";
const SECTIONS = ["projects", "capture", "privacy", "shortcuts", "agent", "help"];
const OVERRIDES = [["css", "CSS"], ["html", "HTML"], ["console", "Console"], ["network", "Network"], ["environment", "Environment"], ["agentMayAsk", "Agent may ask"]];
const AUTO_HIDE_LABELS = { passwords: "Passwords", emails: "Emails", cards: "Card fields", tokens: "Tokens" };

const { el, send, toggle, evidenceChips, issueStatus, badge, firstLine, plural, confirmButton } = AgentSnapUi;
const byId = (id) => document.getElementById(id);

let state = null;
/* Which project cards are open, and on which tab. */
const openCards = new Map();
let statusTimer = null;

function setStatus(message, isError = false) {
  byId("status").textContent = message || "";
  byId("status").classList.toggle("error", Boolean(isError));
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    byId("status").textContent = "";
  }, 5000);
}

async function runAction(action) {
  try {
    await action();
  } catch (error) {
    setStatus(error.message || String(error), true);
  }
}

async function refresh() {
  state = await send("agentsnap:get-state");
  if (openCards.size === 0 && state.activeProjectId) openCards.set(state.activeProjectId, "issues");
  renderProjects();
  renderCapture();
  renderAgent();
}

function showSection(name) {
  const section = SECTIONS.includes(name) ? name : "projects";
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== section;
  for (const link of document.querySelectorAll("[data-section]")) {
    if (link.dataset.section === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function segmented(value, onChange) {
  const group = el("div", { class: "segmented", role: "group" });
  for (const [label, option] of [["Global", null], ["On", true], ["Off", false]]) {
    group.append(el("button", {
      type: "button",
      "aria-pressed": String(value === option),
      onclick: () => onChange(option)
    }, label));
  }
  return group;
}

function issueList(project) {
  const list = el("div", { class: "issue-list" });
  const entries = [...project.entries].sort((a, b) => b.number - a.number);
  if (entries.length === 0) list.append(el("p", { class: "muted issue-empty" }, "No issues yet."));
  for (const entry of entries) {
    list.append(el("div", { class: "issue-row" },
      el("span", { class: "number" }, `#${entry.number}`),
      el("span", { class: "grow" }, firstLine(entry.note)),
      badge(issueStatus(entry, state.agent)),
      el("button", {
        type: "button",
        class: "button button-ghost button-small",
        disabled: !/^https?:/i.test(entry.firstUrl),
        onclick: () => browser.tabs.create({ url: entry.firstUrl })
      }, "Open")));
  }
  return list;
}

function projectSettings(project) {
  const patch = (value) => runAction(async () => {
    await send("agentsnap:update-project", { projectId: project.id, patch: value });
    await refresh();
    setStatus("Project saved.");
  });
  const website = el("input", {
    type: "text",
    class: "website",
    value: project.website,
    placeholder: "localhost:3000",
    "aria-label": "Website",
    onchange: (event) => patch({ website: event.target.value })
  });
  const overrides = el("div", { class: "overrides" });
  for (const [key, label] of OVERRIDES) {
    const value = typeof project.overrides[key] === "boolean" ? project.overrides[key] : null;
    overrides.append(el("div", { class: "option", "data-override": key }, el("b", {}, label), segmented(value, (next) => {
      const updated = { ...project.overrides };
      if (next === null) delete updated[key];
      else updated[key] = next;
      patch({ overrides: updated });
    })));
  }
  return el("div", {},
    el("div", { class: "option" }, el("div", {}, el("b", {}, "Website"), el("span", { class: "muted" }, "Selected automatically when you are on it.")), website),
    overrides,
    el("div", { class: "project-actions" },
      confirmButton("Delete project", "Confirm delete", "button button-small button-danger delete-project", () => runAction(async () => {
        await send("agentsnap:delete-project", { projectId: project.id });
        openCards.delete(project.id);
        await refresh();
        setStatus("Project deleted.");
      })),
      el("button", {
        type: "button",
        class: "button button-ghost button-small copy-json",
        onclick: () => runAction(async () => {
          const result = await send("agentsnap:get-project-json", { projectId: project.id });
          await navigator.clipboard.writeText(result.json);
          setStatus("issues.json copied for your agent.");
        })
      }, "Copy issues.json")));
}

function projectCard(project) {
  const active = project.id === state.activeProjectId;
  const tab = openCards.get(project.id);
  const flip = () => {
    if (openCards.has(project.id)) openCards.delete(project.id);
    else openCards.set(project.id, "issues");
    renderProjects();
  };
  const head = el("div", { class: "project-head" },
    el("button", { type: "button", class: "project-name", "aria-expanded": String(Boolean(tab)) }, project.name),
    el("span", { class: "muted" }, `${project.website || "no website"} · ${plural(project.entries.length, "issue")}`),
    el("span", { class: "grow" }),
    active ? el("span", { class: "badge fix" }, "Active") : el("button", {
      type: "button",
      class: "button button-small load-project",
      onclick: () => runAction(async () => {
        await send("agentsnap:set-active-project", { projectId: project.id });
        await refresh();
        setStatus(`"${project.name}" is now the active project.`);
      })
    }, "Load"),
    el("button", {
      type: "button",
      class: "button button-small export-project",
      onclick: () => runAction(async () => {
        const result = await send("agentsnap:export-project", { projectId: project.id });
        setStatus(`Export started: ${result.filename}`);
      })
    }, "Export"));
  head.addEventListener("click", (event) => {
    if (!event.target.closest("button") || event.target.closest(".project-name")) flip();
  });

  const card = el("div", { class: `card project${active ? " active" : ""}`, "data-project-id": project.id }, head);
  if (tab) {
    const tabs = el("div", { class: "tabs", role: "tablist" });
    for (const [key, label] of [["issues", "Issues"], ["settings", "Settings"]]) {
      tabs.append(el("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(tab === key),
        onclick: () => {
          openCards.set(project.id, key);
          renderProjects();
        }
      }, label));
    }
    card.append(tabs, tab === "issues" ? issueList(project) : projectSettings(project));
  }
  return card;
}

function renderProjects() {
  const container = byId("projects");
  container.textContent = "";
  if (state.projects.length === 0) container.append(el("p", { class: "muted issue-empty" }, "No projects yet."));
  for (const project of state.projects) container.append(projectCard(project));
}

async function renderCapture() {
  const container = byId("default-evidence");
  container.textContent = "";
  container.append(evidenceChips(state.settings.evidence, (kind, next) => runAction(async () => {
    await send("agentsnap:save-settings", { patch: { evidence: { [kind]: next } } });
    await refresh();
  })));

  const autoHide = byId("auto-hide");
  autoHide.textContent = "";
  for (const kind of AgentSnapSettings.AUTO_HIDE_KINDS) {
    autoHide.append(toggle(AUTO_HIDE_LABELS[kind], state.settings.autoHide[kind], (next) => runAction(async () => {
      await send("agentsnap:save-settings", { patch: { autoHide: { [kind]: next } } });
      await refresh();
    })));
  }

  byId("agent-may-ask").setAttribute("aria-pressed", String(state.settings.agentMayAsk));
  const stored = await browser.storage.local.get(DOCK_HIDDEN_KEY);
  byId("show-dock").setAttribute("aria-pressed", String(!stored[DOCK_HIDDEN_KEY]));
}

async function renderZones() {
  const { zones } = await send("agentsnap:get-zones");
  const container = byId("zones");
  container.textContent = "";
  byId("zones-empty").hidden = zones.length > 0;
  for (const zone of zones) {
    container.append(el("div", { class: "option" },
      el("div", {}, el("b", {}, zone.label ? `“${zone.label}”` : "Zone"), el("span", { class: "muted" }, `${zone.origin}${zone.path}`)),
      el("button", {
        type: "button",
        class: "button button-small button-danger",
        onclick: () => runAction(async () => {
          await send("agentsnap:remove-zone", { zoneId: zone.id });
          await renderZones();
        })
      }, "Remove")));
  }
}

async function renderShortcuts() {
  const commands = browser.commands ? await browser.commands.getAll() : [];
  const container = byId("shortcuts");
  container.textContent = "";
  for (const command of commands.filter((item) => item.name && !item.name.startsWith("_"))) {
    container.append(el("div", { class: "option" }, el("b", {}, command.description || command.name), el("code", {}, command.shortcut || "Not set")));
  }
}

async function changeShortcuts() {
  if (browser.commands && typeof browser.commands.openShortcutSettings === "function") {
    await browser.commands.openShortcutSettings();
  } else if (navigator.userAgent.includes("Firefox")) {
    setStatus("Open the Add-ons page, then the gear menu, then Manage Extension Shortcuts.");
  } else {
    await browser.tabs.create({ url: "chrome://extensions/shortcuts" });
  }
}

async function renderAgent() {
  const connection = await send("agentsnap:get-agent-inbox-settings");
  const { agent } = state;
  byId("agent-state").textContent = !agent.paired ? "Not connected" : agent.connected ? "Connected" : "Paired, agent not running";
  byId("agent-url").textContent = agent.paired ? connection.agentInboxUrl : "";
  byId("disconnect").hidden = !agent.paired;
  byId("agent-dot").className = `dot${!agent.paired ? "" : agent.connected ? " on" : " waiting"}`;
  byId("agent-setup").hidden = agent.paired;
  byId("auto-send").setAttribute("aria-pressed", String(connection.agentInboxAutoSend));
  if (!byId("agent-inbox-url").value) byId("agent-inbox-url").value = connection.agentInboxUrl || "";
  if (!byId("agent-inbox-token").value) byId("agent-inbox-token").value = connection.agentInboxToken || "";
}

async function createProject() {
  await runAction(async () => {
    const result = await send("agentsnap:create-project", {
      name: byId("new-project-name").value,
      website: byId("new-project-website").value
    });
    byId("new-project-name").value = "";
    byId("new-project-website").value = "";
    byId("new-project-row").hidden = true;
    openCards.set(result.project.id, "issues");
    await refresh();
  });
}

function pairingBusy(busy) {
  const button = byId("pair");
  button.disabled = busy;
  button.textContent = busy ? "Pairing…" : "Pair";
  button.classList.toggle("busy", busy);
  byId("pair-code").readOnly = busy;
}

async function pair() {
  if (byId("pair").disabled) return;
  pairingBusy(true);
  await runAction(async () => {
    await send("agentsnap:pair-agent", { code: byId("pair-code").value });
    byId("pair-code").value = "";
    byId("agent-inbox-url").value = "";
    byId("agent-inbox-token").value = "";
    await refresh();
    setStatus("Agent paired.");
  });
  pairingBusy(false);
}

/* Fallback viewer, used when the current tab cannot show it on the page. */
async function openViewerFromHash(parts) {
  const [projectId, entryId, captureId] = parts;
  const { captures } = await send("agentsnap:get-capture-images", { projectId, entryId });
  const capture = captures.find((item) => item.id === captureId);
  if (!capture || !capture.clean) return;
  const result = await AgentSnapViewer.open({ image: capture.clean, strokes: capture.strokes });
  if (result) {
    await send("agentsnap:save-annotation", { projectId, entryId, captureId, ...result });
    setStatus("Screenshot saved.");
  }
}

function route() {
  const [section, ...rest] = location.hash.slice(1).split("/");
  showSection(section === "view" ? "projects" : section);
  if (section === "view") runAction(() => openViewerFromHash(rest));
  if (section === "help") AgentSnapWiki.show(rest[0], rest[1]);
}

function bind() {
  window.addEventListener("hashchange", route);
  byId("new-project").addEventListener("click", () => {
    byId("new-project-row").hidden = !byId("new-project-row").hidden;
    byId("new-project-name").focus();
  });
  byId("create-project").addEventListener("click", createProject);
  byId("new-project-name").addEventListener("keydown", (event) => {
    if (event.key === "Enter") createProject();
  });
  byId("show-dock").addEventListener("click", () => runAction(async () => {
    const hidden = byId("show-dock").getAttribute("aria-pressed") === "true";
    await send("agentsnap:set-dock-hidden", { hidden });
    byId("show-dock").setAttribute("aria-pressed", String(!hidden));
  }));
  byId("auto-send").addEventListener("click", () => runAction(async () => {
    const next = byId("auto-send").getAttribute("aria-pressed") !== "true";
    await send("agentsnap:set-auto-send", { value: next });
    byId("auto-send").setAttribute("aria-pressed", String(next));
  }));
  byId("agent-may-ask").addEventListener("click", () => runAction(async () => {
    await send("agentsnap:save-settings", { patch: { agentMayAsk: !state.settings.agentMayAsk } });
    await refresh();
  }));
  byId("change-shortcuts").addEventListener("click", () => runAction(changeShortcuts));
  byId("copy-command").addEventListener("click", () => runAction(async () => {
    await navigator.clipboard.writeText(byId("install-command").textContent);
    setStatus("Command copied.");
  }));
  byId("pair").addEventListener("click", pair);
  byId("pair-code").addEventListener("keydown", (event) => {
    if (event.key === "Enter") pair();
  });
  byId("disconnect").addEventListener("click", () => runAction(async () => {
    await send("agentsnap:disconnect-agent");
    byId("agent-inbox-url").value = "";
    byId("agent-inbox-token").value = "";
    await refresh();
  }));
  byId("save-agent-settings").addEventListener("click", () => runAction(async () => {
    const result = await send("agentsnap:save-agent-inbox-settings", {
      agentInboxUrl: byId("agent-inbox-url").value,
      agentInboxToken: byId("agent-inbox-token").value,
      agentInboxAutoSend: byId("auto-send").getAttribute("aria-pressed") === "true"
    });
    await send("agentsnap:agent-sync", { force: true });
    await refresh();
    setStatus(result.configured ? "Connection saved." : "Connection cleared.");
  }));
}

async function init() {
  bind();
  await refresh();
  await renderZones();
  await renderShortcuts();
  route();
  const poll = async () => {
    const result = await send("agentsnap:agent-sync");
    if (JSON.stringify(result.agent) === JSON.stringify(state.agent)) return;
    /* A redraw would cancel "Confirm delete" or drop what is being typed; try again next time. */
    if (document.querySelector("[data-armed], input.website:focus")) return;
    state.agent = result.agent;
    renderProjects();
    await renderAgent();
  };
  await poll();
  setInterval(() => poll().catch(() => {}), 5000);
}

init().catch((error) => setStatus(error.message || String(error), true));
