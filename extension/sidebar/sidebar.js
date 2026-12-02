import { extractYouTubePlaylistInfo, formatBytes, isHttpUrl, isVersionOlder } from "../shared/media-utils.js";

const MIN_HOST_VERSION = "1.0.10";

let appState = {
  queue: [],
  paused: false,
  pauseReason: "",
  updateSuggested: false,
  settings: {},
  nativeStatus: { connected: false },
  cooldownUntil: 0,
};

let pageData = {
  pageUrl: "",
  pageTitle: "",
  items: [],
};

let activeKindFilter = "all";
let searchQuery = "";
let hideTiny = true;
let minVideoBytes = 262144; // 256 KB default
const expandedFailedIds = new Set();

// --- DOM Elements ---
const nativeStatusBtn = document.getElementById("nativeStatusBtn");
const nativeStatusText = document.getElementById("nativeStatusText");
const downloadPageBtn = document.getElementById("downloadPageBtn");
const downloadPageMp3Btn = document.getElementById("downloadPageMp3Btn");
const rescanBtn = document.getElementById("rescanBtn");
const playlistActionsEl = document.getElementById("playlistActions");
const queuePlaylistBtn = document.getElementById("queuePlaylistBtn");
const queuePlaylistMp3Btn = document.getElementById("queuePlaylistMp3Btn");

const setupBanner = document.getElementById("setupBanner");
const setupBannerText = document.getElementById("setupBannerText");
const setupUpdateHostBtn = document.getElementById("setupUpdateHostBtn");
const setupDownloadHostLink = document.getElementById("setupDownloadHostLink");
const setupOpenSettingsBtn = document.getElementById("setupOpenSettingsBtn");
const setupRecheckBtn = document.getElementById("setupRecheckBtn");
const setupDismissBtn = document.getElementById("setupDismissBtn");
let setupBannerDismissed = false;

const tabButtons = document.querySelectorAll(".tab");
const tabPanels = document.querySelectorAll(".tab-panel");
const mediaCountBadge = document.getElementById("mediaCountBadge");
const queueCountBadge = document.getElementById("queueCountBadge");

const kindFilterButtons = document.querySelectorAll("#kindFilters .pill");
const searchInput = document.getElementById("searchInput");
const minVideoSizeSelect = document.getElementById("minVideoSizeSelect");
const hideTinyCheckbox = document.getElementById("hideTinyCheckbox");
const pageTitleLabel = document.getElementById("pageTitleLabel");
const downloadAllBtn = document.getElementById("downloadAllBtn");
const mediaListEl = document.getElementById("mediaList");

const pauseBtn = document.getElementById("pauseBtn");
const retryFailedBtn = document.getElementById("retryFailedBtn");
const clearCompletedBtn = document.getElementById("clearCompletedBtn");
const clearAllBtn = document.getElementById("clearAllBtn");
const openFolderBtn = document.getElementById("openFolderBtn");
const pauseReasonBanner = document.getElementById("pauseReasonBanner");
const updatePromptBanner = document.getElementById("updatePromptBanner");
const promptUpdateYtdlpBtn = document.getElementById("promptUpdateYtdlpBtn");
const promptUpdateNightlyBtn = document.getElementById("promptUpdateNightlyBtn");
const dismissUpdatePromptBtn = document.getElementById("dismissUpdatePromptBtn");
const cooldownBanner = document.getElementById("cooldownBanner");
const queueListEl = document.getElementById("queueList");

const settingsForm = document.getElementById("settingsForm");
const ytdlpDirInput = document.getElementById("ytdlpDirInput");
const ytdlpFormatSelect = document.getElementById("ytdlpFormatSelect");
const ytdlpRateLimitSelect = document.getElementById("ytdlpRateLimitSelect");
const delayBetweenDownloadsSelect = document.getElementById("delayBetweenDownloadsSelect");
const denoPathInput = document.getElementById("denoPathInput");
const directSubfolderInput = document.getElementById("directSubfolderInput");
const autoResumeCheckbox = document.getElementById("autoResumeCheckbox");
const useBrowserCookiesCheckbox = document.getElementById("useBrowserCookiesCheckbox");
const useDownloadArchiveCheckbox = document.getElementById("useDownloadArchiveCheckbox");
const saveMetadataCheckbox = document.getElementById("saveMetadataCheckbox");
const settingsSavedMsg = document.getElementById("settingsSavedMsg");
const toolBadgeYtdlp = document.getElementById("toolBadgeYtdlp");
const toolBadgeDeno = document.getElementById("toolBadgeDeno");
const toolBadgeFfmpeg = document.getElementById("toolBadgeFfmpeg");
const updateYtdlpBtn = document.getElementById("updateYtdlpBtn");
const updateYtdlpNightlyBtn = document.getElementById("updateYtdlpNightlyBtn");
const updateDenoBtn = document.getElementById("updateDenoBtn");
const updateFfmpegBtn = document.getElementById("updateFfmpegBtn");
const installYtdlpBtn = document.getElementById("installYtdlpBtn");
const installDenoBtn = document.getElementById("installDenoBtn");
const installFfmpegBtn = document.getElementById("installFfmpegBtn");
const toolUpdateOutput = document.getElementById("toolUpdateOutput");

