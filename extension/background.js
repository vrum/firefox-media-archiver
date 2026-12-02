import { classifyMedia, deriveFilename, getSourceHost, isHttpUrl, isMediaSegmentUrl, prefersYtDlp, sanitizeFilename } from "./shared/media-utils.js";
import {
  DEFAULT_SETTINGS,
  clearCompletedItems,
  enqueueItems,
  getActiveDownload,
  getNextQueued,
  recoverInterrupted,
  removeQueueItem,
  retryFailedItems,
  updateQueueItem,
} from "./shared/queue-store.js";

const NATIVE_HOST_NAME = "marf_host";
const MAX_SNIFFED_PER_TAB = 250;

let state = {
  queue: [],
  paused: false,
  settings: { ...DEFAULT_SETTINGS },
};

let nativeStatus = {
  connected: false,
  hostVersion: "",
  ytdlpVersion: null,
  deno: false,
  ffmpeg: false,
  error: null,
};

const MAX_CONSECUTIVE_HOST_FAILURES = 3;

let nativePort = null;
let isProcessing = false;
let cooldownTimer = null;
let cooldownUntil = 0;
let pauseReason = "";
let updateSuggested = false;
const consecutiveFailures = new Map();
const pendingPlaylistRequests = new Map();
const pendingToolUpdates = new Map();
const tabMedia = new Map(); // tabId -> Map<url, item>

// --- Persistence & Broadcast ---

async function saveState() {
  await browser.storage.local.set({
    queue: state.queue,
    paused: state.paused,
    settings: state.settings,
  });
  broadcastState();
}

function broadcastState() {
  browser.runtime
    .sendMessage({
      type: "stateUpdated",
      queue: state.queue,
      paused: state.paused,
      pauseReason,
      updateSuggested,
      settings: state.settings,
      nativeStatus,
      cooldownUntil,
    })
    .catch(() => {
      // Sidebar may be closed; ignore
    });
}

function recordDownloadSuccess(url) {
  const host = getSourceHost(url);
  if (host) consecutiveFailures.delete(host);
}

function recordDownloadFailure(url) {
  const host = getSourceHost(url);
  if (!host) return false;
  const count = (consecutiveFailures.get(host) || 0) + 1;
  consecutiveFailures.set(host, count);
  if (count >= MAX_CONSECUTIVE_HOST_FAILURES) {
    state.paused = true;
    pauseReason = `Stopped after ${count} consecutive failures on ${host}.`;
    clearCooldown();
    return true;
  }
  return false;
}

// --- Native Messaging (yt-dlp) ---

function disconnectNative() {
  if (nativePort) {
    try {
      nativePort.disconnect();
    } catch {
      // ignore
    }
    nativePort = null;
  }
}

function ensureNativePort() {
  if (nativePort) return nativePort;

  try {
    const port = browser.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;

    port.onMessage.addListener((msg) => {
      handleNativeMessage(msg);
    });

    port.onDisconnect.addListener((p) => {
      const errMsg = (p && p.error && p.error.message) || browser.runtime.lastError?.message || "Native host disconnected";
      nativePort = null;
      nativeStatus = {
        connected: false,
        hostVersion: "",
        ytdlpVersion: null,
        deno: false,
        ffmpeg: false,
        error: errMsg,
      };

      const active = getActiveDownload(state.queue);
      if (active && active.backend === "yt-dlp") {
        const res = updateQueueItem(state.queue, active.id, {
          status: "failed",
          error: errMsg,
          speed: "",
          eta: "",
        });
        state.queue = res.queue;
        isProcessing = false;
        saveState().then(() => processQueue());
      } else {
        broadcastState();
      }
    });

    return port;
  } catch (err) {
    nativeStatus = {
      connected: false,
      ytdlpVersion: null,
      ffmpeg: false,
      error: err.message || String(err),
    };
    broadcastState();
    return null;
  }
}

function pingNativeHost() {
  const port = ensureNativePort();
  if (!port) return;
  try {
    port.postMessage({ type: "ping" });
  } catch (err) {
    nativeStatus = {
      connected: false,
      ytdlpVersion: null,
      ffmpeg: false,
      error: err.message || String(err),
    };
    broadcastState();
  }
}

