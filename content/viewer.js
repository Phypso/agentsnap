/* global AgentSnapAnnotate */

/* Full-size capture viewer with drawing tools. Used on pages and on the settings page. */
(function initAgentSnapViewer(root) {
  const TOOL_ICONS = {
    pen: ["Pen", "M4 20c4-1 4-9 8-9s2 6 8-6"],
    arrow: ["Arrow", "M5 19 19 5M9 5h10v10"],
    rect: ["Rectangle", "M4 6h16v12H4z"],
    circle: ["Circle", "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z"],
    hide: ["Hide (solid cover)", "M3 3l18 18M10.6 6.2A9 9 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.6 3M6.5 7.6C4.3 9.2 3 12 3 12s4 6 9 6a9 9 0 0 0 3.5-.7"]
  };
  const UNDO_PATH = "M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10";

  let openViewer = null;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function iconNode(d) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("The screenshot could not be opened"));
      image.src = dataUrl;
    });
  }

  function render(image, strokes) {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    AgentSnapAnnotate.draw(canvas.getContext("2d"), image, strokes);
    return canvas.toDataURL("image/png");
  }

  /* Resolves with { strokes, annotated, clean } on Done, or null on Cancel.
     clean is set only when something was hidden, and replaces the stored original. */
  async function open(options) {
    if (openViewer) openViewer.close(null);
    const image = await loadImage(options.image);
    let strokes = AgentSnapAnnotate.sanitizeStrokes(options.strokes);
    const readOnly = Boolean(options.readOnly);
    let tool = "pen";
    let color = AgentSnapAnnotate.COLORS[0];
    let size = AgentSnapAnnotate.SIZES[0];
    let current = null;

    return new Promise((resolve) => {
      const overlay = node("div", "agentsnap-viewer");
      overlay.setAttribute("data-agentsnap-ui", "true");
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-label", readOnly ? "Screenshot" : "Draw on the screenshot");
      const bar = node("div", "agentsnap-viewer-bar");
      const stage = node("div", "agentsnap-viewer-stage");
      const canvas = node("canvas", "agentsnap-viewer-canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      stage.appendChild(canvas);
      const context = canvas.getContext("2d");
      const paint = () => AgentSnapAnnotate.draw(context, image, strokes);

      function close(result) {
        window.removeEventListener("keydown", onKey, true);
        overlay.remove();
        openViewer = null;
        resolve(result);
      }

      function done() {
        const hidden = strokes.filter((stroke) => stroke.tool === "hide");
        close({
          strokes,
          annotated: strokes.length > 0 ? render(image, strokes) : null,
          clean: hidden.length > 0 ? render(image, hidden) : null
        });
      }

      function undo() {
        strokes = strokes.slice(0, -1);
        paint();
      }

      function onKey(event) {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          close(null);
        } else if (!readOnly && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
          event.preventDefault();
          undo();
        }
      }

      function button(className, label, onClick) {
        const element = node("button", className);
        element.type = "button";
        element.title = label;
        element.setAttribute("aria-label", label);
        element.addEventListener("click", onClick);
        return element;
      }

      function choiceGroup(name, choices, selected, pick, content) {
        const group = node("div", "agentsnap-viewer-group");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", name);
        for (const [value, label] of choices) {
          const element = button("", label, () => {
            pick(value);
            for (const other of group.children) other.setAttribute("aria-pressed", String(other === element));
          });
          element.dataset.value = String(value);
          element.setAttribute("aria-pressed", String(value === selected));
          element.appendChild(content(value, label));
          group.appendChild(element);
        }
        return group;
      }

      function textButton(className, text, onClick) {
        const element = button(className, text, onClick);
        element.textContent = text;
        return element;
      }

      if (readOnly) {
        bar.appendChild(textButton("agentsnap-viewer-cancel", "Close", () => close(null)));
      } else {
        const history = node("div", "agentsnap-viewer-group");
        const undoButton = button("agentsnap-viewer-undo", "Undo", undo);
        undoButton.appendChild(iconNode(UNDO_PATH));
        history.append(undoButton, textButton("agentsnap-viewer-clear", "Clear", () => {
          strokes = [];
          paint();
        }));
        bar.append(
          choiceGroup("Tool", AgentSnapAnnotate.TOOLS.map((value) => [value, TOOL_ICONS[value][0]]), tool,
            (value) => { tool = value; }, (value) => iconNode(TOOL_ICONS[value][1])),
          choiceGroup("Color", AgentSnapAnnotate.COLORS.map((value, index) => [value, ["Red", "Orange", "Gold", "Green", "Blue", "Purple"][index]]), color,
            (value) => { color = value; }, (value) => {
              const swatch = node("i", "agentsnap-viewer-swatch");
              swatch.style.background = value;
              return swatch;
            }),
          choiceGroup("Width", [[AgentSnapAnnotate.SIZES[0], "Thin"], [AgentSnapAnnotate.SIZES[1], "Thick"]], size,
            (value) => { size = value; }, (_value, label) => node("span", "", label)),
          history,
          textButton("agentsnap-viewer-cancel", "Cancel", () => close(null)),
          textButton("agentsnap-viewer-done", "Done", done)
        );

        const point = (event) => {
          const box = canvas.getBoundingClientRect();
          return [
            (event.clientX - box.left) * canvas.width / box.width,
            (event.clientY - box.top) * canvas.height / box.height
          ];
        };
        canvas.addEventListener("pointerdown", (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          canvas.setPointerCapture(event.pointerId);
          current = { tool, color, size, points: [point(event)] };
          strokes = [...strokes, current];
        });
        canvas.addEventListener("pointermove", (event) => {
          if (!current) return;
          current.points.push(point(event));
          paint();
        });
        const finish = () => {
          if (!current) return;
          if (current.points.length < 2) strokes = strokes.filter((stroke) => stroke !== current);
          else strokes = AgentSnapAnnotate.sanitizeStrokes(strokes);
          current = null;
          paint();
        };
        canvas.addEventListener("pointerup", finish);
        canvas.addEventListener("pointercancel", finish);
      }

      overlay.append(bar, stage);
      document.documentElement.appendChild(overlay);
      window.addEventListener("keydown", onKey, true);
      openViewer = { close };
      paint();
    });
  }

  root.AgentSnapViewer = { open, loadImage, close: () => openViewer && openViewer.close(null) };
})(typeof self !== "undefined" ? self : globalThis);
