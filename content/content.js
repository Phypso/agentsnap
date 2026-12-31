/* global browser, AgentSnapSelectors, AgentSnapScreenshot, AgentSnapSettings, AgentSnapRedact, AgentSnapViewer, AgentSnapCovers, AgentSnapPrompts */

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
    evidence: null,
    evidenceChosen: false,
    hidden: null,
    screenshotDataUrl: null,
    screenshotError: null,
    captureViewport: null,
    networkDiagnostics: null,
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
  const ZONES_KEY = "agentsnapZones";
  const AGENT_POLL_MS = 8000;
  const zoneState = { active: false, start: null };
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
    state.banner.classList.remove("agentsnap-banner-bottom");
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

  function eventPath(event) {
    if (typeof event.composedPath === "function") {
      const path = event.composedPath();
      if (Array.isArray(path) && path.length > 0) return path;
    }
    return event.target ? [event.target] : [];
  }

  function eventInsideAgentSnap(event) {
    if (eventPath(event).some((node) => node && node.nodeType === Node.ELEMENT_NODE && typeof node.closest === "function" && node.closest("[data-agentsnap-ui='true']"))) {
      return true;
    }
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
    const path = eventPath(event);
    for (const node of path) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.closest && node.closest("[data-agentsnap-ui='true']")) return null;
      return node;
    }
    return null;
  }

  function avoidBannerOverlap(event) {
    if (!state.banner || state.banner.style.display !== "block") return;
    const rect = state.banner.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const margin = 80;
    const near = event.clientX >= rect.left - margin &&
      event.clientX <= rect.right + margin &&
      event.clientY >= rect.top - margin &&
      event.clientY <= rect.bottom + margin;
    if (!near) return;
    const atBottom = state.banner.classList.contains("agentsnap-banner-bottom");
    const flippedTop = atBottom ? 14 : window.innerHeight - 58;
    const flippedNear = event.clientY >= flippedTop - margin &&
      event.clientY <= flippedTop + rect.height + margin;
    if (flippedNear) return;
    state.banner.classList.toggle("agentsnap-banner-bottom", !atBottom);
  }

  function onMouseMove(event) {
    if (!state.active || state.noteOpen || state.preparingCapture) return;

    avoidBannerOverlap(event);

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
    AgentSnapPrompts.close();
    stopZonePick();
    ensureOverlay();
    state.active = true;
    state.mode = mode === "region" ? "region" : "element";
    state.sessionType = options.entryId ? "append" : "new";
    state.appendProjectId = options.projectId || null;
    state.appendEntryId = options.entryId || null;
    setDockHidden(true);
    AgentSnapCovers.showAuto(true);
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

  function buildEnvironment() {
    let timezone = "";
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch (_error) {
    }
    let colorScheme = "";
    try {
      if (window.matchMedia("(prefers-color-scheme: dark)").matches) colorScheme = "dark";
      else if (window.matchMedia("(prefers-color-scheme: light)").matches) colorScheme = "light";
    } catch (_error) {
    }
    const languages = Array.isArray(navigator.languages) ? navigator.languages.slice(0, 8) : [];
    return {
      userAgent: String(navigator.userAgent || "").slice(0, 500),
      platform: String((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "").slice(0, 200),
      language: String(navigator.language || "").slice(0, 50),
      languages: languages.map((item) => String(item).slice(0, 50)),
      timezone: String(timezone).slice(0, 100),
      prefersColorScheme: colorScheme,
      online: navigator.onLine !== false,
      viewport: state.captureViewport || currentViewport(),
      capturedAt: new Date().toISOString()
    };
  }

  function collectRuntimeDiagnostics() {
    const collector = window.__agentSnapDiagnostics;
    if (!collector || typeof collector.collect !== "function") return null;
    try {
      return collector.collect();
    } catch (_error) {
      return null;
    }
  }

  function buildDiagnostics() {
    const runtime = collectRuntimeDiagnostics() || {};
    return {
      errors: Array.isArray(runtime.errors) ? runtime.errors : [],
      rejections: Array.isArray(runtime.rejections) ? runtime.rejections : [],
      consoleErrors: Array.isArray(runtime.consoleErrors) ? runtime.consoleErrors : [],
      consoleWarnings: Array.isArray(runtime.consoleWarnings) ? runtime.consoleWarnings : [],
      resourceErrors: Array.isArray(runtime.resourceErrors) ? runtime.resourceErrors : [],
      network: Array.isArray(state.networkDiagnostics) ? state.networkDiagnostics : []
    };
  }

  function buildCaptureItem(rect) {
    const capture = {
      type: state.mode,
      url: window.location.href,
      pageTitle: document.title,
      capturedAt: new Date().toISOString(),
      rect: plainRect(rect),
      viewport: state.captureViewport || currentViewport(),
      element: state.mode === "element" ? buildElementMetadata(state.selectedElement) : null,
      environment: buildEnvironment(),
      diagnostics: buildDiagnostics()
    };
    const secrets = state.hidden ? state.hidden.secrets : new Set();
    const autoHide = state.hidden ? state.hidden.autoHide : {};
    /* Addresses keep long hashes, or the page could not be opened again. */
    capture.url = AgentSnapRedact.redactText(capture.url, { emails: autoHide.emails }, secrets);
    for (const key of ["pageTitle", "element", "diagnostics"]) {
      capture[key] = AgentSnapRedact.redactValue(capture[key], autoHide, secrets);
    }
    capture.screenshotDataUrl = state.screenshotDataUrl;
    capture.screenshotError = state.screenshotError;
    return capture;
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
    await loadEvidenceDefaults();
    if (state.active) openNotePanel(rect);
  }

  async function prepareSelectedCapture(rect, screenshotRect) {
    const sequence = state.captureSequence + 1;
    state.captureSequence = sequence;
    state.preparingCapture = true;
    state.screenshotDataUrl = null;
    state.screenshotError = null;
    state.captureViewport = currentViewport();
    state.networkDiagnostics = [];

    setHighlight(null, false);
    setRegionBox(null, false);
    hideBanner();
    state.hidden = null;
    try {
      const settings = await browser.runtime.sendMessage({ type: "agentsnap:get-settings" });
      const autoHide = settings && settings.ok ? settings.settings.autoHide : { passwords: true, emails: true, cards: true, tokens: true };
      state.hidden = { ...AgentSnapCovers.snapshot(), autoHide };
    } catch (error) {
      state.screenshotError = error.message || String(error);
    }
    AgentSnapCovers.setCaptureHidden(true);
    await waitForPaint();

    browser.runtime.sendMessage({ type: "agentsnap:get-network-diagnostics" }).then((response) => {
      if (response && response.ok && Array.isArray(response.network) && sequence === state.captureSequence) {
        state.networkDiagnostics = response.network;
      }
    }).catch(() => {});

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
      if (!response.rawScreenshotDataUrl) {
        throw new Error("Screenshot capture returned no image");
      }
      if (sequence !== state.captureSequence || !state.active) return;
      if (!state.hidden) throw new Error("Screenshot skipped: sensitive content could not be checked");
      const cropped = await AgentSnapScreenshot.cropScreenshotDataUrl(
        response.rawScreenshotDataUrl,
        plainRect(screenshotRect),
        state.captureViewport
      );
      state.screenshotDataUrl = await AgentSnapCovers.paint(cropped, plainRect(screenshotRect), state.hidden.boxes);
      if (sequence !== state.captureSequence || !state.active) return;
    } catch (error) {
      if (sequence !== state.captureSequence || !state.active) return;
      state.screenshotError = error.message || String(error);
    }

    AgentSnapCovers.setCaptureHidden(false);
    if (sequence !== state.captureSequence || !state.active) return;
    state.preparingCapture = false;
    completeSelectedCapture(rect);
  }

  function clampNotePosition(x, y, panel) {
    const width = panel.offsetWidth || Math.min(360, window.innerWidth - 16);
    const height = panel.offsetHeight || 340;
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
      const estimatedHeight = 340;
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

  async function loadEvidenceDefaults() {
    if (state.evidenceChosen) return;
    try {
      const response = await browser.runtime.sendMessage({ type: "agentsnap:get-state" });
      state.evidence = AgentSnapSettings.projectEvidence(response.settings, response.activeProject);
    } catch (_error) {
      state.evidence = AgentSnapSettings.projectEvidence(null, null);
    }
  }

  function beginAdditionalCapture(mode) {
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

  async function annotateDraft(capture, refresh) {
    const result = await AgentSnapViewer.open({ image: capture.screenshotDataUrl, strokes: capture.strokes });
    if (!result) return;
    capture.strokes = result.strokes;
    capture.annotatedDataUrl = result.annotated;
    if (result.clean) capture.screenshotDataUrl = result.clean;
    refresh();
  }

  function thumbnailRow(refresh) {
    const box = createElement("div", "agentsnap-thumbs");
    state.draftCaptures.forEach((capture, index) => {
      const picture = createElement("button", "agentsnap-thumb-picture");
      picture.type = "button";
      picture.title = "Enlarge and draw";
      picture.setAttribute("aria-label", `Open capture ${index + 1}`);
      const image = capture.annotatedDataUrl || capture.screenshotDataUrl;
      if (image) {
        const preview = createElement("img");
        preview.src = image;
        preview.alt = "";
        picture.appendChild(preview);
        picture.addEventListener("click", () => annotateDraft(capture, refresh));
      } else {
        picture.textContent = "No image";
        picture.title = capture.screenshotError || "No screenshot";
      }
      const remove = createElement("button", "agentsnap-thumb-remove", "×");
      remove.type = "button";
      remove.title = "Remove capture";
      remove.setAttribute("aria-label", `Remove capture ${index + 1}`);
      remove.addEventListener("click", () => {
        state.draftCaptures.splice(index, 1);
        refresh();
      });
      const thumb = createElement("div", "agentsnap-thumb");
      thumb.append(picture, remove);
      box.appendChild(thumb);
    });
    const pair = createElement("div", "agentsnap-add-pair");
    for (const [mode, label] of [["element", "+ Element"], ["region", "+ Region"]]) {
      const button = createElement("button", "", label);
      button.type = "button";
      button.dataset.add = mode;
      button.addEventListener("click", () => beginAdditionalCapture(mode));
      pair.appendChild(button);
    }
    box.appendChild(pair);
    return box;
  }

  function draftChips() {
    const row = createElement("div", "agentsnap-chips");
    for (const kind of AgentSnapSettings.EVIDENCE_KINDS) {
      const chip = createElement("button", "agentsnap-chip", AgentSnapSettings.EVIDENCE_LABELS[kind]);
      chip.type = "button";
      chip.dataset.kind = kind;
      chip.setAttribute("aria-pressed", String(Boolean(state.evidence[kind])));
      chip.addEventListener("click", () => {
        state.evidence[kind] = !state.evidence[kind];
        state.evidenceChosen = true;
        chip.setAttribute("aria-pressed", String(state.evidence[kind]));
      });
      row.appendChild(chip);
    }
    return row;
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
    const dragHint = createElement("div", "agentsnap-note-drag-hint");
    dragHint.appendChild(dockIconNode("grip"));
    dragHint.title = "Drag to move";
    dragHint.setAttribute("aria-label", "Drag to move");
    header.append(title, dragHint);
    header.addEventListener("pointerdown", (event) => beginNoteDrag(event, panel));

    const noteInput = createElement("textarea", "agentsnap-textarea");
    noteInput.rows = 3;
    noteInput.required = true;
    noteInput.setAttribute("aria-label", "What is wrong?");
    noteInput.placeholder = "Example: The submit button overlaps the total when the modal opens.";
    noteInput.value = state.draftNote;
    noteInput.addEventListener("input", () => {
      state.draftNote = noteInput.value;
    });

    const error = createElement("div", "agentsnap-error");
    error.style.display = "none";

    const hiddenCount = createElement("span", "agentsnap-hidden-count");
    const updateHiddenCount = () => {
      const count = AgentSnapCovers.count();
      hiddenCount.textContent = count ? `${count} field${count === 1 ? "" : "s"} hidden` : "";
    };
    updateHiddenCount();

    const cancelButton = createElement("button", "agentsnap-button agentsnap-button-secondary agentsnap-button-small", "Cancel");
    cancelButton.type = "button";
    const saveButton = createElement("button", "agentsnap-button agentsnap-button-primary agentsnap-button-small", "Save issue");
    saveButton.type = "submit";
    const footer = createElement("div", "agentsnap-note-footer");
    footer.append(hiddenCount, cancelButton, saveButton);

    const slot = createElement("div");
    const refresh = () => {
      slot.textContent = "";
      slot.append(thumbnailRow(refresh));
      saveButton.disabled = state.draftCaptures.length === 0;
    };
    refresh();

    panel.append(
      header,
      slot,
      createElement("span", "agentsnap-label", "What is wrong?"),
      noteInput,
      createElement("span", "agentsnap-label", "Attach for the agent"),
      draftChips(),
      error,
      footer
    );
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
      if (saveButton.disabled) return;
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

  function isUniqueSelectorIn(selector, root) {
    try {
      return (root || document).querySelectorAll(selector).length === 1;
    } catch (_error) {
      return false;
    }
  }

  function stableClassNames(element) {
    return AgentSnapSelectors.stableClassNames(element.getAttribute("class") || "");
  }

  function useableId(element) {
    return element.id && !AgentSnapSelectors.isGeneratedId(element.id) ? element.id : "";
  }

  function localCssSelector(element, root) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    const queryRoot = root || document;
    const tagName = element.tagName.toLowerCase();
    const preferredAttributes = ["data-testid", "data-test", "data-cy", "data-qa", "aria-label", "name", "role"];

    const elementId = useableId(element);
    if (elementId) {
      const idSelector = `#${cssEscape(elementId)}`;
      if (isUniqueSelectorIn(idSelector, queryRoot)) return idSelector;
    }

    for (const attribute of preferredAttributes) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      const selector = `${tagName}[${attribute}="${attributeEscape(value)}"]`;
      if (isUniqueSelectorIn(selector, queryRoot)) return selector;
    }

    const segments = [];
    let current = element;
    while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.documentElement) {
      let segment = current.tagName.toLowerCase();
      const currentId = useableId(current);
      if (currentId) {
        segment += `#${cssEscape(currentId)}`;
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
      if (isUniqueSelectorIn(candidate, queryRoot)) return candidate;
      current = parent;
    }

    return segments.join(" > ");
  }

  function generateCssSelector(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    const root = typeof element.getRootNode === "function" ? element.getRootNode() : document;
    const inner = localCssSelector(element, root);
    if (root && typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
      const hostSelector = generateCssSelector(root.host);
      return hostSelector ? `${hostSelector} >>> ${inner}` : `>>> ${inner}`;
    }
    return inner;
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

  function shadowHostOf(node) {
    if (!node || typeof node.getRootNode !== "function") return null;
    const root = node.getRootNode();
    if (root && typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) return root.host;
    return null;
  }

  function parentOrHost(element) {
    if (!element) return null;
    if (element.parentElement) return element.parentElement;
    return shadowHostOf(element);
  }

  function parentPath(element) {
    const parts = [];
    let current = element;
    let hopped = false;
    while (current && parts.length < 5) {
      let next = current.parentElement;
      if (!next) {
        next = shadowHostOf(current);
        hopped = Boolean(next);
      } else {
        hopped = false;
      }
      if (!next) break;
      parts.unshift(elementDisplayName(next) + (hopped ? " [shadow host]" : ""));
      current = next;
    }
    return parts.join(" > ");
  }

  const COMPUTED_STYLE_PROPERTIES = [
    "display", "position", "box-sizing",
    "width", "height", "min-width", "min-height", "max-width", "max-height",
    "margin", "padding",
    "border", "border-radius", "box-shadow",
    "color", "background-color",
    "font-family", "font-size", "font-weight", "line-height", "letter-spacing",
    "overflow", "overflow-x", "overflow-y",
    "flex", "flex-direction", "flex-wrap", "gap", "align-items", "justify-content",
    "grid-template-columns", "grid-template-rows", "grid-gap",
    "transform", "opacity", "visibility", "z-index"
  ];

  function collectComputedStyle(element) {
    if (!element) return null;
    let styles;
    try {
      styles = window.getComputedStyle(element);
    } catch (_error) {
      return null;
    }
    if (!styles) return null;
    const output = {};
    for (const property of COMPUTED_STYLE_PROPERTIES) {
      const value = styles.getPropertyValue(property);
      if (typeof value === "string" && value) output[property] = value.slice(0, 500);
    }
    return output;
  }

  function round2(value) {
    return Math.round(Number(value) * 100) / 100;
  }

  function scrollInfoOf(element) {
    return {
      scrollTop: round2(element.scrollTop),
      scrollLeft: round2(element.scrollLeft),
      scrollHeight: round2(element.scrollHeight),
      scrollWidth: round2(element.scrollWidth),
      clientHeight: round2(element.clientHeight),
      clientWidth: round2(element.clientWidth)
    };
  }

  function isScrollable(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
    if (element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1) return false;
    let styles;
    try {
      styles = window.getComputedStyle(element);
    } catch (_error) {
      return false;
    }
    return /(auto|scroll|overlay)/.test(`${styles.overflowY} ${styles.overflowX}`);
  }

  function nearestScrollableAncestor(element) {
    let current = parentOrHost(element);
    let depth = 0;
    while (current && depth < 15) {
      if (isScrollable(current)) {
        return {
          selector: truncate(generateCssSelector(current), 600),
          ...scrollInfoOf(current)
        };
      }
      current = parentOrHost(current);
      depth += 1;
    }
    return null;
  }

  function visibilityContext(element, rect) {
    const viewport = currentViewport();
    let hiddenByStyle = false;
    try {
      const styles = window.getComputedStyle(element);
      hiddenByStyle = styles.display === "none" || styles.visibility === "hidden" || styles.visibility === "collapse";
    } catch (_error) {
    }
    const state = hiddenByStyle ? "hidden" : AgentSnapSelectors.visibilityState(rect, viewport);
    const ratio = hiddenByStyle ? 0 : AgentSnapSelectors.intersectionRatio(rect, viewport);
    const intersection = hiddenByStyle ? null : AgentSnapSelectors.intersectionRect(rect, viewport);
    const documentElement = document.documentElement;
    return {
      state,
      intersectionRatio: round2(ratio),
      intersectionRect: intersection,
      documentScroll: {
        x: round2(window.scrollX),
        y: round2(window.scrollY),
        width: round2(documentElement ? documentElement.scrollWidth : 0),
        height: round2(documentElement ? documentElement.scrollHeight : 0)
      },
      elementScroll: isScrollable(element) ? scrollInfoOf(element) : null,
      scrollableAncestor: nearestScrollableAncestor(element)
    };
  }

  function buildElementMetadata(element) {
    if (!element) return null;
    const rect = plainRect(element.getBoundingClientRect());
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
      name: element.getAttribute("name") || "",
      frameUrl: element.tagName === "IFRAME" ? truncate(element.src || element.getAttribute("src") || "", 2000) : "",
      computedStyle: collectComputedStyle(element),
      visibility: visibilityContext(element, rect)
    };
  }

  function collectIssuePayload(fields) {
    return {
      note: fields.noteInput.value.trim(),
      evidence: state.evidence,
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
    AgentSnapViewer.close();
    AgentSnapCovers.showAuto(false);
    AgentSnapCovers.setCaptureHidden(false);

    state.evidence = null;
    state.evidenceChosen = false;
    state.hidden = null;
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
    state.networkDiagnostics = null;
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
    } else if (name === "zone") {
      addPath("M3 3l18 18M10.6 6.2A9 9 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.6 3M6.5 7.6C4.3 9.2 3 12 3 12s4 6 9 6a9 9 0 0 0 3.5-.7");
    } else if (name === "close") {
      addPath("M6 6l12 12M18 6 6 18");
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
      zone: ["Hide a zone", "Drag over anything private. It stays covered in every capture on this site until you remove it."],
      export: ["Export project zip", "Download a zip containing ISSUES.md and every referenced screenshot for the active project."],
      close: ["Close", "Closes these buttons. Turn them back on from the AgentSnap popup."]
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

    for (const action of ["element", "region", "zone", "export", "close"]) {
      if (action === "close") root.appendChild(createElement("span", "agentsnap-dock-separator"));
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

  async function closeDock() {
    try {
      await browser.runtime.sendMessage({ type: "agentsnap:set-dock-hidden", hidden: true });
      applyDockVisibility(true);
      showPageToast("Dock closed. Turn it back on from the AgentSnap popup.");
    } catch (error) {
      showPageToast(error.message || String(error), true);
    }
  }

  /* Clicking the dock on a linked website selects that website's project. */
  function followSite() {
    return browser.runtime.sendMessage({ type: "agentsnap:get-state", url: window.location.href }).catch(() => {});
  }

  function handleDockAction(action, button) {
    hideDockTooltip();
    if (action === "close") {
      closeDock();
      return;
    }
    if (action === "zone") {
      if (zoneState.active) stopZonePick();
      else startZonePick();
      return;
    }
    followSite().then(() => {
      if (action === "export") exportFromDock(button);
      else startCapture(action);
    });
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
      if (changes[ZONES_KEY] || changes.agentsnapSettings) AgentSnapCovers.load().catch(() => {});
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

  function markZoneButton(pressed) {
    const button = dockState.root && dockState.root.querySelector("[data-dock-action='zone']");
    if (button) button.setAttribute("aria-pressed", String(pressed));
  }

  function zoneRect(event) {
    return normalizeRegion(zoneState.start.x, zoneState.start.y, event.clientX, event.clientY);
  }

  function onZoneEvent(event) {
    if (event.type === "keydown") {
      if (event.key !== "Escape") return;
      stopEvent(event);
      stopZonePick();
      return;
    }
    if (eventInsideAgentSnap(event)) return;
    stopEvent(event);
    if (event.type === "mousedown" && event.button === 0) {
      zoneState.start = { x: event.clientX, y: event.clientY };
    } else if (event.type === "mousemove" && zoneState.start) {
      setRegionBox(zoneRect(event), true);
    } else if (event.type === "mouseup" && zoneState.start) {
      const rect = zoneRect(event);
      zoneState.start = null;
      setRegionBox(null, false);
      if (rect.width < 4 || rect.height < 4) return;
      browser.runtime.sendMessage({ type: "agentsnap:add-zone", zone: AgentSnapCovers.describeZone(rect) })
        .then((response) => {
          if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Zone not saved");
          return AgentSnapCovers.load();
        })
        .catch((error) => showPageToast(error.message || String(error), true));
    }
  }

  const ZONE_EVENTS = ["mousedown", "mousemove", "mouseup", "click", "keydown"];

  function startZonePick() {
    if (state.active) cancelCapture();
    ensureOverlay();
    zoneState.active = true;
    document.documentElement.classList.add("agentsnap-capturing");
    for (const type of ZONE_EVENTS) document.addEventListener(type, onZoneEvent, true);
    showBanner("Drag over what to hide · Esc when done");
    markZoneButton(true);
  }

  function stopZonePick() {
    if (!zoneState.active) return;
    zoneState.active = false;
    zoneState.start = null;
    document.documentElement.classList.remove("agentsnap-capturing");
    for (const type of ZONE_EVENTS) document.removeEventListener(type, onZoneEvent, true);
    hideBanner();
    setRegionBox(null, false);
    markZoneButton(false);
  }

  function showRequest(request, project) {
    if (request.kind === "evidence") {
      AgentSnapPrompts.showEvidence(request);
    } else if (request.kind === "question") {
      AgentSnapPrompts.showQuestion(request);
    }
  }

  /* While the page is visible, show what the agent is waiting on for this site. */
  async function pollAgent() {
    if (document.visibilityState !== "visible" || window !== window.top) return;
    if (state.active || zoneState.active || AgentSnapPrompts.busy()) return;
    const sync = await browser.runtime.sendMessage({ type: "agentsnap:agent-sync" });
    if (!sync || !sync.ok || sync.agent.requests.length === 0) return;
    const stored = await browser.runtime.sendMessage({ type: "agentsnap:get-state" });
    if (!stored || !stored.ok) return;
    for (const request of sync.agent.requests) {
      if (AgentSnapPrompts.dismissed(request.id)) continue;
      const project = stored.projects.find((item) => item.id === request.projectId);
      const entry = project && project.entries.find((item) => item.id === request.entryId);
      if (!entry) continue;
      const here = AgentSnapSettings.samePage(entry.firstUrl, window.location.href) ||
        (project.website && project.website === AgentSnapSettings.siteOf(window.location.href));
      if (request.kind === "verify") {
        /* Judging a fix only makes sense on the page the issue was taken from. */
        if (!AgentSnapSettings.samePage(entry.firstUrl, window.location.href)) continue;
        const details = await browser.runtime.sendMessage({ type: "agentsnap:get-verify-details", projectId: project.id, entryId: entry.id });
        if (!details || !details.ok || state.active || zoneState.active || AgentSnapPrompts.busy()) return;
        AgentSnapPrompts.showVerify({ ...details, request, unasked: true });
        return;
      }
      if (!here) continue;
      showRequest(request, project);
      return;
    }
  }

  async function showSavedCapture(message) {
    const response = await browser.runtime.sendMessage({
      type: "agentsnap:get-capture-images",
      projectId: message.projectId,
      entryId: message.entryId
    });
    if (!response || !response.ok) throw new Error(response && response.error ? response.error : "Capture not found");
    const capture = response.captures.find((item) => item.id === message.captureId);
    if (!capture || !capture.clean) throw new Error("This capture has no screenshot");
    const result = await AgentSnapViewer.open({ image: capture.clean, strokes: capture.strokes });
    if (!result) return;
    const saved = await browser.runtime.sendMessage({
      type: "agentsnap:save-annotation",
      projectId: message.projectId,
      entryId: message.entryId,
      captureId: message.captureId,
      ...result
    });
    if (!saved || !saved.ok) throw new Error(saved && saved.error ? saved.error : "Screenshot not saved");
    showPageToast("Screenshot saved.");
  }

  initDock();
  AgentSnapCovers.init({
    selectorOf: generateCssSelector,
    onChange: () => {
      if (state.noteOpen) openNotePanel(state.draftCaptures.length ? state.draftCaptures[state.draftCaptures.length - 1].rect : { x: 0, y: 0, width: 0, height: 0 });
    }
  }).catch(() => {});
  setInterval(() => pollAgent().catch(() => {}), AGENT_POLL_MS);
  pollAgent().catch(() => {});

  /* Takes everything AgentSnap drew off the page, including anything left
     behind by an earlier copy of the extension, then puts the dock back. */
  function clearOverlays() {
    AgentSnapPrompts.dismissCurrent();
    stopZonePick();
    if (state.active) cancelCapture();
    AgentSnapViewer.close();
    removeDock();
    document.querySelectorAll("[data-agentsnap-ui='true']").forEach((node) => node.remove());
    document.querySelectorAll(".agentsnap-outlined").forEach((node) => node.classList.remove("agentsnap-outlined"));
    document.documentElement.classList.remove("agentsnap-capturing");
    AgentSnapCovers.refresh();
    return applyDockVisibility(dockState.hidden);
  }

  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return undefined;
    switch (message.type) {
      case "agentsnap:clear-overlays":
        return Promise.resolve(clearOverlays()).then(() => ({ cleared: true }));
      case "agentsnap:toast":
        showPageToast(message.message, message.isError);
        return Promise.resolve({ shown: true });
      case "agentsnap:set-dock-visibility":
        return applyDockVisibility(message.hidden);
      case "agentsnap:start-capture":
        startCapture(message.mode, { projectId: message.projectId, entryId: message.entryId });
        return Promise.resolve({ started: true });
      case "agentsnap:pick-zone":
        startZonePick();
        return Promise.resolve({ started: true });
      case "agentsnap:show-viewer":
        showSavedCapture(message).catch((error) => showPageToast(error.message || String(error), true));
        return Promise.resolve({ shown: true });
      case "agentsnap:show-verify":
        AgentSnapPrompts.showVerify(message);
        return Promise.resolve({ shown: true });
      case "agentsnap:show-request":
        browser.runtime.sendMessage({ type: "agentsnap:get-state" }).then((response) => {
          showRequest(message.request, response.projects.find((item) => item.id === message.request.projectId));
        }).catch(() => {});
        return Promise.resolve({ shown: true });
      default:
        return undefined;
    }
  });
})();