async function handleNativeMessage(msg) {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "pong") {
    nativeStatus = {
      connected: true,
      hostVersion: msg.host_version || "",
      ytdlpVersion: msg.ytdlp_version || "unknown",
      deno: Boolean(msg.deno),
      ffmpeg: Boolean(msg.ffmpeg),
      error: msg.ytdlp_error || null,
    };
    broadcastState();
    return;
  }

  if (msg.type === "playlistExpanded" || msg.type === "playlistError") {
    const pending = pendingPlaylistRequests.get(msg.requestId);
    if (pending) {
      pendingPlaylistRequests.delete(msg.requestId);
      if (msg.type === "playlistExpanded") {
        pending.resolve(msg);
      } else {
        pending.reject(new Error(msg.error || "Failed to expand playlist"));
      }
    }
    return;
  }

  if (msg.type === "toolProgress") {
    browser.runtime
      .sendMessage({
        type: "toolProgress",
        requestId: msg.requestId,
        target: msg.target,
        statusLine: msg.statusLine || "",
      })
      .catch(() => {});
    return;
  }

  if (msg.type === "toolUpdated") {
    const pending = pendingToolUpdates.get(msg.requestId);
    if (msg.target === "yt-dlp" && msg.ok) {
      updateSuggested = false;
      broadcastState();
    }
    if (msg.target === "marf_host" && msg.ok) {
      disconnectNative();
      pingNativeHost();
    }
    if (pending) {
      pendingToolUpdates.delete(msg.requestId);
      pending.resolve(msg);
    }
    return;
  }

  const { id } = msg;
  if (!id) return;

  if (msg.type === "progress") {
    const patch = {
      progress: typeof msg.percent === "number" ? Math.min(100, Math.max(0, msg.percent)) : undefined,
      speed: msg.speed !== undefined ? msg.speed : undefined,
      eta: msg.eta !== undefined ? msg.eta : undefined,
      statusLine: msg.statusLine !== undefined ? msg.statusLine : undefined,
    };
    if (msg.filename) patch.filename = msg.filename;
    const cleanPatch = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    state.queue = updateQueueItem(state.queue, id, cleanPatch).queue;
    broadcastState();
    return;
  }

  if (msg.type === "completed") {
    const completedItem = state.queue.find((q) => q.id === id);
    if (completedItem) recordDownloadSuccess(completedItem.url);
    const patch = {
      status: "completed",
      progress: 100,
      speed: "",
      eta: "",
      error: null,
    };
    if (msg.filename) patch.filename = msg.filename;
    if (msg.filePath) patch.filePath = msg.filePath;
    if (msg.folderPath) patch.folderPath = msg.folderPath;
    state.queue = updateQueueItem(state.queue, id, patch).queue;
    isProcessing = false;
    await saveState();
    scheduleNextQueueItem();
    return;
  }

  if (msg.type === "cancelled") {
    state.queue = updateQueueItem(state.queue, id, {
      status: "cancelled",
      speed: "",
      eta: "",
    }).queue;
    isProcessing = false;
    await saveState();
    scheduleNextQueueItem();
    return;
  }

  if (msg.type === "error") {
    const failedItem = state.queue.find((q) => q.id === id);
    if (failedItem) recordDownloadFailure(failedItem.url);
    if (msg.updateSuggested) updateSuggested = true;
    state.queue = updateQueueItem(state.queue, id, {
      status: "failed",
      speed: "",
      eta: "",
      error: msg.error || "yt-dlp failed",
      command: msg.command || "",
      errorDetails: msg.details || "",
    }).queue;
    isProcessing = false;
    await saveState();
    scheduleNextQueueItem();
  }
}

// --- Queue Processor ---

function clearCooldown() {
  if (cooldownTimer) {
    clearTimeout(cooldownTimer);
    cooldownTimer = null;
  }
  cooldownUntil = 0;
}

