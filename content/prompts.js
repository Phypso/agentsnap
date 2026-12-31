/* global browser, AgentSnapSettings, AgentSnapViewer */

/* Cards shown on the page when the agent needs something from the user. */
(function initAgentSnapPrompts(root) {
  let card = null;
  let outlined = null;
  let currentId = "";
  const dismissed = new Set();

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  async function send(type, extra) {
    const response = await browser.runtime.sendMessage({ type, ...extra });
    if (!response || !response.ok) throw new Error(response && response.error ? response.error : "AgentSnap request failed");
    return response;
  }

  function close() {
    if (card) card.remove();
    card = null;
    currentId = "";
    if (outlined) outlined.classList.remove("agentsnap-outlined");
    outlined = null;
  }

  function makeDraggable(panel) {
    let start = null;
    let offset = { x: 0, y: 0 };
    panel.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target.closest("button, textarea, input, img")) return;
      event.preventDefault();
      start = { x: event.clientX - offset.x, y: event.clientY - offset.y };
      panel.setPointerCapture(event.pointerId);
    });
    panel.addEventListener("pointermove", (event) => {
      if (!start) return;
      offset = { x: event.clientX - start.x, y: event.clientY - start.y };
      panel.style.translate = `${offset.x}px ${offset.y}px`;
    });
    panel.addEventListener("pointerup", () => { start = null; });
  }

  function findElement(selector) {
    let scope = document;
    let element = null;
    for (const part of String(selector || "").split(" >>> ")) {
      if (!scope || !part) return null;
      try {
        element = scope.querySelector(part);
      } catch (_error) {
        return null;
      }
      scope = element && element.shadowRoot;
    }
    return element;
  }

  function open(title) {
    close();
    card = node("section", "agentsnap-prompt");
    card.setAttribute("data-agentsnap-ui", "true");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", title);
    const head = node("div", "agentsnap-prompt-head");
    const grip = node("span", "agentsnap-prompt-grip", "⠿");
    grip.title = "Drag to move";
    head.append(node("h3", "", title), grip);
    card.appendChild(head);
    makeDraggable(card);
    document.documentElement.appendChild(card);
    return card;
  }

  /* Two side-by-side answers; errors are shown in the card and keep it open. */
  function actions(panel, secondary, primary) {
    const error = node("p", "agentsnap-error");
    error.style.display = "none";
    const row = node("div", "agentsnap-prompt-actions");
    for (const [spec, className] of [[secondary, "agentsnap-button-secondary"], [primary, "agentsnap-button-primary"]]) {
      const button = node("button", `agentsnap-button agentsnap-button-small ${className}`, spec.label);
      button.type = "button";
      button.dataset.answer = className === "agentsnap-button-primary" ? "primary" : "secondary";
      button.addEventListener("click", async () => {
        button.disabled = true;
        error.style.display = "none";
        try {
          await spec.run();
          dismissed.add(currentId);
          close();
        } catch (failure) {
          button.disabled = false;
          error.textContent = failure.message || String(failure);
          error.style.display = "block";
        }
      });
      row.appendChild(button);
    }
    panel.append(error, row);
  }

  function showEvidence(request) {
    const wanted = (request.evidence || []).filter((kind) => AgentSnapSettings.EVIDENCE_KINDS.includes(kind));
    const names = wanted.map((kind) => AgentSnapSettings.EVIDENCE_LABELS[kind]).join(" and ");
    const panel = open(`Agent asks for ${names || "more evidence"}`);
    currentId = request.id;
    panel.appendChild(node("p", "agentsnap-prompt-meta", `Issue #${request.issueNumber}`));
    if (request.message) panel.appendChild(node("p", "agentsnap-prompt-question", `“${request.message}”`));
    const chosen = new Set(wanted);
    const chips = node("div", "agentsnap-chips");
    for (const kind of wanted) {
      const chip = node("button", "agentsnap-chip", AgentSnapSettings.EVIDENCE_LABELS[kind]);
      chip.type = "button";
      chip.dataset.kind = kind;
      chip.setAttribute("aria-pressed", "true");
      chip.addEventListener("click", () => {
        if (chosen.has(kind)) chosen.delete(kind);
        else chosen.add(kind);
        chip.setAttribute("aria-pressed", String(chosen.has(kind)));
      });
      chips.appendChild(chip);
    }
    panel.appendChild(chips);
    actions(panel,
      { label: "Not now", run: () => send("agentsnap:agent-respond", { requestId: request.id, fields: { accepted: false } }) },
      { label: "Send and open page", run: () => send("agentsnap:send-requested-evidence", { request, kinds: [...chosen] }) });
  }

  function showQuestion(request) {
    const panel = open(`Question about issue #${request.issueNumber}`);
    currentId = request.id;
    panel.appendChild(node("p", "agentsnap-prompt-question", `“${request.message}”`));
    const answer = node("textarea", "agentsnap-textarea");
    answer.rows = 2;
    answer.placeholder = "Your answer";
    answer.setAttribute("aria-label", "Your answer");
    /* Keep page shortcuts from reacting to what is typed here. */
    for (const type of ["keydown", "keyup", "keypress"]) answer.addEventListener(type, (event) => event.stopPropagation());
    panel.appendChild(answer);
    actions(panel,
      { label: "Later", run: async () => {} },
      {
        label: "Send answer",
        run: async () => {
          if (!answer.value.trim()) throw new Error("Write an answer first");
          await send("agentsnap:agent-respond", { requestId: request.id, fields: { answer: answer.value.trim() } });
        }
      });
  }

  function showVerify(details) {
    const { request, issue, selector, before, unasked } = details;
    const panel = open(`Is issue #${issue.number} fixed?`);
    currentId = request ? request.id : `verify-${issue.number}`;
    const later = node("button", "agentsnap-prompt-close", "×");
    later.type = "button";
    later.title = "Check later";
    later.setAttribute("aria-label", "Check later");
    later.addEventListener("click", () => {
      dismissed.add(currentId);
      close();
    });
    panel.querySelector(".agentsnap-prompt-head").appendChild(later);
    panel.appendChild(node("p", "agentsnap-prompt-question", `“${issue.note.split("\n", 1)[0]}”`));
    if (request && request.message) panel.appendChild(node("p", "agentsnap-prompt-meta", request.message));
    if (before) {
      const picture = node("button", "agentsnap-prompt-before");
      picture.type = "button";
      picture.title = "Compare with the screenshot taken before";
      const image = node("img");
      image.src = before;
      image.alt = "Before";
      picture.appendChild(image);
      picture.addEventListener("click", () => AgentSnapViewer.open({ image: before, readOnly: true }));
      panel.append(picture, node("p", "agentsnap-prompt-meta", "Before · click to compare"));
    }
    outlined = findElement(selector);
    if (outlined) {
      outlined.classList.add("agentsnap-outlined");
      if (!unasked) outlined.scrollIntoView({ block: "center", inline: "nearest" });
    }
    const verdict = (value) => async () => {
      if (request) await send("agentsnap:agent-respond", { requestId: request.id, fields: { verdict: value } });
    };
    actions(panel,
      { label: "Still broken", run: verdict("still-broken") },
      { label: "Fixed", run: verdict("verified") });
  }

  root.AgentSnapPrompts = {
    close,
    showEvidence,
    showQuestion,
    showVerify,
    busy: () => Boolean(card),
    dismissed: (id) => dismissed.has(id),
    dismissCurrent() {
      if (currentId) dismissed.add(currentId);
      close();
    }
  };
})(typeof self !== "undefined" ? self : globalThis);
