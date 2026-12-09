/* global browser */

(function initAgentSnapContent() {
  if (window.__agentSnapContentLoaded) return;
  window.__agentSnapContentLoaded = true;

  const state = {
    active: false,
    mode: null,
    sessionType: "new",
    appendProjectId: null,
    appendEntryId: null,
    draftCaptures: [],
    draftNote: "",
    notePosition: null,
    noteDrag: null,
    hoverElement: null,
    selectedElement: null,
    noteOpen: false,
    preparingCapture: false,
    captureSequence: 0,
    screenshotDataUrl: null,
    screenshotError: null,
    captureViewport: null,
    draggingRegion: false,
    regionStart: null,
    pendingRect: null,
    pendingScreenshotRect: null,
    root: null,
    highlight: null,
    regionBox: null,
    banner: null,
    notePanel: null,
    toast: null
  };

  const DOCK_POSITION_KEY = "agentsnapDockPosition";
  const DOCK_HIDDEN_KEY = "agentsnapDockHidden";
  const dockState = {
    root: null,
    tooltip: null,
    activeProject: null,
    hidden: false,
    dragging: false,
    dragOffset: null,
    position: null
  };

  function createElement(tagName, className, textContent) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    if (textContent !== undefined) element.textContent = textContent;
    return element;
  }

  function round(value) {
    return Math.round(Number(value) * 100) / 100;
  }

  function plainRect(rect) {
    if (!rect) return null;
    return {
      x: round(rect.x ?? rect.left ?? 0),
      y: round(rect.y ?? rect.top ?? 0),
      width: round(rect.width),
      height: round(rect.height)
    };
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeRegion(startX, startY, endX, endY) {
    const left = clamp(Math.min(startX, endX), 0, window.innerWidth);
    const top = clamp(Math.min(startY, endY), 0, window.innerHeight);
    const right = clamp(Math.max(startX, endX), 0, window.innerWidth);
    const bottom = clamp(Math.max(startY, endY), 0, window.innerHeight);
    return {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    };
  }

  function paddedRect(rect, padding) {
    const left = clamp(rect.x - padding, 0, window.innerWidth);
    const top = clamp(rect.y - padding, 0, window.innerHeight);
    const right = clamp(rect.x + rect.width + padding, 0, window.innerWidth);
    const bottom = clamp(rect.y + rect.height + padding, 0, window.innerHeight);
    return {
      x: left,
      y: top,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top)
    };
  }

  function ensureOverlay() {
    if (state.root) return;

    const root = createElement("div", "agentsnap-root");
    root.setAttribute("data-agentsnap-ui", "true");

    const highlight = createElement("div", "agentsnap-highlight");
    const regionBox = createElement("div", "agentsnap-region-box");
    const banner = createElement("div", "agentsnap-banner");

    root.append(highlight, regionBox, banner);
    document.documentElement.appendChild(root);

    state.root = root;
    state.highlight = highlight;
    state.regionBox = regionBox;
    state.banner = banner;
  }

  function showBanner(text) {
    ensureOverlay();
    state.banner.textContent = text;
    state.banner.style.display = "block";
  }

  function hideBanner() {
    if (state.banner) state.banner.style.display = "none";
  }

  function setHighlight(rect, visible) {
    if (!state.highlight) return;
    state.highlight.style.display = visible ? "block" : "none";
    if (!visible || !rect) return;
    state.highlight.style.left = `${rect.x}px`;
    state.highlight.style.top = `${rect.y}px`;
    state.highlight.style.width = `${rect.width}px`;
    state.highlight.style.height = `${rect.height}px`;
  }

  function setRegionBox(rect, visible) {
    if (!state.regionBox) return;
    state.regionBox.style.display = visible ? "block" : "none";
    if (!visible || !rect) return;
    state.regionBox.style.left = `${rect.x}px`;
    state.regionBox.style.top = `${rect.y}px`;
    state.regionBox.style.width = `${rect.width}px`;
    state.regionBox.style.height = `${rect.height}px`;
  }

  function eventInsideAgentSnap(event) {
    return Boolean(
      event.target &&
      typeof event.target.closest === "function" &&
      event.target.closest("[data-agentsnap-ui='true']")
    );
  }

  function stopEvent(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function targetElement(event) {
    if (!event.target || event.target.nodeType !== Node.ELEMENT_NODE) return null;
    if (eventInsideAgentSnap(event)) return null;
    return event.target;
  }

  function onMouseMove(event) {
    if (!state.active || state.noteOpen || state.preparingCapture) return;

    if (state.mode === "element") {
      const element = targetElement(event);
      if (!element) return;
      state.hoverElement = element;
      const rect = element.getBoundingClientRect();
      setHighlight(plainRect(rect), true);
      return;
    }

    if (state.mode === "region" && state.draggingRegion && state.regionStart) {
      stopEvent(event);
      const rect = normalizeRegion(state.regionStart.x, state.regionStart.y, event.clientX, event.clientY);
      state.pendingRect = rect;
      state.pendingScreenshotRect = rect;
      setRegionBox(rect, true);
    }
  }

  function onMouseDown(event) {
    if (!state.active || eventInsideAgentSnap(event)) return;
    stopEvent(event);
    if (state.noteOpen || state.preparingCapture) return;

    if (state.mode === "region" && event.button === 0) {
      state.draggingRegion = true;
      state.regionStart = { x: event.clientX, y: event.clientY };
      const rect = normalizeRegion(event.clientX, event.clientY, event.clientX, event.clientY);
      state.pendingRect = rect;
      state.pendingScreenshotRect = rect;
      setRegionBox(rect, true);
    }
  }

  function onMouseUp(event) {
    if (!state.active || eventInsideAgentSnap(event)) return;
    stopEvent(event);

    if (state.mode !== "region" || !state.draggingRegion || state.noteOpen) return;
    state.draggingRegion = false;
    const rect = normalizeRegion(state.regionStart.x, state.regionStart.y, event.clientX, event.clientY);
    if (rect.width < 4 || rect.height < 4) {
      setRegionBox(null, false);
      state.pendingRect = null;
      state.pendingScreenshotRect = null;
      return;
    }
    state.pendingRect = rect;
    state.pendingScreenshotRect = rect;
    prepareSelectedCapture(rect, rect);
  }

  function onClick(event) {
    if (!state.active || eventInsideAgentSnap(event)) return;
    stopEvent(event);
    if (state.noteOpen || state.preparingCapture || state.mode !== "element") return;

    const element = targetElement(event) || state.hoverElement;
    if (!element) return;
    selectElement(element);
  }

  function onContextMenu(event) {
    if (!state.active || eventInsideAgentSnap(event)) return;
    stopEvent(event);
  }

  function onPointerEvent(event) {
    if (!state.active || eventInsideAgentSnap(event)) return;
    event.stopPropagation();
  }

  function onKeyDown(event) {
    if (!state.active) return;
    if (event.key === "Escape") {
      stopEvent(event);
      cancelCapture();
      return;
    }
    if (!eventInsideAgentSnap(event)) {
      stopEvent(event);
    }
  }

  function addListeners() {
    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("mouseup", onMouseUp, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("pointerdown", onPointerEvent, true);
    document.addEventListener("pointerup", onPointerEvent, true);
    document.addEventListener("pointercancel", onPointerEvent, true);
    document.addEventListener("keydown", onKeyDown, true);
  }

  function removeListeners() {
    document.removeEventListener("mousemove", onMouseMove, true);
    document.removeEventListener("mousedown", onMouseDown, true);
    document.removeEventListener("mouseup", onMouseUp, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("pointerdown", onPointerEvent, true);
    document.removeEventListener("pointerup", onPointerEvent, true);
    document.removeEventListener("pointercancel", onPointerEvent, true);
    document.removeEventListener("keydown", onKeyDown, true);
  }

  function startCapture(mode, options = {}) {
    cancelCapture();
    ensureOverlay();
    state.active = true;
    state.mode = mode === "region" ? "region" : "element";
    state.sessionType = options.entryId ? "append" : "new";
    state.appendProjectId = options.projectId || null;
    state.appendEntryId = options.entryId || null;
    setDockHidden(true);
    document.documentElement.classList.add("agentsnap-capturing");
    addListeners();
    showBanner(
      state.mode === "element"
        ? "AgentSnap: click the element with the issue - Esc cancels"
        : "AgentSnap: drag a rectangle around the issue - Esc cancels"
    );
  }

  function selectElement(element) {
    state.selectedElement = element;
    const rect = plainRect(element.getBoundingClientRect());
    const screenshotRect = paddedRect(rect, 10);
    state.pendingRect = rect;
    state.pendingScreenshotRect = screenshotRect;
    prepareSelectedCapture(rect, screenshotRect);
  }

  function currentViewport() {
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      devicePixelRatio: window.devicePixelRatio || 1
    };
  }

  function buildCaptureItem(rect) {
    return {
      type: state.mode,
      url: window.location.href,
      pageTitle: document.title,
      capturedAt: new Date().toISOString(),
      rect: plainRect(rect),
      viewport: state.captureViewport || currentViewport(),
      element: state.mode === "element" ? buildElementMetadata(state.selectedElement) : null,
      screenshotDataUrl: state.screenshotDataUrl,
      screenshotError: state.screenshotError
    };
  }

  async function finishAppendedCapture(capture) {
    try {
      const response = await browser.runtime.sendMessage({
        type: "agentsnap:add-capture",
        projectId: state.appendProjectId,
        entryId: state.appendEntryId,
        payload: capture
      });
      if (!response || !response.ok) {
        throw new Error(response && response.error ? response.error : "Capture could not be added");
      }
      cancelCapture();
      showPageToast(`Capture added to issue #${response.entry.number}`);
    } catch (error) {
      cancelCapture();
      showPageToast(error.message || String(error), true);
    }
  }

  async function completeSelectedCapture(rect) {
    const capture = buildCaptureItem(rect);
    if (state.sessionType === "append") {
      await finishAppendedCapture(capture);
      return;
    }
    state.draftCaptures.push(capture);
    openNotePanel(rect);
  }

  async function prepareSelectedCapture(rect, screenshotRect) {
    const sequence = state.captureSequence + 1;
    state.captureSequence = sequence;
    state.preparingCapture = true;
    state.screenshotDataUrl = null;
    state.screenshotError = null;
    state.captureViewport = currentViewport();

    setHighlight(null, false);
    setRegionBox(null, false);
    hideBanner();
    await waitForPaint();

    try {
      const response = await browser.runtime.sendMessage({
        type: "agentsnap:capture-screenshot",
        payload: {
          screenshotRect: plainRect(screenshotRect),
          viewport: state.captureViewport
        }
      });
      if (!response || !response.ok) {
        throw new Error(response && response.error ? response.error : "Screenshot capture failed");
      }
      if (sequence !== state.captureSequence || !state.active) return;
      state.screenshotDataUrl = response.screenshotDataUrl;
    } catch (error) {
      if (sequence !== state.captureSequence || !state.active) return;
      state.screenshotError = error.message || String(error);
    }

    if (sequence !== state.captureSequence || !state.active) return;
    state.preparingCapture = false;
    completeSelectedCapture(rect);
  }

  function clampNotePosition(x, y, panel) {
    const width = panel.offsetWidth || Math.min(360, window.innerWidth - 16);
    const height = panel.offsetHeight || 330;
    return {
      x: clamp(x, 8, Math.max(8, window.innerWidth - width - 8)),
      y: clamp(y, 8, Math.max(8, window.innerHeight - height - 8))
    };
  }

  function positionNotePanel(panel, rect) {
    const panelWidth = Math.min(360, window.innerWidth - 16);
    panel.style.width = `${panelWidth}px`;
    let position = state.notePosition;

    if (!position) {
      const estimatedHeight = 330;
      let left = rect.x + rect.width + 12;
      if (left + panelWidth > window.innerWidth - 8) left = rect.x - panelWidth - 12;
      if (left < 8) left = clamp(rect.x, 8, Math.max(8, window.innerWidth - panelWidth - 8));

      let top = rect.y + rect.height + 8;
      if (top + estimatedHeight > window.innerHeight - 8) top = rect.y - estimatedHeight - 8;
      if (top < 8) top = clamp(rect.y, 8, Math.max(8, window.innerHeight - estimatedHeight - 8));
      position = { x: left, y: top };
    }

    panel.style.left = `${position.x}px`;
    panel.style.top = `${position.y}px`;
    state.notePosition = position;
  }

  function beginNoteDrag(event, panel) {
    if (event.button !== 0 || event.target.closest("textarea, button, input, select")) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = panel.getBoundingClientRect();
    state.noteDrag = {
      panel,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top
    };
    document.addEventListener("pointermove", moveNoteDrag, true);
    document.addEventListener("pointerup", endNoteDrag, true);
  }

  function moveNoteDrag(event) {
    if (!state.noteDrag) return;
    event.preventDefault();
    event.stopPropagation();
    const panel = state.noteDrag.panel;
    const position = clampNotePosition(event.clientX - state.noteDrag.offsetX, event.clientY - state.noteDrag.offsetY, panel);
    panel.style.left = `${position.x}px`;
    panel.style.top = `${position.y}px`;
    state.notePosition = position;
  }

  function endNoteDrag() {
    if (!state.noteDrag) return;
    state.noteDrag = null;
    document.removeEventListener("pointermove", moveNoteDrag, true);
    document.removeEventListener("pointerup", endNoteDrag, true);
  }

  function latestCaptureContext(rect) {
    const latest = state.draftCaptures[state.draftCaptures.length - 1];
    if (!latest) {
      return state.mode === "element" && state.selectedElement
        ? elementDisplayName(state.selectedElement)
        : `${Math.round(rect.width)} x ${Math.round(rect.height)} region`;
    }
    if (latest.type === "element" && latest.element) return latest.element.displayName;
    return `${Math.round(latest.rect.width)} x ${Math.round(latest.rect.height)} region`;
  }

  function beginAdditionalCapture(mode, noteInput) {
    state.draftNote = noteInput.value;
    if (state.notePanel) state.notePanel.remove();
    state.notePanel = null;
    state.noteOpen = false;
    state.mode = mode;
    state.selectedElement = null;
    setHighlight(null, false);
    setRegionBox(null, false);
    showBanner(
      mode === "element"
        ? "AgentSnap: click another element for this issue - Esc cancels"
        : "AgentSnap: drag another region for this issue - Esc cancels"
    );
  }

  function openNotePanel(rect) {
    ensureOverlay();
    state.noteOpen = true;
    setHighlight(null, false);
    setRegionBox(null, false);
    hideBanner();

    if (state.notePanel) state.notePanel.remove();

    const panel = createElement("form", "agentsnap-note-panel");
    panel.setAttribute("data-agentsnap-ui", "true");

    const header = createElement("div", "agentsnap-note-header");
    const title = createElement("div", "agentsnap-note-title", "Describe this issue");
    const dragHint = createElement("div", "agentsnap-note-drag-hint", "drag");
    header.append(title, dragHint);
    header.addEventListener("pointerdown", (event) => beginNoteDrag(event, panel));

    const context = createElement("div", "agentsnap-note-context");
    context.textContent = latestCaptureContext(rect);

    const noteLabel = createElement("label", "agentsnap-label", "What is wrong?");
    const noteInput = createElement("textarea", "agentsnap-textarea");
    noteInput.rows = 5;
    noteInput.required = true;
    noteInput.placeholder = "Example: The submit button overlaps the total when the modal opens.";
    noteInput.value = state.draftNote;
    noteInput.addEventListener("input", () => {
      state.draftNote = noteInput.value;
    });
    noteLabel.appendChild(noteInput);

    const captureCount = state.draftCaptures.length;
    const captureRow = createElement("div", "agentsnap-capture-row");
    const captureSummary = createElement("div", "agentsnap-capture-summary", `${captureCount} capture${captureCount === 1 ? "" : "s"} attached`);
    const captureActions = createElement("div", "agentsnap-capture-actions");
    const addElementButton = createElement("button", "agentsnap-button agentsnap-button-secondary agentsnap-button-small", "+ Element");
    addElementButton.type = "button";
    addElementButton.addEventListener("click", () => beginAdditionalCapture("element", noteInput));
    const addRegionButton = createElement("button", "agentsnap-button agentsnap-button-secondary agentsnap-button-small", "+ Region");
    addRegionButton.type = "button";
    addRegionButton.addEventListener("click", () => beginAdditionalCapture("region", noteInput));
    captureActions.append(addElementButton, addRegionButton);
    captureRow.append(captureSummary, captureActions);

    const error = createElement("div", "agentsnap-error");
    error.style.display = "none";

    const actions = createElement("div", "agentsnap-actions");
    const cancelButton = createElement("button", "agentsnap-button agentsnap-button-secondary", "Cancel");
    cancelButton.type = "button";
    const saveButton = createElement("button", "agentsnap-button agentsnap-button-primary", "Save issue");
    saveButton.type = "submit";
    actions.append(cancelButton, saveButton);

    const hint = createElement("div", "agentsnap-hint", "Enter saves · Shift+Enter adds a newline · Esc cancels");

    panel.append(header, context, noteLabel, captureRow, error, actions, hint);
    positionNotePanel(panel, rect);
    state.root.appendChild(panel);
    state.notePanel = panel;

    cancelButton.addEventListener("click", () => cancelCapture());
    noteInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        panel.requestSubmit();
      }
    });
    panel.addEventListener("submit", (event) => {
      event.preventDefault();
      saveCapture({ noteInput, saveButton, error });
    });

    setTimeout(() => noteInput.focus(), 0);
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, (character) => `\\${character}`);
  }

  function attributeEscape(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  }

  function isUniqueSelector(selector) {
    try {
      return document.querySelectorAll(selector).length === 1;
    } catch (_error) {
      return false;
    }
  }

  function stableClassNames(element) {
    return String(element.getAttribute("class") || "")
      .split(/\s+/)
      .filter((className) => !className.startsWith("agentsnap-"))
      .filter((className) => className.length >= 2 && className.length <= 48)
      .slice(0, 3);
  }

  function generateCssSelector(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    const tagName = element.tagName.toLowerCase();
    const preferredAttributes = ["data-testid", "data-test", "data-cy", "data-qa", "name", "role", "aria-label"];

    if (element.id) {
      const idSelector = `#${cssEscape(element.id)}`;
      if (isUniqueSelector(idSelector)) return idSelector;
    }

    for (const attribute of preferredAttributes) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      const selector = `${tagName}[${attribute}="${attributeEscape(value)}"]`;
      if (isUniqueSelector(selector)) return selector;
    }

    const segments = [];
    let current = element;
    while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.documentElement) {
      let segment = current.tagName.toLowerCase();
      if (current.id) {
        segment += `#${cssEscape(current.id)}`;
        segments.unshift(segment);
        break;
      }

      const classes = stableClassNames(current);
      if (classes.length > 0) {
        segment += `.${classes.map(cssEscape).join(".")}`;
      }

      const parent = current.parentElement;
      if (parent) {
        const sameTagSiblings = Array.from(parent.children).filter((sibling) => sibling.tagName === current.tagName);
        if (sameTagSiblings.length > 1) {
          segment += `:nth-of-type(${sameTagSiblings.indexOf(current) + 1})`;
        }
      }

      segments.unshift(segment);
      const candidate = segments.join(" > ");
      if (isUniqueSelector(candidate)) return candidate;
      current = parent;
    }

    return segments.join(" > ");
  }

  function generateXPath(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    if (element.id) return `//*[@id="${attributeEscape(element.id)}"]`;
    const segments = [];
    let current = element;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      let index = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === current.tagName) index += 1;
        sibling = sibling.previousElementSibling;
      }
      segments.unshift(`${current.tagName.toLowerCase()}[${index}]`);
      current = current.parentElement;
    }
    return `/${segments.join("/")}`;
  }

  function truncate(value, maximum) {
    const text = String(value || "");
    if (text.length <= maximum) return text;
    return `${text.slice(0, maximum)}…`;
  }

  function normalizeWhitespace(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function elementText(element) {
    if (!element) return "";
    const controlValue = element.getAttribute("value") || element.getAttribute("placeholder") || "";
    const text = "innerText" in element ? element.innerText : element.textContent;
    return truncate(normalizeWhitespace(text || controlValue), 400);
  }

  function elementDisplayName(element) {
    if (!element) return "element";
    const tag = element.tagName.toLowerCase();
    const id = element.id ? `#${element.id}` : "";
    const classes = stableClassNames(element).slice(0, 2).map((className) => `.${className}`).join("");
    return `${tag}${id}${classes}`;
  }

  function parentPath(element) {
    const parts = [];
    let current = element ? element.parentElement : null;
    while (current && parts.length < 5) {
      parts.unshift(elementDisplayName(current));
      current = current.parentElement;
    }
    return parts.join(" > ");
  }

  function buildElementMetadata(element) {
    if (!element) return null;
    return {
      displayName: elementDisplayName(element),
      cssSelector: generateCssSelector(element),
      xpath: generateXPath(element),
      tagName: element.tagName.toLowerCase(),
      id: element.id || "",
      className: String(element.getAttribute("class") || ""),
      textSnippet: elementText(element),
      outerHtmlSnippet: truncate(element.outerHTML || "", 3000),
      parentPath: parentPath(element),
      role: element.getAttribute("role") || "",
      ariaLabel: element.getAttribute("aria-label") || "",
      testId: element.getAttribute("data-testid") || element.getAttribute("data-test") || element.getAttribute("data-cy") || "",
      name: element.getAttribute("name") || ""
    };
  }

  function collectIssuePayload(fields) {
    return {
      note: fields.noteInput.value.trim(),
      captures: state.draftCaptures
    };
  }

  function waitForPaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => setTimeout(resolve, 60));
      });
    });
  }

  function setPanelError(fields, message) {
    fields.error.textContent = message;
    fields.error.style.display = message ? "block" : "none";
  }

  async function saveCapture(fields) {
    const note = fields.noteInput.value.trim();
    if (!note) {
      setPanelError(fields, "Write a short explanation before saving.");
      fields.noteInput.focus();
      return;
    }

    fields.saveButton.disabled = true;
    fields.saveButton.textContent = "Saving…";
    setPanelError(fields, "");

    const payload = collectIssuePayload(fields);

    try {
      const response = await browser.runtime.sendMessage({
        type: "agentsnap:save-capture",
        payload
      });
      if (!response || !response.ok) {
        throw new Error(response && response.error ? response.error : "Capture could not be saved");
      }
      showSaveSuccess(response.entry.number);
    } catch (error) {
      fields.saveButton.disabled = false;
      fields.saveButton.textContent = "Save issue";
      setPanelError(fields, error.message || String(error));
    }
  }

  function showSaveSuccess(number) {
    const panel = state.notePanel;
    if (!panel) {
      cancelCapture();
      return;
    }

    panel.textContent = "";
    panel.classList.add("agentsnap-note-panel-success");
    const success = createElement("div", "agentsnap-save-success");
    const icon = createElement("div", "agentsnap-save-icon", "✓");
    const title = createElement("div", "agentsnap-save-title", `Saved issue #${number}`);
    const body = createElement("div", "agentsnap-save-body", "You can capture the next issue.");
    success.append(icon, title, body);
    panel.appendChild(success);

    setTimeout(() => {
      if (state.notePanel === panel) panel.classList.add("agentsnap-note-panel-closing");
    }, 620);
    setTimeout(() => cancelCapture(), 840);
  }

  function showToast(message) {
    if (!state.root) return;
    if (state.toast) state.toast.remove();
    const toast = createElement("div", "agentsnap-toast", message);
    state.root.appendChild(toast);
    state.toast = toast;
  }

  function cancelCapture() {
    removeListeners();
    document.documentElement.classList.remove("agentsnap-capturing");
    if (state.root) state.root.remove();
    setDockHidden(false);

    state.active = false;
    state.mode = null;
    state.sessionType = "new";
    state.appendProjectId = null;
    state.appendEntryId = null;
    state.draftCaptures = [];
    state.draftNote = "";
    state.notePosition = null;
    state.noteDrag = null;
    state.hoverElement = null;
    state.selectedElement = null;
    state.noteOpen = false;
    state.preparingCapture = false;
    state.captureSequence += 1;
    state.screenshotDataUrl = null;
    state.screenshotError = null;
    state.captureViewport = null;
    state.draggingRegion = false;
    state.regionStart = null;
    state.pendingRect = null;
    state.pendingScreenshotRect = null;
    state.root = null;
    state.highlight = null;
    state.regionBox = null;
    state.banner = null;
    state.notePanel = null;
    state.toast = null;
  }

  function svgNode(tagName, attributes) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tagName);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }

  function dockIconNode(name) {
    const svg = svgNode("svg", {
      viewBox: "0 0 24 24",
      fill: name === "grip" ? "currentColor" : "none",
      stroke: name === "grip" ? "none" : "currentColor",
      "stroke-width": "1.9",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    });
    const addPath = (d) => svg.appendChild(svgNode("path", { d }));
    const addCircle = (cx, cy, r) => svg.appendChild(svgNode("circle", { cx, cy, r }));

    if (name === "element") {
      addPath("M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5");
      addCircle("12", "12", "3");
    } else if (name === "region") {
      svg.appendChild(svgNode("rect", { x: "4", y: "5", width: "16", height: "14", rx: "2", "stroke-dasharray": "4 3" }));
      addPath("M8 9h8M8 13h5");
    } else if (name === "export") {
      addPath("M12 4v10m0 0 4-4m-4 4-4-4");
      addPath("M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2");
    } else if (name === "grip") {
      for (const cx of ["8", "14"]) {
        for (const cy of ["6", "12", "18"]) addCircle(cx, cy, "1.5");
      }
    }
    return svg;
  }

  function dockHelp(action) {
    const help = {
      element: ["Capture DOM element", "Click a page element, then explain what is wrong. AgentSnap stores its selector, XPath, DOM context, and cropped screenshot."],
      region: ["Capture region", "Drag a rectangle around a visible issue, then explain what is wrong. Useful when the problem is not one clean DOM element."],
      export: ["Export project zip", "Download a zip containing ISSUES.md and every referenced screenshot for the active project."]
    };
    return help[action];
  }

  function ensureDock() {
    if (dockState.root) return;
    const root = createElement("div", "agentsnap-dock");
    root.setAttribute("data-agentsnap-ui", "true");

    const grip = createElement("div", "agentsnap-dock-grip");
    grip.setAttribute("role", "button");
    grip.setAttribute("aria-label", "Move AgentSnap dock");
    grip.appendChild(dockIconNode("grip"));
    grip.addEventListener("pointerdown", beginDockDrag);
    root.appendChild(grip);

    for (const action of ["element", "region", "export"]) {
      const [label] = dockHelp(action);
      const button = createElement("button", "agentsnap-dock-button");
      button.type = "button";
      button.dataset.dockAction = action;
      button.setAttribute("aria-label", label);
      button.appendChild(dockIconNode(action));
      button.addEventListener("click", () => handleDockAction(action, button));
      button.addEventListener("mouseenter", () => showDockTooltip(action));
      button.addEventListener("focus", () => showDockTooltip(action));
      button.addEventListener("mouseleave", hideDockTooltip);
      button.addEventListener("blur", hideDockTooltip);
      root.appendChild(button);
    }

    const tooltip = createElement("div", "agentsnap-dock-tooltip");
    tooltip.setAttribute("role", "tooltip");
    root.appendChild(tooltip);
    document.documentElement.appendChild(root);
    dockState.root = root;
    dockState.tooltip = tooltip;
    applyDockPosition(dockState.position);
  }

  function applyDockPosition(position) {
    if (!dockState.root) return;
    const root = dockState.root;
    if (!position) {
      root.style.left = "auto";
      root.style.top = "auto";
      root.style.right = "18px";
      root.style.bottom = "18px";
      return;
    }
    root.style.right = "auto";
    root.style.bottom = "auto";
    root.style.left = `${position.x}px`;
    root.style.top = `${position.y}px`;
  }

  async function loadDockSettings() {
    try {
      const stored = await browser.storage.local.get([DOCK_POSITION_KEY, DOCK_HIDDEN_KEY]);
      dockState.position = stored[DOCK_POSITION_KEY] || null;
      dockState.hidden = Boolean(stored[DOCK_HIDDEN_KEY]);
      applyDockPosition(dockState.position);
    } catch (_error) {
      dockState.position = null;
      dockState.hidden = false;
    }
  }

  function clampDockPosition(x, y) {
    const rect = dockState.root.getBoundingClientRect();
    return {
      x: clamp(x, 8, Math.max(8, window.innerWidth - rect.width - 8)),
      y: clamp(y, 8, Math.max(8, window.innerHeight - rect.height - 8))
    };
  }

  function beginDockDrag(event) {
    if (event.button !== 0 || !dockState.root) return;
    event.preventDefault();
    event.stopPropagation();
    hideDockTooltip();
    const rect = dockState.root.getBoundingClientRect();
    dockState.dragging = true;
    dockState.dragOffset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    dockState.root.classList.add("agentsnap-dock-dragging");
    document.addEventListener("pointermove", moveDockDrag, true);
    document.addEventListener("pointerup", endDockDrag, true);
  }

  function moveDockDrag(event) {
    if (!dockState.dragging || !dockState.root) return;
    event.preventDefault();
    event.stopPropagation();
    const position = clampDockPosition(event.clientX - dockState.dragOffset.x, event.clientY - dockState.dragOffset.y);
    dockState.position = position;
    applyDockPosition(position);
  }

  function endDockDrag(event) {
    if (!dockState.dragging) return;
    event.preventDefault();
    event.stopPropagation();
    dockState.dragging = false;
    dockState.root.classList.remove("agentsnap-dock-dragging");
    document.removeEventListener("pointermove", moveDockDrag, true);
    document.removeEventListener("pointerup", endDockDrag, true);
    if (dockState.position) {
      browser.storage.local.set({ [DOCK_POSITION_KEY]: dockState.position }).catch(() => {});
    }
  }

  function positionDockTooltip() {
    const tooltip = dockState.tooltip;
    const rootRect = dockState.root.getBoundingClientRect();
    const margin = 8;
    const gap = 10;

    tooltip.style.maxHeight = "";
    tooltip.style.width = `${Math.max(180, Math.min(265, window.innerWidth - margin * 2))}px`;
    const tooltipWidth = tooltip.offsetWidth || 265;
    const tooltipHeight = tooltip.offsetHeight || 120;

    const maximumViewportX = Math.max(margin, window.innerWidth - tooltipWidth - margin);
    const viewportX = clamp(rootRect.right - tooltipWidth, margin, maximumViewportX);
    tooltip.style.right = "auto";
    tooltip.style.left = `${viewportX - rootRect.left}px`;

    const spaceAbove = rootRect.top - gap;
    const spaceBelow = window.innerHeight - rootRect.bottom - gap;
    const fitsAbove = spaceAbove >= tooltipHeight;
    const fitsBelow = spaceBelow >= tooltipHeight;
    const useBelow = fitsAbove ? false : fitsBelow ? true : spaceBelow > spaceAbove;
    const availableHeight = Math.max(56, (useBelow ? spaceBelow : spaceAbove) - margin);

    tooltip.style.maxHeight = `${availableHeight}px`;
    tooltip.classList.toggle("agentsnap-dock-tooltip-below", useBelow);
  }

  function showDockTooltip(action) {
    if (!dockState.tooltip || dockState.dragging) return;
    const [title, body] = dockHelp(action);
    dockState.tooltip.textContent = "";
    const titleElement = createElement("div", "agentsnap-dock-tooltip-title", title);
    const bodyElement = createElement("div", "agentsnap-dock-tooltip-body", body);
    dockState.tooltip.append(titleElement, bodyElement);
    positionDockTooltip();
    dockState.tooltip.classList.add("agentsnap-dock-tooltip-visible");
  }

  function hideDockTooltip() {
    if (dockState.tooltip) dockState.tooltip.classList.remove("agentsnap-dock-tooltip-visible");
  }

  function setDockHidden(hidden) {
    if (dockState.root) dockState.root.classList.toggle("agentsnap-dock-hidden", hidden);
    if (hidden) hideDockTooltip();
  }

  function showPageToast(message, isError = false) {
    document.querySelectorAll(".agentsnap-page-toast").forEach((toast) => toast.remove());
    const toast = createElement("div", `agentsnap-page-toast${isError ? " agentsnap-page-toast-error" : ""}`, message);
    toast.setAttribute("data-agentsnap-ui", "true");
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.classList.add("agentsnap-page-toast-visible"), 10);
    setTimeout(() => {
      toast.classList.remove("agentsnap-page-toast-visible");
      setTimeout(() => toast.remove(), 180);
    }, 3200);
  }

  async function exportFromDock(button) {
    button.disabled = true;
    try {
      const response = await browser.runtime.sendMessage({ type: "agentsnap:export-active-project" });
      if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Export failed");
      showPageToast(`Export started: ${response.filename}`);
    } catch (error) {
      showPageToast(error.message || String(error), true);
    } finally {
      button.disabled = false;
    }
  }

  function removeDock() {
    if (!dockState.root) return;
    dockState.root.remove();
    dockState.root = null;
    dockState.tooltip = null;
  }

  function applyDockVisibility(hidden) {
    dockState.hidden = Boolean(hidden);
    if (dockState.hidden) {
      removeDock();
      return Promise.resolve({ applied: true, hidden: true });
    }
    return refreshDockProject().then(() => ({ applied: true, hidden: false }));
  }

  function handleDockAction(action, button) {
    hideDockTooltip();
    if (action === "export") {
      exportFromDock(button);
      return;
    }
    startCapture(action);
  }

  async function refreshDockProject() {
    try {
      const response = await browser.runtime.sendMessage({ type: "agentsnap:get-state" });
      dockState.activeProject = response && response.ok ? response.activeProject : null;
    } catch (_error) {
      dockState.activeProject = null;
    }

    if (dockState.activeProject && !dockState.hidden) {
      ensureDock();
      dockState.root.classList.remove("agentsnap-dock-unavailable");
    } else if (dockState.root) {
      dockState.root.remove();
      dockState.root = null;
      dockState.tooltip = null;
    }
  }

  function initDock() {
    loadDockSettings().then(refreshDockProject).catch(() => {});
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[DOCK_POSITION_KEY] && !dockState.dragging) {
        dockState.position = changes[DOCK_POSITION_KEY].newValue || null;
        applyDockPosition(dockState.position);
      }
      if (changes[DOCK_HIDDEN_KEY]) {
        applyDockVisibility(changes[DOCK_HIDDEN_KEY].newValue);
        return;
      }
      if (changes.projects || changes.activeProjectId) refreshDockProject();
    });
  }

  initDock();

  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return undefined;
    if (message.type === "agentsnap:set-dock-visibility") {
      return applyDockVisibility(message.hidden);
    }
    if (message.type !== "agentsnap:start-capture") return undefined;
    startCapture(message.mode, {
      projectId: message.projectId,
      entryId: message.entryId
    });
    return Promise.resolve({ started: true });
  });
})();