function scheduleNextQueueItem() {
  clearCooldown();
  if (state.paused || isProcessing) return;
  if (!getNextQueued(state.queue)) {
    broadcastState();
    return;
  }

  const delaySec = Math.max(0, Number(state.settings.delayBetweenDownloadsSec) || 0);
  if (delaySec <= 0) {
    processQueue();
    return;
  }

  cooldownUntil = Date.now() + delaySec * 1000;
  broadcastState();
  cooldownTimer = setTimeout(() => {
    cooldownTimer = null;
    cooldownUntil = 0;
    processQueue();
  }, delaySec * 1000);
}

async function processQueue() {
  if (state.paused || isProcessing) return;
  if (cooldownUntil > Date.now()) return;
  if (getActiveDownload(state.queue)) return;

  const next = getNextQueued(state.queue);
  if (!next) return;

  isProcessing = true;
  state.queue = updateQueueItem(state.queue, next.id, {
    status: "downloading",
    progress: 0,
    error: null,
  }).queue;
  await saveState();

  if (next.backend === "yt-dlp") {
    const port = ensureNativePort();
    if (!port) {
      state.queue = updateQueueItem(state.queue, next.id, {
        status: "failed",
        error: nativeStatus.error || "Native host (marf_host) is not installed or unreachable",
      }).queue;
      isProcessing = false;
      await saveState();
      processQueue();
      return;
    }

    try {
      port.postMessage({
        type: "download",
        id: next.id,
        url: next.url,
        referer: isHttpUrl(next.pageUrl || "") ? next.pageUrl : "",
        title: next.title || "",
        outputDir: state.settings.ytdlpDir || DEFAULT_SETTINGS.ytdlpDir,
        playlistSubdir: next.playlistSubdir || "",
        format: state.settings.ytdlpFormat || DEFAULT_SETTINGS.ytdlpFormat,
        rateLimit: state.settings.ytdlpRateLimit || "",
        denoPath: state.settings.denoPath || "",
        useBrowserCookies: Boolean(state.settings.useBrowserCookies),
        useDownloadArchive: Boolean(state.settings.useDownloadArchive),
        extractMp3: Boolean(next.extractMp3),
        saveMetadata: state.settings.saveMetadataIndex !== false,
      });
    } catch (err) {
      state.queue = updateQueueItem(state.queue, next.id, {
        status: "failed",
        error: err.message || "Failed to send command to native host",
      }).queue;
      isProcessing = false;
      await saveState();
      processQueue();
    }
    return;
  }

  // Direct browser download
  try {
    const subfolder = sanitizeFilename(state.settings.directSubfolder || "").replace(/^\.+/, "");
    const safeName = sanitizeFilename(next.filename || deriveFilename(next.url, next.title));
    const targetPath = subfolder ? `${subfolder}/${safeName}` : safeName;

    const downloadId = await browser.downloads.download({
      url: next.url,
      filename: targetPath,
      conflictAction: "uniquify",
      saveAs: false,
    });

    state.queue = updateQueueItem(state.queue, next.id, {
      browserDownloadId: downloadId,
    }).queue;
    await saveState();
  } catch (err) {
    state.queue = updateQueueItem(state.queue, next.id, {
      status: "failed",
      error: err.message || "browser.downloads.download failed",
    }).queue;
    isProcessing = false;
    await saveState();
    processQueue();
  }
}

browser.downloads.onChanged.addListener(async (delta) => {
  const item = state.queue.find((q) => q.browserDownloadId === delta.id);
  if (!item) return;

  if (delta.state) {
    if (delta.state.current === "complete") {
      recordDownloadSuccess(item.url);
      state.queue = updateQueueItem(state.queue, item.id, {
        status: "completed",
        progress: 100,
        error: null,
      }).queue;
      isProcessing = false;
      await saveState();
      scheduleNextQueueItem();
      return;
    }
    if (delta.state.current === "interrupted") {
      const errCode = delta.error?.current || "INTERRUPTED";
      const isCancelled = errCode === "USER_CANCELED";
      if (!isCancelled && (errCode === "SERVER_FORBIDDEN" || errCode === "SERVER_UNAUTHORIZED") && nativePort) {
        // Retry CDN-protected direct downloads (e.g. Referer-gated video CDNs) via yt-dlp.
        state.queue = updateQueueItem(state.queue, item.id, {
          backend: "yt-dlp",
          status: "queued",
          progress: 0,
          error: null,
          browserDownloadId: null,
        }).queue;
        isProcessing = false;
        await saveState();
        processQueue();
        return;
      }
      if (!isCancelled) recordDownloadFailure(item.url);
      state.queue = updateQueueItem(state.queue, item.id, {
        status: isCancelled ? "cancelled" : "failed",
        error: isCancelled ? null : `Download interrupted (${errCode})`,
      }).queue;
      isProcessing = false;
      await saveState();
      scheduleNextQueueItem();
      return;
    }
  }

  // Update progress for direct downloads if available
  try {
    const [dl] = await browser.downloads.search({ id: delta.id });
    if (dl && dl.totalBytes > 0) {
      const pct = Math.round((dl.bytesReceived / dl.totalBytes) * 100);
      state.queue = updateQueueItem(state.queue, item.id, { progress: pct }).queue;
      broadcastState();
    }
  } catch {
    // ignore
  }
});

