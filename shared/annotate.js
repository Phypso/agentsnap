(function initAgentSnapAnnotate(root, factory) {
  const api = factory();
  root.AgentSnapAnnotate = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createAnnotateApi() {
  const TOOLS = ["pen", "arrow", "rect", "circle", "hide"];
  const COLORS = ["#ef4444", "#f97316", "#d7b92f", "#22c55e", "#3b82f6", "#a855f7"];
  const SIZES = [3, 7];
  const MAX_STROKES = 200;
  const MAX_POINTS = 2000;
  const COVER = "#17181c";

  function finite(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 10) / 10 : 0;
  }

  function sanitizeStrokes(strokes) {
    if (!Array.isArray(strokes)) return [];
    return strokes.slice(0, MAX_STROKES).map((stroke) => {
      if (!stroke || !TOOLS.includes(stroke.tool) || !Array.isArray(stroke.points) || stroke.points.length === 0) return null;
      let points = stroke.points;
      if (points.length > MAX_POINTS) {
        const step = Math.ceil(points.length / MAX_POINTS);
        points = points.filter((_point, index) => index % step === 0 || index === stroke.points.length - 1);
      }
      return {
        tool: stroke.tool,
        color: COLORS.includes(stroke.color) ? stroke.color : COLORS[0],
        size: SIZES.includes(stroke.size) ? stroke.size : SIZES[0],
        points: points.map((point) => [finite(point[0]), finite(point[1])])
      };
    }).filter(Boolean);
  }

  /* Line width grows with the picture so strokes stay visible on large captures. */
  function scaleFor(width) {
    return Math.max(1, width / 900);
  }

  function drawStroke(context, stroke, scale) {
    const start = stroke.points[0];
    const end = stroke.points[stroke.points.length - 1];
    const width = end[0] - start[0];
    const height = end[1] - start[1];
    context.strokeStyle = stroke.color;
    context.lineWidth = stroke.size * scale;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    if (stroke.tool === "hide") {
      context.fillStyle = COVER;
      context.fillRect(start[0], start[1], width, height);
      return;
    }
    if (stroke.tool === "rect") {
      context.strokeRect(start[0], start[1], width, height);
      return;
    }
    if (stroke.tool === "circle") {
      context.ellipse(start[0] + width / 2, start[1] + height / 2, Math.abs(width) / 2, Math.abs(height) / 2, 0, 0, Math.PI * 2);
    } else if (stroke.tool === "arrow") {
      const angle = Math.atan2(height, width);
      const head = (10 + stroke.size * 2) * scale;
      context.moveTo(start[0], start[1]);
      context.lineTo(end[0], end[1]);
      for (const side of [-0.5, 0.5]) {
        context.moveTo(end[0], end[1]);
        context.lineTo(end[0] - head * Math.cos(angle + side), end[1] - head * Math.sin(angle + side));
      }
    } else {
      context.moveTo(start[0], start[1]);
      for (const point of stroke.points) context.lineTo(point[0], point[1]);
    }
    context.stroke();
  }

  function draw(context, image, strokes) {
    const width = image.naturalWidth || image.width;
    context.drawImage(image, 0, 0);
    for (const stroke of strokes) drawStroke(context, stroke, scaleFor(width));
  }

  return { TOOLS, COLORS, SIZES, sanitizeStrokes, draw, drawStroke, scaleFor };
});