// --- Helpers ---

function getFilteredMedia() {
  const minDim = appState.settings.minImageDimension || 100;
  const q = searchQuery.trim().toLowerCase();

  return (pageData.items || []).filter((item) => {
    if (activeKindFilter !== "all" && item.kind !== activeKindFilter) {
      return false;
    }
    if (hideTiny) {
      if (item.kind === "image") {
        if (item.width > 0 && item.height > 0 && item.width < minDim && item.height < minDim) {
          return false;
        }
        if (item.width === 0 && item.height === 0 && item.size > 0 && item.size < 15 * 1024) {
          return false;
        }
      } else if (item.kind === "video" && !item.isStream && item.source !== "mse-page") {
        if (item.width > 0 && item.height > 0 && (item.width < 120 || item.height < 90)) {
          return false;
        }
      }
    }
    if (minVideoBytes > 0 && (item.kind === "video" || item.kind === "audio") && !item.isStream && item.source !== "mse-page") {
      if (item.size > 0 && item.size < minVideoBytes) {
        return false;
      }
    }
    if (q) {
      const hay = `${item.filename || ""} ${item.title || ""} ${item.url || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function getQueueItemForUrl(url) {
  // Prefer active/queued item over completed/failed
  const matches = appState.queue.filter((q) => q.url === url);
  if (matches.length === 0) return null;
  return (
    matches.find((q) => q.status === "downloading" || q.status === "queued") ||
    matches[matches.length - 1]
  );
}

// --- Renderers ---

function setToolBadge(el, label, isReady) {
  el.classList.toggle("status-online", isReady);
  el.classList.toggle("status-offline", !isReady);
  el.lastElementChild.textContent = label;
}

function renderHeader() {
  const ns = appState.nativeStatus || {};
  if (ns.connected) {
    nativeStatusBtn.classList.add("status-online");
    nativeStatusBtn.classList.remove("status-offline");
    nativeStatusText.textContent = ns.ytdlpVersion ? `yt-dlp ${ns.ytdlpVersion}` : "host ready (no yt-dlp)";
    const hostVer = ns.hostVersion ? ` v${ns.hostVersion}` : "";
    nativeStatusBtn.title = `Connected to marf_host${hostVer} (deno: ${ns.deno ? "yes" : "no"}, ffmpeg: ${ns.ffmpeg ? "yes" : "no"}). Click to re-check.`;
  } else {
    nativeStatusBtn.classList.remove("status-online");
    nativeStatusBtn.classList.add("status-offline");
    nativeStatusText.textContent = "yt-dlp offline";
    nativeStatusBtn.title = ns.error
      ? `Native host error: ${ns.error}. Run the native host installer and click to retry.`
      : "Native host not connected. Run the native host installer and click to retry.";
  }

  setToolBadge(
    toolBadgeYtdlp,
    ns.connected && ns.ytdlpVersion ? `yt-dlp: ${ns.ytdlpVersion}` : "yt-dlp: Missing",
    Boolean(ns.connected && ns.ytdlpVersion)
  );
  setToolBadge(toolBadgeDeno, ns.connected && ns.deno ? "Deno: Ready" : "Deno: Missing", Boolean(ns.connected && ns.deno));
  setToolBadge(
    toolBadgeFfmpeg,
    ns.connected && ns.ffmpeg ? "FFmpeg: Ready" : "FFmpeg: Missing",
    Boolean(ns.connected && ns.ffmpeg)
  );

  downloadPageBtn.disabled = !isHttpUrl(pageData.pageUrl);
  downloadPageMp3Btn.disabled = !isHttpUrl(pageData.pageUrl);

  const plInfo = extractYouTubePlaylistInfo(pageData.pageUrl);
  playlistActionsEl.hidden = !plInfo;

  renderSetupBanner(ns);
}

function renderSetupBanner(ns) {
  if (setupBannerDismissed) {
    setupBanner.hidden = true;
    return;
  }

  if (!ns.connected) {
    setupBanner.hidden = false;
    setupBannerText.textContent =
      "Direct image/video downloads work now. For streaming sites & playlists, install the helper app (marf_host) from GitHub Releases:";
    setupUpdateHostBtn.hidden = true;
    setupDownloadHostLink.hidden = false;
    setupRecheckBtn.hidden = false;
    setupOpenSettingsBtn.hidden = true;
    return;
  }

  if (isVersionOlder(ns.hostVersion, MIN_HOST_VERSION)) {
    setupBanner.hidden = false;
    const curLabel = ns.hostVersion ? `v${ns.hostVersion}` : "older version";
    setupBannerText.textContent = `Helper app update available (${curLabel} -> v${MIN_HOST_VERSION}). Update the binary directly:`;
    setupUpdateHostBtn.hidden = false;
    setupDownloadHostLink.hidden = true;
    setupRecheckBtn.hidden = true;
    setupOpenSettingsBtn.hidden = true;
    return;
  }

  const missing = [];
  if (!ns.ytdlpVersion) missing.push("yt-dlp");
  if (!ns.deno) missing.push("Deno");
  if (!ns.ffmpeg) missing.push("FFmpeg");

  if (missing.length > 0) {
    setupBanner.hidden = false;
    setupBannerText.textContent = `Almost ready! Open Settings and click Download for: ${missing.join(", ")}.`;
    setupUpdateHostBtn.hidden = true;
    setupDownloadHostLink.hidden = true;
    setupRecheckBtn.hidden = true;
    setupOpenSettingsBtn.hidden = false;
    return;
  }

  setupBanner.hidden = true;
}

function renderMediaList() {
  const filtered = getFilteredMedia();
  mediaCountBadge.textContent = String(filtered.length);
  pageTitleLabel.textContent = pageData.pageTitle || pageData.pageUrl || "No active page";
  pageTitleLabel.title = pageData.pageUrl || "";

  downloadAllBtn.textContent = `Download All (${filtered.length})`;
  downloadAllBtn.disabled = filtered.length === 0;

  mediaListEl.textContent = "";

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = isHttpUrl(pageData.pageUrl)
      ? "No matching media detected on this page yet. Try playing a video, scrolling, clicking Rescan, or using 'Download Page (yt-dlp)' above."
      : "Open an http/https web page to scan for media.";
    mediaListEl.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const card = document.createElement("div");
    card.className = "card";

    // Thumbnail / Type box
    const thumb = document.createElement("div");
    thumb.className = "thumb";
    if (item.kind === "image") {
      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.loading = "lazy";
      thumb.appendChild(img);
    } else {
      thumb.textContent = item.isStream ? "HLS" : item.kind || "MEDIA";
    }
    card.appendChild(thumb);

    // Body
    const body = document.createElement("div");
    body.className = "card-body";

    const titleEl = document.createElement("div");
    titleEl.className = "card-title";
    titleEl.textContent = item.title || item.filename || item.url;
    titleEl.title = item.url;
    body.appendChild(titleEl);

    const metaEl = document.createElement("div");
    metaEl.className = "card-meta";

    const kindTag = document.createElement("span");
    kindTag.className = "tag";
    kindTag.textContent = item.isStream ? "yt-dlp stream" : item.kind;
    metaEl.appendChild(kindTag);

    if (item.width > 0 && item.height > 0) {
      const dim = document.createElement("span");
      dim.textContent = `${item.width}x${item.height}`;
      metaEl.appendChild(dim);
    }

    if (item.size > 0) {
      const sz = document.createElement("span");
      sz.textContent = formatBytes(item.size);
      metaEl.appendChild(sz);
    }

    body.appendChild(metaEl);
    card.appendChild(body);

    // Action buttons
    const actionsEl = document.createElement("div");
    actionsEl.className = "card-actions";

    const btn = document.createElement("button");
    btn.className = "btn btn-sm";
    const qItem = getQueueItemForUrl(item.url);

    if (qItem && (qItem.status === "queued" || qItem.status === "downloading")) {
      btn.classList.add("btn-secondary");
      btn.disabled = true;
      btn.textContent = qItem.status === "downloading" ? `${Math.round(qItem.progress || 0)}%` : "Queued";
    } else {
      btn.classList.add("btn-primary");
      btn.textContent = qItem && qItem.status === "completed" ? "Again" : "Download";
      btn.addEventListener("click", () => {
        enqueueMediaItems([item]);
      });
    }
    actionsEl.appendChild(btn);

    if (item.kind === "video") {
      const mp3Btn = document.createElement("button");
      mp3Btn.className = "btn btn-secondary btn-sm";
      mp3Btn.textContent = "+ MP3";
      mp3Btn.title = "Download video and extract MP3 audio (keeps video)";
      mp3Btn.addEventListener("click", () => {
        enqueueMediaItems([{ ...item, extractMp3: true, backend: "yt-dlp" }]);
      });
      actionsEl.appendChild(mp3Btn);
    }

    card.appendChild(actionsEl);
    mediaListEl.appendChild(card);
  }
}

function renderCooldownBanner() {
  const remainingMs = (appState.cooldownUntil || 0) - Date.now();
  if (remainingMs > 0 && !appState.paused) {
    const secs = Math.ceil(remainingMs / 1000);
    cooldownBanner.hidden = false;
    cooldownBanner.textContent = `Next download in ${secs}s...`;
  } else {
    cooldownBanner.hidden = true;
    cooldownBanner.textContent = "";
  }
}

function renderQueueList() {
  const queue = appState.queue || [];
  const activeCount = queue.filter((q) => q.status === "queued" || q.status === "downloading").length;
  queueCountBadge.textContent = activeCount > 0 ? `${activeCount}/${queue.length}` : String(queue.length);

  pauseBtn.textContent = appState.paused ? "Resume" : "Pause";
  if (appState.paused && appState.pauseReason) {
    pauseReasonBanner.hidden = false;
    pauseReasonBanner.textContent = `${appState.pauseReason} Click Resume to continue.`;
  } else {
    pauseReasonBanner.hidden = true;
    pauseReasonBanner.textContent = "";
  }
  updatePromptBanner.hidden = !appState.updateSuggested;
  renderCooldownBanner();
  queueListEl.textContent = "";

  if (queue.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Your download queue is empty. Enqueue media from the Media tab or click 'Download Page (yt-dlp)'.";
    queueListEl.appendChild(empty);
    return;
  }

  // Show newest / active first or in queue order (reverse completed? FIFO is clearest)
  for (const item of queue) {
    const card = document.createElement("div");
    card.className = "card queue-card";

    const topRow = document.createElement("div");
    topRow.className = "queue-row-top";

    const titleEl = document.createElement("div");
    titleEl.className = "card-title";
    titleEl.textContent = item.filename || item.title || item.url;
    titleEl.title = item.url;
    topRow.appendChild(titleEl);

    const statusTag = document.createElement("span");
    statusTag.className = `tag tag-${item.status}`;
    statusTag.textContent = item.status;
    topRow.appendChild(statusTag);
    card.appendChild(topRow);

    if (item.status === "downloading" || item.status === "completed" || item.progress > 0) {
      const track = document.createElement("div");
      track.className = "progress-track";
      const fill = document.createElement("div");
      fill.className = item.status === "completed" ? "progress-fill progress-complete" : "progress-fill";
      const pct = item.status === "completed" ? 100 : Math.min(100, Math.max(0, item.progress || 0));
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      card.appendChild(track);
    }

    if (item.status === "downloading" && item.statusLine) {
      const statusEl = document.createElement("div");
      statusEl.className = "status-line";
      statusEl.textContent = item.statusLine;
      statusEl.title = item.statusLine;
      card.appendChild(statusEl);
    }

    if (item.error) {
      const errEl = document.createElement("div");
      errEl.className = "error-text";
      errEl.textContent = item.error;
      card.appendChild(errEl);
    }

    if (item.status === "failed" && (item.command || item.errorDetails)) {
      card.classList.add("queue-card-expandable");
      const isExpanded = expandedFailedIds.has(item.id);
      const hintEl = document.createElement("div");
      hintEl.className = "error-hint";
      hintEl.textContent = isExpanded ? "Click card to hide command & log" : "Click card to show command & log";
      card.appendChild(hintEl);

      if (isExpanded) {
        const detailsWrap = document.createElement("div");
        detailsWrap.className = "error-details-wrap";

        const detailsEl = document.createElement("pre");
        detailsEl.className = "error-details";
        const parts = [];
        if (item.command) parts.push(`Command:\n${item.command}`);
        if (item.errorDetails) parts.push(`Output:\n${item.errorDetails}`);
        const fullText = parts.join("\n\n");
        detailsEl.textContent = fullText;

        const copyRow = document.createElement("div");
        copyRow.className = "error-copy-row";

        if (item.command) {
          const copyCmdBtn = document.createElement("button");
          copyCmdBtn.className = "btn btn-secondary btn-sm";
          copyCmdBtn.type = "button";
          copyCmdBtn.textContent = "Copy Command";
          copyCmdBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            try {
              await navigator.clipboard.writeText(item.command);
              copyCmdBtn.textContent = "Copied!";
              setTimeout(() => {
                copyCmdBtn.textContent = "Copy Command";
              }, 1500);
            } catch {
              copyCmdBtn.textContent = "Copy failed";
            }
          });
          copyRow.appendChild(copyCmdBtn);
        }

        const copyAllBtn = document.createElement("button");
        copyAllBtn.className = "btn btn-secondary btn-sm";
        copyAllBtn.type = "button";
        copyAllBtn.textContent = "Copy All";
        copyAllBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          try {
            await navigator.clipboard.writeText(fullText);
            copyAllBtn.textContent = "Copied!";
            setTimeout(() => {
              copyAllBtn.textContent = "Copy All";
            }, 1500);
          } catch {
            copyAllBtn.textContent = "Copy failed";
          }
        });
        copyRow.appendChild(copyAllBtn);

        detailsWrap.appendChild(copyRow);
        detailsWrap.appendChild(detailsEl);
        card.appendChild(detailsWrap);
      }

      card.addEventListener("click", (e) => {
        if (e.target.closest("button, pre, .error-details-wrap")) return;
        if (expandedFailedIds.has(item.id)) {
          expandedFailedIds.delete(item.id);
        } else {
          expandedFailedIds.add(item.id);
        }
        renderQueueList();
      });
    }

    const bottomRow = document.createElement("div");
    bottomRow.className = "queue-row-actions";

    const metaEl = document.createElement("div");
    metaEl.className = "card-meta";
    const backendTag = document.createElement("span");
    backendTag.className = "tag";
    backendTag.textContent = item.backend;
    metaEl.appendChild(backendTag);

    if (item.extractMp3) {
      const mp3Tag = document.createElement("span");
      mp3Tag.className = "tag";
      mp3Tag.textContent = "+ MP3";
      metaEl.appendChild(mp3Tag);
    }

    if (item.status === "downloading") {
      const info = [
        item.progress != null ? `${Math.round(item.progress)}%` : "",
        item.speed || "",
        item.eta ? `ETA ${item.eta}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (info) {
        const span = document.createElement("span");
        span.textContent = info;
        metaEl.appendChild(span);
      }
    }
    bottomRow.appendChild(metaEl);

    const btns = document.createElement("div");
    btns.style.display = "flex";
    btns.style.gap = "4px";

    if (item.status === "queued" || item.status === "downloading") {
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "btn btn-secondary btn-sm";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        browser.runtime.sendMessage({ type: "cancelItem", id: item.id });
      });
      btns.appendChild(cancelBtn);
    } else if (item.status === "failed" || item.status === "cancelled") {
      const retryBtn = document.createElement("button");
      retryBtn.className = "btn btn-primary btn-sm";
      retryBtn.textContent = "Retry";
      retryBtn.addEventListener("click", () => {
        browser.runtime.sendMessage({ type: "retryItem", id: item.id });
      });
      btns.appendChild(retryBtn);
    } else if (item.status === "completed") {
      const openBtn = document.createElement("button");
      openBtn.className = "btn btn-primary btn-sm";
      openBtn.textContent = "Open";
      openBtn.title = "Open downloaded file";
      openBtn.addEventListener("click", () => {
        if (item.backend === "direct" && item.browserDownloadId != null) {
          // downloads.open() requires a direct user-input handler in the UI context.
          browser.downloads.open(item.browserDownloadId).catch(() => {
            browser.downloads.show(item.browserDownloadId).catch(() => {});
          });
          return;
        }
        browser.runtime.sendMessage({ type: "openItemFile", id: item.id });
      });
      btns.appendChild(openBtn);

      const folderBtn = document.createElement("button");
      folderBtn.className = "btn btn-secondary btn-sm";
      folderBtn.textContent = "Folder";
      folderBtn.title = "Show in folder";
      folderBtn.addEventListener("click", () => {
        if (item.backend === "direct" && item.browserDownloadId != null) {
          browser.downloads.show(item.browserDownloadId).catch(() => {});
          return;
        }
        browser.runtime.sendMessage({ type: "openItemFolder", id: item.id });
      });
      btns.appendChild(folderBtn);
    }

    const removeBtn = document.createElement("button");
    removeBtn.className = "btn btn-danger btn-sm";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      browser.runtime.sendMessage({ type: "removeItem", id: item.id });
    });
    btns.appendChild(removeBtn);

    bottomRow.appendChild(btns);
    card.appendChild(bottomRow);
    queueListEl.appendChild(card);
  }
}