// --- Network Media Sniffer ---

browser.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || !isHttpUrl(details.url)) return;
    if (details.type === "main_frame") return;
    if (isMediaSegmentUrl(details.url)) return;

    let contentType = "";
    let contentLength = 0;
    let totalRangeSize = 0;
    for (const h of details.responseHeaders || []) {
      const name = h.name.toLowerCase();
      if (name === "content-type" && h.value) contentType = h.value;
      if (name === "content-length" && h.value) contentLength = parseInt(h.value, 10) || 0;
      if (name === "content-range" && h.value) {
        const match = h.value.match(/\/(\d+)$/);
        if (match) totalRangeSize = parseInt(match[1], 10) || 0;
      }
    }

    const { kind, isStream } = classifyMedia(details.url, contentType);
    if (!kind) return;

    const effectiveSize = totalRangeSize || contentLength;

    let map = tabMedia.get(details.tabId);
    if (!map) {
      map = new Map();
      tabMedia.set(details.tabId, map);
    }
    if (map.size >= MAX_SNIFFED_PER_TAB && !map.has(details.url)) return;

    map.set(details.url, {
      url: details.url,
      kind,
      isStream,
      mimeType: contentType.split(";")[0].trim(),
      size: effectiveSize,
      filename: deriveFilename(details.url, "", contentType),
      source: "network",
    });
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    tabMedia.delete(tabId);
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

// --- Tab Scanning ---

async function scanActiveTab(explicitTabId = null) {
  let tab;
  if (explicitTabId != null) {
    tab = await browser.tabs.get(explicitTabId);
  } else {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    tab = tabs[0];
  }

  if (!tab || !tab.id) {
    return { pageUrl: "", pageTitle: "", items: [] };
  }

  let domResult = { pageUrl: tab.url || "", pageTitle: tab.title || "", items: [] };
  if (isHttpUrl(tab.url || "")) {
    try {
      const results = await browser.tabs.executeScript(tab.id, { file: "/content.js" });
      if (results && results[0]) {
        domResult = results[0];
      }
    } catch {
      // Restricted page (e.g. about:, addons.mozilla.org); fall back to network sniffed items
    }
  }

  const merged = new Map();
  const pageUrl = domResult.pageUrl || tab.url || "";
  const pageTitle = domResult.pageTitle || tab.title || "";

  // If page has an active MSE <video> player, surface page via yt-dlp
  if (domResult.mseVideo && isHttpUrl(pageUrl)) {
    merged.set(pageUrl, {
      url: pageUrl,
      kind: "video",
      isStream: true,
      backend: "yt-dlp",
      mimeType: "video/mp4",
      size: 0,
      width: domResult.mseVideo.width || 0,
      height: domResult.mseVideo.height || 0,
      title: domResult.mseVideo.title || pageTitle || pageUrl,
      filename: sanitizeFilename(pageTitle || "page-video"),
      source: "mse-page",
    });
  }

  // Add network-sniffed items
  const sniffed = tabMedia.get(tab.id);
  if (sniffed) {
    for (const [url, item] of sniffed.entries()) {
      merged.set(url, { ...item, title: item.filename });
    }
  }

  // Merge DOM items
  for (const domItem of domResult.items || []) {
    const classified = classifyMedia(domItem.url, "", domItem.kind);
    const existing = merged.get(domItem.url);
    const kind = existing?.kind || classified.kind || domItem.kind || "image";
    const isStream = existing?.isStream || Boolean(domItem.isStream) || classified.isStream;
    const filename =
      existing?.filename ||
      (isStream && domItem.title ? sanitizeFilename(domItem.title) : deriveFilename(domItem.url, domItem.title));
    merged.set(domItem.url, {
      url: domItem.url,
      kind,
      isStream,
      mimeType: existing?.mimeType || "",
      size: existing?.size || 0,
      width: domItem.width || 0,
      height: domItem.height || 0,
      title: domItem.title || existing?.title || filename,
      filename,
      source: existing ? "network+dom" : domItem.source || "dom",
    });
  }

  return {
    tabId: tab.id,
    pageUrl,
    pageTitle,
    items: Array.from(merged.values()),
  };
}

