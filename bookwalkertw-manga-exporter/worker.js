const readerHosts = new Set(["pcreader.bookwalker.com.tw", "preview.bookwalker.com.tw"]);
const jobs = new Map();

function isReader(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && readerHosts.has(parsed.hostname) &&
      parsed.pathname.endsWith("/viewer.html");
  } catch {
    return false;
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  try {
    if (!isReader(tab.url)) throw new Error("请先打开台版网页版阅读器");
    await chrome.scripting.executeScript({
      target: { tabId: tab.id }, files: ["reader-bridge.js"], world: "MAIN"
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id }, files: ["exporter.js"]
    });
    await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
    await chrome.action.setTitle({ tabId: tab.id, title: "BW 后台画布导出" });
  } catch {
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
    await chrome.action.setTitle({
      tabId: tab.id, title: "请打开已显示书页的台版 BOOK☆WALKER 阅读器，再点击扩展"
    });
  }
});

async function notify(title, message) {
  await chrome.notifications.create({ type: "basic", iconUrl: "icon.png", title, message })
    .catch((error) => console.warn("BW 通知发送失败", error));
}

async function finishJob(tabId, job, result) {
  if (jobs.get(tabId) !== job || job.finishing) return;
  job.finishing = true;
  await job.setup.catch(() => {});
  if (job.attached) {
    const target = { tabId };
    await chrome.debugger.sendCommand(target, "Emulation.clearDeviceMetricsOverride").catch(() => {});
    await chrome.debugger.detach(target).catch(() => {});
  }
  if (job.zoom) {
    try {
      const [tab, settings] = await Promise.all([chrome.tabs.get(tabId), chrome.tabs.getZoomSettings(tabId)]);
      if (tab.url === job.url && settings.mode === "automatic" && settings.scope === "per-tab") {
        await chrome.tabs.setZoom(tabId, job.zoom.factor);
        await chrome.tabs.setZoomSettings(tabId, job.zoom.settings);
      }
    } catch {
      // A closed tab has no zoom state to restore.
    }
  }
  jobs.delete(tabId);
  if (!result) return;
  const badge = result.completed ? "OK" : "!";
  await Promise.allSettled([
    chrome.action.setBadgeText({ tabId, text: badge }),
    chrome.action.setTitle({ tabId, title: result.message }),
    notify(result.title, result.message),
  ]);
}

async function startJob(tabId, sender, { width, height, scale }) {
  if (![width, height].every((value) => Number.isInteger(value) && value >= 320 && value <= 4096) ||
      !(scale > 0 && scale <= 1)) {
    throw new Error("宽和高须为 320–4096 之间的整数。");
  }
  if (jobs.has(tabId)) throw new Error("这个标签页已有导出任务。");
  const job = { documentId: sender.documentId, url: sender.url, attached: false, finishing: false };
  jobs.set(tabId, job);
  job.setup = (async () => {
    const target = { tabId };
    const targets = await chrome.debugger.getTargets();
    if (targets.some((entry) => entry.tabId === tabId && entry.attached)) {
      throw new Error("这个漫画标签页正在被调试。请关闭它的开发者工具后再开始。");
    }
    try {
      await chrome.debugger.attach(target, "1.3");
    } catch {
      throw new Error("无法设置分辨率。请关闭这个标签页的开发者工具，然后重试。");
    }
    job.attached = true;
    const factor = await chrome.tabs.getZoom(tabId);
    if (factor !== 1) {
      const { mode, scope } = await chrome.tabs.getZoomSettings(tabId);
      await chrome.tabs.setZoomSettings(tabId, { mode: "automatic", scope: "per-tab" });
      job.zoom = { factor, settings: { mode, scope } };
      await chrome.tabs.setZoom(tabId, 1);
    }
    if (job.finishing) return;
    await chrome.debugger.sendCommand(target, "Emulation.setDeviceMetricsOverride", {
      width, height, scale, deviceScaleFactor: 1, mobile: false,
    });
  })();
  try {
    await job.setup;
    if (job.finishing) throw new Error("阅读页已刷新或关闭，导出已停止。");
    await chrome.action.setBadgeText({ tabId, text: "…" }).catch(() => {});
  } catch (error) {
    await finishJob(tabId, job);
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined || sender.frameId !== 0 || !isReader(sender.url)) return;
  const job = jobs.get(tabId);
  let operation;
  if (message?.type === "bw-start") {
    operation = startJob(tabId, sender, message);
  } else if (message?.type === "bw-wait") {
    // An extension-side timer keeps page polling responsive in a background tab.
    operation = new Promise((resolve, reject) => setTimeout(() => {
      if (job && jobs.get(tabId) === job && job.documentId === sender.documentId && !job.finishing) resolve();
      else reject(new Error("Chrome 已结束这次分辨率设置。请重新开始导出。"));
    }, 350));
  } else if (message?.type === "bw-finish" && job && job.documentId === sender.documentId) {
    operation = finishJob(tabId, job, message.result);
  } else {
    return;
  }
  operation.then(() => reply({ ok: true }), (error) => reply({ ok: false, error: error.message }));
  return true;
});

function interruptJob(tabId, job) {
  return finishJob(tabId, job, {
    title: "BW 导出已中断",
    message: "阅读页已刷新、关闭或结束调试。重新打开工具可继续导出。",
  });
}

chrome.debugger.onDetach.addListener(({ tabId }) => {
  const job = jobs.get(tabId);
  if (!job) return;
  job.attached = false;
  void interruptJob(tabId, job);
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  const job = jobs.get(tabId);
  if (job && change.status === "loading") void interruptJob(tabId, job);
});

