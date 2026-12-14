(function initAgentSnapScreenshot(root, factory) {
  const api = factory();
  root.AgentSnapScreenshot = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createScreenshotApi() {
  function numberOrZero(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function cropBounds(rect, viewport, imageWidth, imageHeight) {
    if (!rect || !viewport) throw new Error("Missing screenshot geometry");
    const width = Math.max(1, numberOrZero(imageWidth));
    const height = Math.max(1, numberOrZero(imageHeight));
    const scaleX = width / Math.max(1, numberOrZero(viewport.width));
    const scaleY = height / Math.max(1, numberOrZero(viewport.height));
    const startX = Math.max(0, Math.floor(numberOrZero(rect.x) * scaleX));
    const startY = Math.max(0, Math.floor(numberOrZero(rect.y) * scaleY));
    const endX = Math.min(width, Math.ceil((numberOrZero(rect.x) + numberOrZero(rect.width)) * scaleX));
    const endY = Math.min(height, Math.ceil((numberOrZero(rect.y) + numberOrZero(rect.height)) * scaleY));
    const cropWidth = endX - startX;
    const cropHeight = endY - startY;
    if (cropWidth < 1 || cropHeight < 1) throw new Error("Capture rectangle is outside the visible viewport");
    return { x: startX, y: startY, width: cropWidth, height: cropHeight };
  }

  function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not decode captured screenshot"));
      image.src = dataUrl;
    });
  }

  async function cropScreenshotDataUrl(dataUrl, rect, viewport) {
    if (typeof Image === "undefined" || typeof document === "undefined") {
      throw new Error("Screenshot cropping requires a DOM-capable browser context");
    }
    const image = await loadImageFromDataUrl(dataUrl);
    const crop = cropBounds(rect, viewport, image.naturalWidth || image.width, image.naturalHeight || image.height);
    const canvas = document.createElement("canvas");
    canvas.width = crop.width;
    canvas.height = crop.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return canvas.toDataURL("image/png");
  }

  return {
    cropBounds,
    cropScreenshotDataUrl
  };
});