function populateSettings() {
  const s = appState.settings || {};
  ytdlpDirInput.value = s.ytdlpDir ?? "~/Downloads/media-archive";
  ytdlpFormatSelect.value = s.ytdlpFormat ?? "best";
  ytdlpRateLimitSelect.value = s.ytdlpRateLimit ?? "";
  delayBetweenDownloadsSelect.value = String(s.delayBetweenDownloadsSec ?? 5);
  denoPathInput.value = s.denoPath ?? "";
  directSubfolderInput.value = s.directSubfolder ?? "media-archive";
  autoResumeCheckbox.checked = s.autoResumeOnStartup !== false;
  useBrowserCookiesCheckbox.checked = Boolean(s.useBrowserCookies);
  useDownloadArchiveCheckbox.checked = Boolean(s.useDownloadArchive);
  saveMetadataCheckbox.checked = s.saveMetadataIndex !== false;
}

function renderAll() {
  renderHeader();
  renderMediaList();
  renderQueueList();
}

// --- Actions ---

async function enqueueMediaItems(items) {
  if (!items || items.length === 0) return;
  const payload = items.map((item) => ({
    url: item.url,
    pageUrl: pageData.pageUrl,
    title: item.title || item.filename || item.url,
    filename: item.filename,
    kind: item.kind,
    isStream: Boolean(item.isStream),
    extractMp3: Boolean(item.extractMp3),
    mimeType: item.mimeType || "",
    backend: item.extractMp3
      ? "yt-dlp"
      : item.backend || (item.isStream || item.kind === "page" ? "yt-dlp" : "direct"),
  }));
  await browser.runtime.sendMessage({ type: "enqueue", items: payload });
}

