/**
 * Pure queue state management helpers, shared between background.js and unit tests.
 */

export const DEFAULT_SETTINGS = {
  ytdlpDir: "~/Downloads/media-archive",
  ytdlpFormat: "best",
  ytdlpRateLimit: "",
  denoPath: "",
  delayBetweenDownloadsSec: 5,
  directSubfolder: "media-archive",
  autoResumeOnStartup: true,
  useBrowserCookies: false,
  useDownloadArchive: false,
  saveMetadataIndex: true,
  minImageDimension: 100,
  minVideoBytes: 256 * 1024,
};

function makeId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `dlv-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Enqueue one or more items, skipping duplicates that are already queued or downloading.
 */
export function enqueueItems(queue, candidates) {
  const activeKeys = new Set(
    queue
      .filter((item) => item.status === "queued" || item.status === "downloading")
      .map((item) => `${item.backend}::${item.extractMp3 ? "mp3" : "vid"}::${item.url}`)
  );

  const now = Date.now();
  const added = [];
  const nextQueue = [...queue];

  for (const raw of candidates) {
    if (!raw || !raw.url) continue;
    const backend = raw.backend || "direct";
    const extractMp3 = Boolean(raw.extractMp3);
    const key = `${backend}::${extractMp3 ? "mp3" : "vid"}::${raw.url}`;
    if (activeKeys.has(key)) continue;

    activeKeys.add(key);
    const item = {
      id: raw.id || makeId(),
      url: raw.url,
      pageUrl: raw.pageUrl || "",
      title: raw.title || raw.filename || raw.url,
      filename: raw.filename || "download",
      kind: raw.kind || "video",
      backend,
      extractMp3,
      playlistSubdir: raw.playlistSubdir || "",
      status: "queued",
      progress: 0,
      speed: "",
      eta: "",
      error: null,
      browserDownloadId: null,
      createdAt: now,
      updatedAt: now,
    };
    nextQueue.push(item);
    added.push(item);
  }

  return { queue: nextQueue, added };
}

/**
 * Reset any items left in "downloading" state from a previous browser session.
 */
export function recoverInterrupted(queue, autoResume = true) {
  const now = Date.now();
  let changed = false;
  const nextQueue = queue.map((item) => {
    if (item.status !== "downloading") return item;
    changed = true;
    return {
      ...item,
      status: autoResume ? "queued" : "failed",
      progress: autoResume ? 0 : item.progress,
      speed: "",
      eta: "",
      browserDownloadId: null,
      error: autoResume ? null : "Interrupted when browser closed",
      updatedAt: now,
    };
  });
  return { queue: nextQueue, changed };
}

/**
 * Return the next queued item (FIFO).
 */
export function getNextQueued(queue) {
  return queue.find((item) => item.status === "queued") || null;
}

/**
 * Return the currently downloading item, if any.
 */
export function getActiveDownload(queue) {
  return queue.find((item) => item.status === "downloading") || null;
}

/**
 * Immutably patch a queue item by id.
 */
export function updateQueueItem(queue, id, patch) {
  const now = Date.now();
  let found = false;
  const nextQueue = queue.map((item) => {
    if (item.id !== id) return item;
    found = true;
    return { ...item, ...patch, updatedAt: now };
  });
  return { queue: nextQueue, found };
}

/**
 * Re-queue all failed or cancelled items.
 */
export function retryFailedItems(queue) {
  const now = Date.now();
  return queue.map((item) => {
    if (item.status !== "failed" && item.status !== "cancelled") return item;
    return {
      ...item,
      status: "queued",
      progress: 0,
      speed: "",
      eta: "",
      error: null,
      command: "",
      errorDetails: "",
      browserDownloadId: null,
      updatedAt: now,
    };
  });
}

/**
 * Remove completed items from queue.
 */
export function clearCompletedItems(queue) {
  return queue.filter((item) => item.status !== "completed");
}

/**
 * Remove a single item by id.
 */
export function removeQueueItem(queue, id) {
  return queue.filter((item) => item.id !== id);
}