// --- Toolbar Button ---

browser.browserAction.onClicked.addListener(() => {
  browser.sidebarAction.toggle();
});

// --- Runtime Message Handler ---

browser.runtime.onMessage.addListener((msg) => {
  if (!msg || !msg.type) return undefined;

  switch (msg.type) {
    case "getState":
      return Promise.resolve({
        queue: state.queue,
        paused: state.paused,
        pauseReason,
        updateSuggested,
        settings: state.settings,
        nativeStatus,
        cooldownUntil,
      });

    case "dismissUpdatePrompt":
      updateSuggested = false;
      broadcastState();
      return Promise.resolve({ ok: true });

    case "installTool":
    case "updateTool": {
      const port = ensureNativePort();
      if (!port) {
        return Promise.reject(new Error(nativeStatus.error || "Native host (marf_host) is not connected"));
      }
      const requestId = `upd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingToolUpdates.delete(requestId);
          reject(new Error("Timed out waiting for tool operation"));
        }, 185000);

        pendingToolUpdates.set(requestId, {
          resolve: (res) => {
            clearTimeout(timer);
            resolve(res);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });

        try {
          port.postMessage({
            type: msg.type,
            requestId,
            target: msg.target || "yt-dlp",
            channel: msg.channel || "stable",
            denoPath: state.settings.denoPath || "",
          });
        } catch (err) {
          clearTimeout(timer);
          pendingToolUpdates.delete(requestId);
          reject(err);
        }
      });
    }

    case "expandPlaylist": {
      const port = ensureNativePort();
      if (!port) {
        return Promise.reject(new Error(nativeStatus.error || "Native host (marf_host) is not connected"));
      }
      const requestId = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingPlaylistRequests.delete(requestId);
          reject(new Error("Timed out expanding playlist"));
        }, 185000);

        pendingPlaylistRequests.set(requestId, {
          resolve: (res) => {
            clearTimeout(timer);
            resolve(res);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });

        try {
          port.postMessage({
            type: "expandPlaylist",
            requestId,
            url: msg.url,
            useBrowserCookies: Boolean(state.settings.useBrowserCookies),
            denoPath: state.settings.denoPath || "",
          });
        } catch (err) {
          clearTimeout(timer);
          pendingPlaylistRequests.delete(requestId);
          reject(err);
        }
      }).then(async (res) => {
        const playlistSubdir = res.title ? sanitizeFilename(res.title) : "";
        const entries = (res.entries || []).map((entry) => ({
          url: entry.url,
          pageUrl: msg.url,
          title: entry.title,
          filename: sanitizeFilename(entry.title),
          playlistSubdir,
          kind: "video",
          isStream: true,
          extractMp3: Boolean(msg.extractMp3),
          backend: "yt-dlp",
        }));
        const enq = enqueueItems(state.queue, entries);
        state.queue = enq.queue;
        await saveState();
        processQueue();
        return {
          playlistTitle: res.title || "",
          total: entries.length,
          added: enq.added.length,
        };
      });
    }

    case "scanTab":
      return scanActiveTab(msg.tabId ?? null);

    case "enqueue": {
      const candidates = (msg.items || []).map((item) => {
        const extractMp3 = Boolean(item.extractMp3);
        const backend = extractMp3 || prefersYtDlp(item.url)
          ? "yt-dlp"
          : item.backend || (item.isStream || item.kind === "page" ? "yt-dlp" : "direct");
        return {
          ...item,
          extractMp3,
          backend,
          filename: item.filename || deriveFilename(item.url, item.title, item.mimeType),
        };
      });
      const res = enqueueItems(state.queue, candidates);
      state.queue = res.queue;
      return saveState().then(() => {
        processQueue();
        return { added: res.added.length, queue: state.queue };
      });
    }

    case "togglePause":
      state.paused = !state.paused;
      clearCooldown();
      if (!state.paused) {
        pauseReason = "";
        consecutiveFailures.clear();
      }
      return saveState().then(() => {
        if (!state.paused) processQueue();
        return { paused: state.paused };
      });

    case "cancelItem": {
      const target = state.queue.find((q) => q.id === msg.id);
      if (!target) return Promise.resolve({ ok: false });

      if (target.status === "downloading") {
        if (target.backend === "direct" && target.browserDownloadId != null) {
          return browser.downloads.cancel(target.browserDownloadId).catch(() => {});
        }
        if (target.backend === "yt-dlp" && nativePort) {
          nativePort.postMessage({ type: "cancel", id: target.id });
          return Promise.resolve({ ok: true });
        }
      }
      state.queue = updateQueueItem(state.queue, msg.id, { status: "cancelled" }).queue;
      return saveState().then(() => ({ ok: true }));
    }

    case "retryItem":
      state.queue = updateQueueItem(state.queue, msg.id, {
        status: "queued",
        progress: 0,
        speed: "",
        eta: "",
        error: null,
        command: "",
        errorDetails: "",
        browserDownloadId: null,
      }).queue;
      return saveState().then(() => {
        processQueue();
        return { ok: true };
      });

    case "retryFailed":
      state.queue = retryFailedItems(state.queue);
      return saveState().then(() => {
        processQueue();
        return { ok: true };
      });

    case "clearCompleted":
      state.queue = clearCompletedItems(state.queue);
      return saveState().then(() => ({ ok: true }));

    case "clearQueue": {
      clearCooldown();
      pauseReason = "";
      consecutiveFailures.clear();
      const active = getActiveDownload(state.queue);
      if (active) {
        if (active.backend === "yt-dlp" && nativePort) {
          nativePort.postMessage({ type: "cancel", id: active.id });
          // Keep isProcessing = true until marf_host emits "cancelled" so the next job cannot race.
        } else {
          if (active.backend === "direct" && active.browserDownloadId != null) {
            browser.downloads.cancel(active.browserDownloadId).catch(() => {});
          }
          isProcessing = false;
        }
      }
      state.queue = [];
      return saveState().then(() => ({ ok: true }));
    }

    case "removeItem": {
      const target = state.queue.find((q) => q.id === msg.id);
      let waitForNativeCancel = false;
      if (target && target.status === "downloading") {
        if (target.backend === "yt-dlp" && nativePort) {
          nativePort.postMessage({ type: "cancel", id: target.id });
          waitForNativeCancel = true;
        } else {
          if (target.backend === "direct" && target.browserDownloadId != null) {
            browser.downloads.cancel(target.browserDownloadId).catch(() => {});
          }
          isProcessing = false;
        }
      }
      state.queue = removeQueueItem(state.queue, msg.id);
      return saveState().then(() => {
        if (!waitForNativeCancel) processQueue();
        return { ok: true };
      });
    }

    case "updateSettings":
      state.settings = { ...DEFAULT_SETTINGS, ...state.settings, ...(msg.settings || {}) };
      return saveState().then(() => ({ settings: state.settings }));

    case "pingNative":
      disconnectNative();
      pingNativeHost();
      return Promise.resolve({ ok: true });

    case "openDownloadFolder":
      if (nativePort) {
        try {
          nativePort.postMessage({
            type: "openFolder",
            outputDir: state.settings.ytdlpDir || DEFAULT_SETTINGS.ytdlpDir,
          });
          return Promise.resolve({ ok: true });
        } catch {
          // fall through to browser.downloads.showDefaultFolder
        }
      }
      browser.downloads.showDefaultFolder();
      return Promise.resolve({ ok: true });

    case "openItemFile": {
      const target = state.queue.find((q) => q.id === msg.id);
      if (!target) return Promise.resolve({ ok: false });
      if (target.backend === "direct" && target.browserDownloadId != null) {
        return browser.downloads
          .open(target.browserDownloadId)
          .catch(() => browser.downloads.show(target.browserDownloadId))
          .then(() => ({ ok: true }))
          .catch(() => ({ ok: false }));
      }
      if (nativePort) {
        nativePort.postMessage({
          type: "openFile",
          filePath: target.filePath || "",
          folderPath: target.folderPath || state.settings.ytdlpDir || DEFAULT_SETTINGS.ytdlpDir,
        });
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve({ ok: false });
    }

    case "openItemFolder": {
      const target = state.queue.find((q) => q.id === msg.id);
      if (!target) return Promise.resolve({ ok: false });
      if (target.backend === "direct" && target.browserDownloadId != null) {
        return browser.downloads
          .show(target.browserDownloadId)
          .then(() => ({ ok: true }))
          .catch(() => ({ ok: false }));
      }
      if (nativePort) {
        nativePort.postMessage({
          type: "openFolder",
          outputDir: target.folderPath || state.settings.ytdlpDir || DEFAULT_SETTINGS.ytdlpDir,
        });
        return Promise.resolve({ ok: true });
      }
      browser.downloads.showDefaultFolder();
      return Promise.resolve({ ok: true });
    }

    default:
      return undefined;
  }
});

// --- Context Menus ---

function setupContextMenus() {
  if (!browser.menus) return;
  browser.menus.removeAll().then(() => {
    browser.menus.create({
      id: "dlv-open-sidebar",
      title: "Open Media Archiver Sidebar",
      contexts: ["page", "selection", "image", "video", "audio", "link"],
    });
    browser.menus.create({
      id: "dlv-archive-item",
      title: "Archive This Item",
      contexts: ["image", "video", "audio", "link"],
    });
  }).catch(() => {});
}

if (browser.menus) {
  browser.menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === "dlv-open-sidebar") {
      browser.sidebarAction.open().catch(() => {});
      return;
    }
    if (info.menuItemId !== "dlv-archive-item") return;

    const pageUrl = tab?.url || "";
    const pageTitle = tab?.title || "";
    let item = null;

    if ((info.mediaType === "image" || info.mediaType === "video" || info.mediaType === "audio") && isHttpUrl(info.srcUrl || "")) {
      item = {
        url: info.srcUrl,
        pageUrl,
        title: pageTitle || deriveFilename(info.srcUrl),
        filename: deriveFilename(info.srcUrl, pageTitle),
        kind: info.mediaType,
        backend: "direct",
      };
    } else if (info.linkUrl && isHttpUrl(info.linkUrl)) {
      const classified = classifyMedia(info.linkUrl);
      const isDirectFile = Boolean(classified.kind && !classified.isStream);
      item = {
        url: info.linkUrl,
        pageUrl,
        title: info.linkText || pageTitle || deriveFilename(info.linkUrl),
        filename: deriveFilename(info.linkUrl, info.linkText || pageTitle),
        kind: classified.kind || "page",
        isStream: !isDirectFile,
        backend: isDirectFile ? "direct" : "yt-dlp",
      };
    }

    if (!item) {
      // Fallback for blob: MSE players or non-http URLs: open sidebar so user can inspect detected items.
      browser.sidebarAction.open().catch(() => {});
      return;
    }

    const res = enqueueItems(state.queue, [item]);
    state.queue = res.queue;
    saveState().then(() => processQueue());
  });
}

// --- Startup Initialization ---

async function init() {
  const stored = await browser.storage.local.get(["queue", "paused", "settings"]);
  state.settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
  state.paused = Boolean(stored.paused);
  const rawQueue = Array.isArray(stored.queue) ? stored.queue : [];
  const recovered = recoverInterrupted(rawQueue, state.settings.autoResumeOnStartup);
  state.queue = recovered.queue;

  if (recovered.changed) {
    await saveState();
  }

  setupContextMenus();
  pingNativeHost();
  processQueue();
}

init();