async function scanCurrentTab() {
  rescanBtn.disabled = true;
  try {
    const res = await browser.runtime.sendMessage({ type: "scanTab" });
    if (res) {
      pageData = res;
      renderHeader();
      renderMediaList();
    }
  } finally {
    rescanBtn.disabled = false;
  }
}

// --- Event Listeners ---

function switchTab(target) {
  for (const b of tabButtons) b.classList.toggle("active", b.dataset.tab === target);
  for (const p of tabPanels) p.classList.toggle("active", p.id === `tab-${target}`);
}

for (const btn of tabButtons) {
  btn.addEventListener("click", () => {
    switchTab(btn.dataset.tab);
  });
}

setupUpdateHostBtn.addEventListener("click", async () => {
  setupUpdateHostBtn.disabled = true;
  const origText = setupUpdateHostBtn.textContent;
  setupUpdateHostBtn.textContent = "Updating...";
  setupBannerText.textContent = "Starting marf_host update...";
  try {
    const res = await browser.runtime.sendMessage({ type: "updateTool", target: "marf_host", channel: "stable" });
    if (!res.ok) {
      setupBannerText.textContent = res.output || "Update failed";
      setupDownloadHostLink.hidden = false;
    } else if (isVersionOlder(appState.nativeStatus?.hostVersion, MIN_HOST_VERSION)) {
      setupBannerText.textContent =
        "This older helper app cannot self-update. Please download and run MediaArchiver-Host-Setup.exe once:";
      setupUpdateHostBtn.hidden = true;
      setupDownloadHostLink.hidden = false;
    }
  } catch (err) {
    setupBannerText.textContent = err.message || "Update failed";
    setupDownloadHostLink.hidden = false;
  } finally {
    setupUpdateHostBtn.textContent = origText;
    setupUpdateHostBtn.disabled = false;
  }
});

