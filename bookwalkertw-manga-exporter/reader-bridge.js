(() => {
  const installed = "__bwCanvasReaderBridgeV1";
  if (window[installed]) return;
  window[installed] = true;

  window.addEventListener("bw-canvas-navigate", (event) => {
    const page = Number(event.detail);
    let result = "ok";
    try {
      if (!Number.isInteger(page) || page < 1) throw new Error("invalid page");
      const initializers = typeof NFBR === "undefined" ? {} : (NFBR.a6G?.Initializer ?? {});
      // This is the same page-jump control used by the repository's Taiwan reader.
      const controller = Object.values(initializers)
        .map((entry) => entry?.menu?.options?.a6l)
        .find((entry) => typeof entry?.moveToPage === "function");
      if (!controller) throw new Error("reader controls unavailable");
      controller.moveToPage(page - 1);
    } catch {
      result = "unavailable";
    }
    window.dispatchEvent(new CustomEvent("bw-canvas-navigate-result", { detail: result }));
  });
})();


