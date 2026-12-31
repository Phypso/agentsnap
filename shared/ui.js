/* global browser, AgentSnapSettings */

/* DOM helpers shared by the popup and the settings page. */
(function initAgentSnapUi(root) {
  const ICONS = {
    element: ["M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
    region: ["M4 8V5h3M10 5h4M17 5h3v3M20 11v2M20 16v3h-3M14 19h-4M7 19H4v-3M4 13v-2"],
    send: ["M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z"],
    export: ["M12 4v10m0 0 4-4m-4 4-4-4M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"],
    copy: ["M9 9h10v12H9zM5 15V3h10"],
    edit: ["M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"],
    chevron: ["m6 9 6 6 6-6"]
  };

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key.startsWith("aria-") || key.startsWith("data-") || key === "role") node.setAttribute(key, value);
      else node[key] = value;
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ICONS[name] || []) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  }

  function toggle(label, pressed, onChange) {
    const button = el("button", { class: "toggle", type: "button", "aria-pressed": String(Boolean(pressed)) }, label);
    button.addEventListener("click", () => {
      const next = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(next));
      onChange(next, button);
    });
    return button;
  }

  /* One compact row of on/off buttons for the optional evidence. */
  function evidenceChips(values, onChange) {
    const row = el("div", { class: "chips", role: "group", "aria-label": "Attach for the agent" });
    for (const kind of AgentSnapSettings.EVIDENCE_KINDS) {
      const button = toggle(AgentSnapSettings.EVIDENCE_LABELS[kind], values[kind], (next) => onChange(kind, next));
      button.dataset.kind = kind;
      row.append(button);
    }
    return row;
  }

  async function send(type, extra = {}) {
    const response = await browser.runtime.sendMessage({ type, ...extra });
    if (!response || !response.ok) {
      throw new Error(response && response.error ? response.error : "AgentSnap request failed");
    }
    return response;
  }

  /* What to show for an issue, from what the agent last reported. */
  function issueStatus(entry, agent) {
    /* A fix waiting to be checked outranks an older unanswered question. */
    const pending = (agent.requests || []).filter((item) => item.entryId === entry.id);
    const request = pending.find((item) => item.kind === "verify") || pending[0];
    if (request && request.kind === "verify") return { label: "Fixed by agent", tone: "fix", request };
    if (request) return { label: "Agent asks", tone: "ask", request };
    const reported = (agent.issues || {})[entry.id];
    const labels = {
      seen: ["Seen by agent", "work"],
      working: ["Working on it", "work"],
      fixed: ["Fixed by agent", "fix"],
      verified: ["Verified", "fix"],
      "still-broken": ["Still broken", "ask"]
    };
    if (reported && labels[reported.status]) {
      return { label: labels[reported.status][0], tone: labels[reported.status][1], message: reported.message || "" };
    }
    if (entry.sentAt) return { label: "Sent", tone: "" };
    return agent.paired ? { label: "Not sent", tone: "" } : null;
  }

  function badge(status) {
    if (!status) return null;
    return el("span", { class: `badge ${status.tone}`, title: status.message || "" }, status.label);
  }

  function firstLine(value) {
    return String(value || "").split(/\r?\n/, 1)[0].trim() || "Untitled capture";
  }

  function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }

  /* A button that asks for a second click before doing something destructive. */
  function confirmButton(label, confirmLabel, className, action) {
    let timer = null;
    const button = el("button", { class: className, type: "button" }, label);
    button.addEventListener("click", () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        delete button.dataset.armed;
        button.textContent = label;
        action();
        return;
      }
      button.textContent = confirmLabel;
      button.dataset.armed = "true";
      timer = setTimeout(() => {
        timer = null;
        delete button.dataset.armed;
        button.textContent = label;
      }, 4000);
    });
    return button;
  }

  root.AgentSnapUi = { el, icon, toggle, evidenceChips, send, issueStatus, badge, firstLine, plural, confirmButton };
})(typeof self !== "undefined" ? self : globalThis);