setupOpenSettingsBtn.addEventListener("click", () => {
  switchTab("settings");
});

setupRecheckBtn.addEventListener("click", () => {
  nativeStatusText.textContent = "yt-dlp: checking...";
  browser.runtime.sendMessage({ type: "pingNative" });
});

setupDismissBtn.addEventListener("click", () => {
  setupBannerDismissed = true;
  setupBanner.hidden = true;
});

for (const pill of kindFilterButtons) {
  pill.addEventListener("click", () => {
    activeKindFilter = pill.dataset.kind;
    for (const p of kindFilterButtons) p.classList.toggle("active", p === pill);
    renderMediaList();
  });
}

searchInput.addEventListener("input", () => {
  searchQuery = searchInput.value;
  renderMediaList();
});

minVideoSizeSelect.addEventListener("change", () => {
  minVideoBytes = parseInt(minVideoSizeSelect.value, 10) || 0;
  renderMediaList();
});

hideTinyCheckbox.addEventListener("change", () => {
  hideTiny = hideTinyCheckbox.checked;
  renderMediaList();
});

rescanBtn.addEventListener("click", () => {
  scanCurrentTab();
});

downloadPageBtn.addEventListener("click", () => {
  if (!isHttpUrl(pageData.pageUrl)) return;
  enqueueMediaItems([
    {
      url: pageData.pageUrl,
      title: pageData.pageTitle || pageData.pageUrl,
      filename: pageData.pageTitle || "page-video",
      kind: "page",
      backend: "yt-dlp",
    },
  ]);
});

