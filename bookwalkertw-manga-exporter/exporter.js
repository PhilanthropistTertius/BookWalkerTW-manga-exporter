(() => {
  const panelId = "bw-canvas-export-panel";
  const openPanel = document.getElementById(panelId);
  if (openPanel) {
    openPanel.hidden = !openPanel.hidden;
    return;
  }

  const sample = document.createElement("canvas");
  sample.width = sample.height = 64;
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  const panel = document.createElement("aside");
  panel.id = panelId;
  panel.style.cssText = "position:fixed;top:16px;right:16px;z-index:2147483647";
  const shadow = panel.attachShadow({ mode: "closed" });
  shadow.innerHTML = `
    <style>
      section { box-sizing:border-box; width:min(336px,calc(100vw - 32px)); padding:16px; background:#fff; color:#19252c;
        border:1px solid #adbcc3; border-radius:12px; box-shadow:0 6px 20px #0004;
        font:14px/1.5 system-ui,sans-serif; }
      h2 { font-size:18px; margin:0 0 12px; }
      p { margin:10px 0 0; overflow-wrap:anywhere; white-space:pre-wrap; }
      .row { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin:8px 0; }
      input, select, button { font:inherit; box-sizing:border-box; border:1px solid #8d9da4; border-radius:5px; }
      input, select { padding:4px 6px; color:inherit; background:#fff; }
      input { width:71px; }
      button { padding:5px 9px; color:inherit; background:#f2f6f7; cursor:pointer; }
      button:disabled { opacity:.48; cursor:default; }
      #start { background:#18685e; border-color:#18685e; color:#fff; }
      #folderName, #status { color:#3b525d; }
    </style>
    <section aria-label="BW 后台画布导出">
      <h2>BW 后台画布导出</h2>
      <div class="row"><label for="preset">分辨率</label><select id="preset">
        <option value="1008x1544">1008 × 1544（省空间）</option>
        <option value="1134x1737" selected>1134 × 1737（均衡）</option>
        <option value="1260x1930">1260 × 1930（较清晰）</option>
        <option value="1512x2316">1512 × 2316（iPad 原生）</option>
        <option value="custom">自定义</option>
      </select></div>
      <div class="row"><label>宽 <input id="width" type="number" min="320" max="4096" value="1134"></label>
        <span aria-hidden="true">×</span><label>高 <input id="height" type="number" min="320" max="4096" value="1737"></label></div>
      <div class="row"><label>开始页 <input id="first" type="number" min="1" value="1"></label>
      <label>结束页 <input id="last" type="number" min="1"></label></div>
      <div class="row"><button id="choose" type="button">选择保存位置</button><span id="folderName">未选择</span></div>
      <div class="row"><button id="start" type="button" disabled>开始导出</button>
      <button id="stop" type="button" disabled>暂停</button><button id="hide" type="button">收起</button></div>
      <p id="status" role="status" aria-live="polite"></p>
    </section>`;
  document.documentElement.append(panel);

  const firstInput = shadow.querySelector("#first");
  const lastInput = shadow.querySelector("#last");
  const preset = shadow.querySelector("#preset");
  const widthInput = shadow.querySelector("#width");
  const heightInput = shadow.querySelector("#height");
  const chooseButton = shadow.querySelector("#choose");
  const folderName = shadow.querySelector("#folderName");
  const startButton = shadow.querySelector("#start");
  const stopButton = shadow.querySelector("#stop");
  const status = shadow.querySelector("#status");
  const settings = [firstInput, lastInput, preset, widthInput, heightInput, chooseButton];
  let destination;
  let cancelled = false;

  function counter() {
    const text = document.querySelector("#pageSliderCounter")?.textContent ?? "";
    const match = text.match(/^\s*(\d+)\s*\/\s*(\d+)\s*$/);
    return match ? { page: Number(match[1]), total: Number(match[2]) } : null;
  }

  function loadingVisible() {
    return Array.from(document.querySelectorAll(".loading, .progressbar"))
      .some((node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  }

  function readFrame(canvas) {
    if (!canvas?.width || !canvas.height) return null;
    sampleContext.clearRect(0, 0, sample.width, sample.height);
    sampleContext.drawImage(canvas, 0, 0, sample.width, sample.height);
    let info;
    try {
      info = sampleContext.getImageData(0, 0, sample.width, sample.height);
    } catch (error) {
      if (error.name === "SecurityError") {
        sample.width = 64;
        throw new Error("浏览器不允许读取这张画布。请按 Ctrl+Shift+R 重新加载书页，再从这页继续。");
      }
      throw error;
    }
    const pixels = info.data;
    let neutral = 0;
    let opaque = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;
      opaque++;
      const low = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
      const high = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
      if (low >= 149 && high <= 169 && high - low <= 5) neutral++;
    }
    return {
      canvas, pixels, width: canvas.width, height: canvas.height,
      ready: opaque > pixels.length / 8 && neutral < (pixels.length / 4) * 0.78
    };
  }

  function currentFrame() {
    return readFrame(document.querySelector(".currentScreen canvas"));
  }

  function sameFrame(a, b) {
    return !!a && !!b && a.width === b.width && a.height === b.height &&
      a.pixels.every((value, index) => value === b.pixels[index]);
  }

  function jumpTo(page) {
    let result;
    const receive = (event) => { result = event.detail; };
    window.addEventListener("bw-canvas-navigate-result", receive, { once: true });
    try {
      window.dispatchEvent(new CustomEvent("bw-canvas-navigate", { detail: String(page) }));
    } finally {
      window.removeEventListener("bw-canvas-navigate-result", receive);
    }
    if (result !== "ok") throw new Error("找不到当前阅读器的翻页控件，已暂停。");
  }

  async function worker(type, details = {}) {
    const response = await chrome.runtime.sendMessage({ type, ...details });
    if (!response?.ok) throw new Error(response?.error ?? "扩展已断开，请重新打开导出工具。");
  }

  function encode(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob?.size) resolve(blob);
        else reject(new Error("画布没有生成 PNG，已暂停。"));
      }, "image/png");
    });
  }

  async function capture(page, total, width, height) {
    const before = counter()?.page === page ? null : currentFrame();
    if (counter()?.page !== page) jumpTo(page);
    let candidate = null;
    let since = 0;
    let observedSize;
    const deadline = performance.now() + 60000;
    while (performance.now() < deadline) {
      if (cancelled) return null;
      if (counter()?.page === page && counter()?.total === total && !loadingVisible()) {
        const now = currentFrame();
        if (now?.ready) observedSize = [now.width, now.height];
        if (!now?.ready || now.width !== width || now.height !== height || sameFrame(before, now)) {
          candidate = null;
        } else if (!sameFrame(candidate, now)) {
          candidate = now;
          since = performance.now();
        } else if (performance.now() - since >= 1000) {
          const blob = await encode(now.canvas);
          if (counter()?.page === page && !loadingVisible() && sameFrame(now, currentFrame())) {
            const header = new DataView(await blob.slice(0, 24).arrayBuffer());
            if (header.getUint32(16) !== width || header.getUint32(20) !== height) {
              throw new Error(`第 ${page} 页生成的 PNG 尺寸与目标不符。`);
            }
            return blob;
          }
          candidate = null;
        }
      } else {
        candidate = null;
      }
      await worker("bw-wait");
    }
    if (observedSize && (observedSize[0] !== width || observedSize[1] !== height)) {
      throw new Error(`第 ${page} 页画布为 ${observedSize.join(" × ")}，目标为 ${width} × ${height}。请确认阅读器是单页显示，重新加载书页后重试。`);
    }
    throw new Error(`第 ${page} 页等了 60 秒仍未确认加载完成。请核对单页显示和阅读器状态，再从此页继续。`);
  }

  async function write(folder, name, data) {
    const handle = await folder.getFileHandle(name, { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(data);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  }

  async function existingPage(folder, name, width, height) {
    try {
      const handle = await folder.getFileHandle(name);
      const file = await handle.getFile();
      const magic = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      if (magic.join(",") !== "137,80,78,71,13,10,26,10") return false;
      const bitmap = await createImageBitmap(file);
      const correctSize = bitmap.width === width && bitmap.height === height;
      bitmap.close();
      if (!correctSize) throw new Error(`${name} 已存在，但尺寸不同。请选择另一个保存位置。`);
      return true;
    } catch (error) {
      if (error instanceof DOMException && ["NotFoundError", "InvalidStateError", "EncodingError"].includes(error.name)) {
        return false;
      }
      throw error;
    }
  }

  async function openBookFolder(destination, title, cid, total, width, height) {
    const safe = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().slice(0, 85);
    const folder = await destination.getDirectoryHandle(
      `${safe || "BOOKWALKER"}（画布后台 ${cid.slice(0, 8)} · ${width}x${height}）`, { create: true });
    let metadata;
    try {
      const file = await (await folder.getFileHandle("meta.json")).getFile();
      metadata = JSON.parse(await file.text());
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
    }
    if (metadata && (metadata.cid !== cid || metadata.pages !== total || metadata.width !== width || metadata.height !== height)) {
      throw new Error("目录里的书籍信息或分辨率不一致。请选择另一个保存位置。");
    }
    if (!metadata) {
      await write(folder, "meta.json", JSON.stringify({ title, cid, pages: total, width, height }, null, 2));
    }
    return folder;
  }

  async function exportBook() {
    const info = counter();
    const first = Number(firstInput.value);
    const last = Number(lastInput.value || info?.total);
    const width = Number(widthInput.value);
    const height = Number(heightInput.value);
    const cid = new URL(location.href).searchParams.get("cid");
    if (!info || !/^[a-zA-Z0-9_-]{8,100}$/.test(cid ?? "")) {
      status.textContent = "请等正在阅读的书页显示后，再开始导出。";
      return;
    }
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 ||
        last < first || last > info.total) {
      status.textContent = `请输入有效的页码范围，当前共 ${info.total} 页。`;
      return;
    }
    if (![width, height].every((value) => Number.isInteger(value) && value >= 320 && value <= 4096)) {
      status.textContent = "宽和高须为 320–4096 之间的整数。";
      return;
    }
    if (!destination) return;
    startButton.disabled = true;
    settings.forEach((input) => { input.disabled = true; });
    stopButton.disabled = false;
    cancelled = false;
    const title = document.title.trim();
    const dimensions = `${width} × ${height}`;
    let begun = false;
    let page = first;
    let result;
    try {
      const lock = `bw-canvas-${cid}`;
      await navigator.locks.request(lock, { ifAvailable: true }, async (held) => {
        if (!held) throw new Error("另一个标签页正在导出同一本书。");
        status.textContent = `正在设置 ${dimensions}，等待书页重新渲染…`;
        const scale = Math.min(1, innerWidth / width, Math.max(1, innerHeight - 70) / height);
        await worker("bw-start", { width, height, scale });
        begun = true;
        const folder = await openBookFolder(destination, title, cid, info.total, width, height);
        for (; page <= last; page++) {
          if (cancelled) break;
          const name = `page_${page}.png`;
          status.textContent = `第 ${page} / ${last} 页 · ${dimensions}\n${folder.name}`;
          if (await existingPage(folder, name, width, height)) continue;
          const png = await capture(page, info.total, width, height);
          if (!png || cancelled) break;
          await write(folder, name, png);
        }
        const completed = page > last;
        result = completed
          ? { completed, title: "BW 导出完成", message: `已保存第 ${first}–${last} 页 · ${dimensions}\n${folder.name}` }
          : { completed, title: "BW 导出已暂停", message: `从第 ${page} 页继续时，请选同一保存位置和分辨率。\n${folder.name}` };
      });
    } catch (error) {
      result = { completed: false, title: "BW 导出已暂停", message: `第 ${page} 页 · ${title}\n${error.message}` };
    } finally {
      if (begun) await worker("bw-finish", { result }).catch(() => {});
      status.textContent = result?.message ?? "导出已结束。";
      settings.forEach((input) => { input.disabled = false; });
      startButton.disabled = false;
      stopButton.disabled = true;
    }
  }

  function syncPreset() {
    const value = `${widthInput.value}x${heightInput.value}`;
    preset.value = Array.from(preset.options).some((option) => option.value === value) ? value : "custom";
  }

  preset.addEventListener("change", () => {
    if (preset.value === "custom") { widthInput.focus(); return; }
    [widthInput.value, heightInput.value] = preset.value.split("x");
  });
  widthInput.addEventListener("input", syncPreset);
  heightInput.addEventListener("input", syncPreset);
  chooseButton.addEventListener("click", async () => {
    chooseButton.disabled = startButton.disabled = true;
    try {
      destination = await window.showDirectoryPicker({ mode: "readwrite", id: "bw-canvas-output" });
      folderName.textContent = destination.name;
      status.textContent = "已选择保存位置，可以开始导出。";
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = `无法打开保存位置。\n${error.message}`;
    } finally {
      chooseButton.disabled = false;
      startButton.disabled = !destination;
    }
  });

  status.textContent = "请保持阅读器为单页显示，选好分辨率、页码和保存位置后开始。";
  lastInput.value = counter()?.total ?? "";
  startButton.addEventListener("click", exportBook);
  stopButton.addEventListener("click", () => { cancelled = true; });
  shadow.querySelector("#hide").addEventListener("click", () => { panel.hidden = true; });
})();

