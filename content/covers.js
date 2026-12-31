/* global browser, AgentSnapRedact */

/* Sensitive content: detected fields and zones the user hid. */
(function initAgentSnapCovers(root) {
  const CARD_HINT = /(card.?num|cardnumber|cc-|cvc|cvv|iban|expir)/i;
  const MAX_ELEMENTS = 6000;
  const OWN_UI = "[data-agentsnap-ui='true']";

  const state = {
    zones: [],
    autoHide: { passwords: true, emails: true, cards: true, tokens: true },
    showAuto: false,
    revealed: new WeakSet(),
    revealedValues: new Set(),
    layer: null,
    frame: null,
    onChange: null,
    selectorOf: null
  };

  function fieldKind(element) {
    const tag = element.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return "";
    const type = (element.getAttribute("type") || "").toLowerCase();
    const complete = (element.getAttribute("autocomplete") || "").toLowerCase();
    const hint = `${complete} ${element.getAttribute("name") || ""} ${element.id || ""}`;
    if (type === "password" || /(current|new)-password|one-time-code/.test(complete)) return "passwords";
    if (type === "email" || complete.includes("email")) return "emails";
    if (CARD_HINT.test(hint)) return "cards";
    return "";
  }

  /* Elements and text nodes, including those inside open shadow roots. */
  function walk(start, visit) {
    let count = 0;
    const queue = [start];
    while (queue.length > 0 && count < MAX_ELEMENTS) {
      const walker = document.createTreeWalker(queue.shift(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && count < MAX_ELEMENTS) {
        count += 1;
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.shadowRoot) queue.push(node.shadowRoot);
          visit(node, null);
        } else if (node.parentElement && !node.parentElement.closest(`script,style,noscript,${OWN_UI}`)) {
          visit(null, node);
        }
        node = walker.nextNode();
      }
    }
  }

  function toBox(rect) {
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  }

  function visible(box) {
    return box.width > 1 && box.height > 1 &&
      box.x < window.innerWidth && box.y < window.innerHeight &&
      box.x + box.width > 0 && box.y + box.height > 0;
  }

  function detect() {
    const found = [];
    if (!document.body) return found;
    walk(document.body, (element, textNode) => {
      if (element) {
        const kind = fieldKind(element);
        if (!kind || !state.autoHide[kind] || state.revealed.has(element) || !element.value) return;
        const box = toBox(element.getBoundingClientRect());
        if (visible(box)) found.push({ box, secret: element.value, target: element });
        return;
      }
      for (const match of AgentSnapRedact.findMatches(textNode.nodeValue, state.autoHide)) {
        if (state.revealedValues.has(match.value)) continue;
        const range = document.createRange();
        range.setStart(textNode, match.index);
        range.setEnd(textNode, match.index + match.length);
        for (const rect of range.getClientRects()) {
          const box = toBox(rect);
          if (visible(box)) found.push({ box, secret: match.value, value: match.value });
        }
      }
    });
    return found;
  }

  function zoneBox(zone) {
    if (zone.anchor) {
      try {
        const anchor = document.querySelector(zone.anchor);
        if (anchor && zone.offset) {
          const rect = anchor.getBoundingClientRect();
          return { x: rect.left + zone.offset.x, y: rect.top + zone.offset.y, width: zone.rect.width, height: zone.rect.height };
        }
      } catch (_error) {
        /* The selector no longer parses or matches: fall back to the stored position. */
      }
    }
    return {
      x: zone.rect.x - (zone.fixed ? 0 : window.scrollX),
      y: zone.rect.y - (zone.fixed ? 0 : window.scrollY),
      width: zone.rect.width,
      height: zone.rect.height
    };
  }

  function zonesHere() {
    return state.zones.filter((zone) => zone.origin === window.location.origin);
  }

  function areas() {
    const manual = zonesHere().map((zone) => ({ box: zoneBox(zone), zone })).filter((item) => visible(item.box));
    return [...manual, ...detect()];
  }

  function overlaps(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  }

  /* Exact strings shown inside hidden areas, so text and HTML can be cleaned too. */
  function secretsFor(list) {
    const secrets = new Set(list.map((item) => item.secret).filter(Boolean));
    const boxes = list.filter((item) => item.zone).map((item) => item.box);
    if (boxes.length > 0 && document.body) {
      walk(document.body, (element, textNode) => {
        const text = textNode ? textNode.nodeValue.trim() : element.value;
        if (typeof text !== "string" || text.length < 3) return;
        let rect;
        if (textNode) {
          const range = document.createRange();
          range.selectNodeContents(textNode);
          rect = range.getBoundingClientRect();
        } else {
          rect = element.getBoundingClientRect();
        }
        if (boxes.some((box) => overlaps(box, toBox(rect)))) secrets.add(text);
      });
    }
    return secrets;
  }

  /* What a capture needs: the boxes to paint and the strings to remove. */
  function snapshot() {
    const list = areas();
    return { boxes: list.map((item) => item.box), secrets: secretsFor(list) };
  }

  /* Paints solid boxes over hidden areas of a cropped screenshot. */
  async function paint(dataUrl, cropRect, boxes) {
    const inside = boxes.filter((box) => overlaps(box, cropRect));
    if (inside.length === 0) return dataUrl;
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Could not hide sensitive content"));
      image.src = dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const scaleX = canvas.width / cropRect.width;
    const scaleY = canvas.height / cropRect.height;
    context.fillStyle = "#17181c";
    for (const box of inside) {
      context.fillRect(
        Math.floor((box.x - cropRect.x - 1) * scaleX),
        Math.floor((box.y - cropRect.y - 1) * scaleY),
        Math.ceil((box.width + 2) * scaleX),
        Math.ceil((box.height + 2) * scaleY)
      );
    }
    return canvas.toDataURL("image/png");
  }

  function draw() {
    state.frame = null;
    const list = state.showAuto ? areas() : zonesHere().map((zone) => ({ box: zoneBox(zone), zone }));
    if (list.length === 0) {
      if (state.layer) state.layer.remove();
      state.layer = null;
      return;
    }
    if (!state.layer) {
      state.layer = document.createElement("div");
      state.layer.className = "agentsnap-covers";
      state.layer.setAttribute("data-agentsnap-ui", "true");
    }
    if (!state.layer.isConnected) document.documentElement.appendChild(state.layer);
    state.layer.textContent = "";
    for (const item of list) {
      const cover = document.createElement("div");
      cover.className = "agentsnap-cover";
      Object.assign(cover.style, {
        left: `${item.box.x}px`,
        top: `${item.box.y}px`,
        width: `${item.box.width}px`,
        height: `${item.box.height}px`
      });
      cover.appendChild(document.createElement("span")).textContent = item.zone ? "hidden" : "auto-hidden";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.title = item.zone ? "Remove this hidden zone" : "Show this field";
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () => {
        if (item.zone) {
          browser.runtime.sendMessage({ type: "agentsnap:remove-zone", zoneId: item.zone.id }).catch(() => {});
          state.zones = state.zones.filter((zone) => zone.id !== item.zone.id);
        } else if (item.target) {
          state.revealed.add(item.target);
        } else {
          state.revealedValues.add(item.value);
        }
        refresh();
        if (state.onChange) state.onChange();
      });
      cover.appendChild(remove);
      state.layer.appendChild(cover);
    }
  }

  function refresh() {
    if (!state.frame) state.frame = requestAnimationFrame(draw);
  }

  /* Turns a dragged viewport rectangle into a stored zone that follows the page. */
  function describeZone(box) {
    let anchor = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      .find((element) => !element.closest(OWN_UI));
    while (anchor && anchor !== document.body) {
      const rect = anchor.getBoundingClientRect();
      if (rect.left <= box.x + 2 && rect.top <= box.y + 2 && rect.right >= box.x + box.width - 2 && rect.bottom >= box.y + box.height - 2) break;
      anchor = anchor.parentElement;
    }
    let fixed = false;
    for (let element = anchor; element; element = element.parentElement) {
      const position = window.getComputedStyle(element).position;
      if (position === "fixed" || position === "sticky") fixed = true;
    }
    const usable = anchor && anchor !== document.body && anchor !== document.documentElement;
    const anchorRect = usable ? anchor.getBoundingClientRect() : null;
    return {
      origin: window.location.origin,
      path: window.location.pathname,
      label: usable ? `${anchor.tagName.toLowerCase()}${anchor.id ? `#${anchor.id}` : ""}` : "",
      anchor: usable && state.selectorOf ? state.selectorOf(anchor) : "",
      offset: anchorRect ? { x: box.x - anchorRect.left, y: box.y - anchorRect.top } : null,
      fixed,
      rect: {
        x: box.x + (fixed ? 0 : window.scrollX),
        y: box.y + (fixed ? 0 : window.scrollY),
        width: box.width,
        height: box.height
      }
    };
  }

  async function load() {
    const [zones, settings] = await Promise.all([
      browser.runtime.sendMessage({ type: "agentsnap:get-zones" }),
      browser.runtime.sendMessage({ type: "agentsnap:get-settings" })
    ]);
    if (zones && zones.ok) state.zones = zones.zones;
    if (settings && settings.ok) state.autoHide = settings.settings.autoHide;
    refresh();
  }

  function init(options) {
    state.onChange = options.onChange;
    state.selectorOf = options.selectorOf;
    window.addEventListener("scroll", refresh, true);
    window.addEventListener("resize", refresh);
    return load();
  }

  root.AgentSnapCovers = {
    init,
    load,
    refresh,
    snapshot,
    paint,
    describeZone,
    count: () => areas().length,
    showAuto(value) {
      state.showAuto = value;
      if (!value) {
        state.revealed = new WeakSet();
        state.revealedValues = new Set();
      }
      refresh();
    },
    setCaptureHidden(hidden) {
      if (state.layer) state.layer.classList.toggle("agentsnap-hidden-for-capture", hidden);
    }
  };
})(typeof self !== "undefined" ? self : globalThis);