downloadPageMp3Btn.addEventListener("click", () => {
  if (!isHttpUrl(pageData.pageUrl)) return;
  enqueueMediaItems([
    {
      url: pageData.pageUrl,
      title: pageData.pageTitle || pageData.pageUrl,
      filename: pageData.pageTitle || "page-video",
      kind: "page",
      backend: "yt-dlp",
      extractMp3: true,
    },
  ]);
});

async function handleQueuePlaylist(extractMp3) {
  const plInfo = extractYouTubePlaylistInfo(pageData.pageUrl);
  if (!plInfo) return;

  const origText = queuePlaylistBtn.textContent;
  queuePlaylistBtn.disabled = true;
  queuePlaylistMp3Btn.disabled = true;
  queuePlaylistBtn.textContent = "Expanding playlist...";

  try {
    const res = await browser.runtime.sendMessage({
      type: "expandPlaylist",
      url: plInfo.playlistUrl,
      extractMp3,
    });
    queuePlaylistBtn.textContent = `Queued ${res.added}/${res.total} videos`;
    setTimeout(() => {
      queuePlaylistBtn.textContent = origText;
    }, 2500);
  } catch (err) {
    queuePlaylistBtn.textContent = err.message || "Playlist error";
    setTimeout(() => {
      queuePlaylistBtn.textContent = origText;
    }, 3500);
  } finally {
    queuePlaylistBtn.disabled = false;
    queuePlaylistMp3Btn.disabled = false;
  }
}

queuePlaylistBtn.addEventListener("click", () => handleQueuePlaylist(false));
queuePlaylistMp3Btn.addEventListener("click", () => handleQueuePlaylist(true));

downloadAllBtn.addEventListener("click", () => {
  const filtered = getFilteredMedia();
  enqueueMediaItems(filtered);
});

nativeStatusBtn.addEventListener("click", () => {
  nativeStatusText.textContent = "yt-dlp: checking...";
  browser.runtime.sendMessage({ type: "pingNative" });
});

pauseBtn.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "togglePause" });
});

retryFailedBtn.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "retryFailed" });
});

clearCompletedBtn.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "clearCompleted" });
});

clearAllBtn.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "clearQueue" });
});

openFolderBtn.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "openDownloadFolder" });
});

settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  await browser.runtime.sendMessage({
    type: "updateSettings",
    settings: {
      ytdlpDir: ytdlpDirInput.value.trim() || "~/Downloads/media-archive",
      ytdlpFormat: ytdlpFormatSelect.value,
      ytdlpRateLimit: ytdlpRateLimitSelect.value,
      delayBetweenDownloadsSec: parseInt(delayBetweenDownloadsSelect.value, 10) || 0,
      denoPath: denoPathInput.value.trim(),
      directSubfolder: directSubfolderInput.value.trim(),
      autoResumeOnStartup: autoResumeCheckbox.checked,
      useBrowserCookies: useBrowserCookiesCheckbox.checked,
      useDownloadArchive: useDownloadArchiveCheckbox.checked,
      saveMetadataIndex: saveMetadataCheckbox.checked,
    },
  });
  settingsSavedMsg.textContent = "Saved!";
  setTimeout(() => {
    settingsSavedMsg.textContent = "";
  }, 2000);
});

async function runToolAction(msgType, target, channel = "stable", triggerBtn = null) {
  const btns = [
    promptUpdateYtdlpBtn,
    promptUpdateNightlyBtn,
    installYtdlpBtn,
    installDenoBtn,
    installFfmpegBtn,
    updateYtdlpBtn,
    updateYtdlpNightlyBtn,
    updateDenoBtn,
    updateFfmpegBtn,
  ];
  for (const b of btns) b.disabled = true;
  const origLabel = triggerBtn ? triggerBtn.textContent : "";
  if (triggerBtn) triggerBtn.textContent = msgType === "installTool" ? "Downloading..." : "Updating...";

  toolUpdateOutput.hidden = false;
  toolUpdateOutput.textContent =
    msgType === "installTool"
      ? `Downloading ${target} from GitHub Releases...`
      : `Running ${target} update (${channel})...`;

  try {
    const res = await browser.runtime.sendMessage({ type: msgType, target, channel });
    toolUpdateOutput.textContent = res.output || (res.ok ? "Done!" : "Operation failed");
  } catch (err) {
    toolUpdateOutput.textContent = err.message || "Operation failed";
  } finally {
    if (triggerBtn) triggerBtn.textContent = origLabel;
    for (const b of btns) b.disabled = false;
  }
}

promptUpdateYtdlpBtn.addEventListener("click", () => runToolAction("updateTool", "yt-dlp", "stable", promptUpdateYtdlpBtn));
promptUpdateNightlyBtn.addEventListener("click", () => runToolAction("updateTool", "yt-dlp", "nightly", promptUpdateNightlyBtn));
dismissUpdatePromptBtn.addEventListener("click", () => {
  browser.runtime.sendMessage({ type: "dismissUpdatePrompt" });
});

installYtdlpBtn.addEventListener("click", () => runToolAction("installTool", "yt-dlp", "stable", installYtdlpBtn));
installDenoBtn.addEventListener("click", () => runToolAction("installTool", "deno", "stable", installDenoBtn));
installFfmpegBtn.addEventListener("click", () => runToolAction("installTool", "ffmpeg", "stable", installFfmpegBtn));
updateYtdlpBtn.addEventListener("click", () => runToolAction("updateTool", "yt-dlp", "stable", updateYtdlpBtn));
updateYtdlpNightlyBtn.addEventListener("click", () => runToolAction("updateTool", "yt-dlp", "nightly", updateYtdlpNightlyBtn));
updateDenoBtn.addEventListener("click", () => runToolAction("updateTool", "deno", "stable", updateDenoBtn));
updateFfmpegBtn.addEventListener("click", () => runToolAction("updateTool", "ffmpeg", "stable", updateFfmpegBtn));

// Live updates from background
browser.runtime.onMessage.addListener((msg) => {
  if (!msg) return;
  if (msg.type === "toolProgress") {
    if (msg.target === "marf_host") {
      setupBannerText.textContent = msg.statusLine || "";
    } else {
      toolUpdateOutput.hidden = false;
      toolUpdateOutput.textContent = msg.statusLine || "";
    }
    return;
  }
  if (msg.type === "stateUpdated") {
    appState.queue = msg.queue || [];
    appState.paused = Boolean(msg.paused);
    appState.pauseReason = msg.pauseReason || "";
    appState.updateSuggested = Boolean(msg.updateSuggested);
    appState.settings = msg.settings || appState.settings;
    appState.nativeStatus = msg.nativeStatus || appState.nativeStatus;
    appState.cooldownUntil = msg.cooldownUntil || 0;
    renderAll();
  }
});

setInterval(() => {
  if ((appState.cooldownUntil || 0) > Date.now()) {
    renderCooldownBanner();
  }
}, 1000);

// Auto-rescan when switching tabs or finishing navigation
browser.tabs.onActivated.addListener(() => {
  scanCurrentTab();
});

browser.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === "complete" || changeInfo.url)) {
    scanCurrentTab();
  }
});

// --- Init ---

async function init() {
  const initial = await browser.runtime.sendMessage({ type: "getState" });
  if (initial) {
    appState = initial;
    populateSettings();
    renderAll();
  }
  await scanCurrentTab();
}

init();
