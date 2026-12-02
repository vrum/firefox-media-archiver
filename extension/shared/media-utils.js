const VIDEO_EXTS = new Set(["mp4", "webm", "mkv", "mov", "avi", "flv", "m4v", "ogv"]);
const STREAM_EXTS = new Set(["m3u8", "mpd"]);
const SEGMENT_EXTS = new Set(["m4s", "m4f", "ts", "cmfv", "cmfa"]);
const AUDIO_EXTS = new Set(["mp3", "m4a", "aac", "ogg", "opus", "flac", "wav", "weba"]);
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "svg", "avif", "bmp", "ico"]);

const MIME_EXT_MAP = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "video/quicktime": "mov",
  "application/vnd.apple.mpegurl": "m3u8",
  "application/x-mpegurl": "m3u8",
  "application/dash+xml": "mpd",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/flac": "flac",
  "audio/wav": "wav",
  "audio/webm": "weba",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};

/**
 * Extract lowercase file extension from a URL path.
 */
export function getUrlExtension(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname;
    const lastSegment = pathname.split("/").pop() || "";
    const dotIndex = lastSegment.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === lastSegment.length - 1) return "";
    return lastSegment.slice(dotIndex + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
  } catch {
    return "";
  }
}

/**
 * Classify a media item into { kind: "video"|"audio"|"image"|null, isStream: boolean }.
 */
export function classifyMedia(rawUrl, mimeType = "", hintKind = "") {
  const mime = (mimeType || "").split(";")[0].trim().toLowerCase();
  const ext = getUrlExtension(rawUrl);

  if (STREAM_EXTS.has(ext) || mime === "application/vnd.apple.mpegurl" || mime === "application/x-mpegurl" || mime === "application/dash+xml") {
    return { kind: "video", isStream: true };
  }
  if (mime.startsWith("video/") || VIDEO_EXTS.has(ext)) {
    return { kind: "video", isStream: false };
  }
  if (mime.startsWith("audio/") || AUDIO_EXTS.has(ext)) {
    return { kind: "audio", isStream: false };
  }
  if (mime.startsWith("image/") || IMAGE_EXTS.has(ext)) {
    return { kind: "image", isStream: false };
  }
  if (hintKind === "video" || hintKind === "audio" || hintKind === "image") {
    return { kind: hintKind, isStream: false };
  }
  return { kind: null, isStream: false };
}

/**
 * Sanitize a filename segment for safe saving on Linux/macOS/Windows.
 */
export function sanitizeFilename(name) {
  const cleaned = (name || "download")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 140) || "download";
}

/**
 * Derive a sensible filename from URL, optional title/alt, and mimeType.
 */
export function deriveFilename(rawUrl, fallbackTitle = "", mimeType = "") {
  let baseName = "";
  let ext = getUrlExtension(rawUrl);

  try {
    const parsed = new URL(rawUrl);
    const segment = decodeURIComponent(parsed.pathname.split("/").pop() || "");
    if (segment && segment !== "/" && !segment.startsWith(".")) {
      baseName = segment;
    }
  } catch {
    // ignore invalid URL
  }

  if (!ext && mimeType) {
    const cleanMime = mimeType.split(";")[0].trim().toLowerCase();
    ext = MIME_EXT_MAP[cleanMime] || "";
  }

  if (!baseName) {
    baseName = sanitizeFilename(fallbackTitle || "media");
    if (ext && !baseName.toLowerCase().endsWith(`.${ext}`)) {
      baseName = `${baseName}.${ext}`;
    }
  } else {
    baseName = sanitizeFilename(baseName);
    if (ext && !baseName.includes(".")) {
      baseName = `${baseName}.${ext}`;
    }
  }

  return baseName;
}

/**
 * Check if a URL is downloadable via http(s).
 */
export function isHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Detect chunked streaming segments (HLS .ts, DASH .m4s, byte-range chunks)
 * that should not be listed as standalone downloadable videos.
 */
export function isMediaSegmentUrl(rawUrl) {
  const ext = getUrlExtension(rawUrl);
  if (SEGMENT_EXTS.has(ext)) return true;

  try {
    const parsed = new URL(rawUrl);
    const params = parsed.searchParams;
    if (params.has("bytestart") || params.has("byteend") || params.has("range")) {
      return true;
    }
    if (parsed.hostname.includes("googlevideo.com") && parsed.pathname.includes("videoplayback")) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Extract YouTube playlist info if the URL is a playlist or a video inside a playlist.
 */
export function extractYouTubePlaylistInfo(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host !== "youtube.com" &&
      host !== "www.youtube.com" &&
      host !== "m.youtube.com" &&
      host !== "music.youtube.com"
    ) {
      return null;
    }
    const listId = parsed.searchParams.get("list");
    if (!listId) return null;
    return {
      playlistId: listId,
      playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
      isWatchInPlaylist: parsed.pathname === "/watch",
    };
  } catch {
    return null;
  }
}

/**
 * Extract normalized source hostname for grouping consecutive download failures.
 */
export function getSourceHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase().replace(/^(?:www|m|old|music)\./, "");
  } catch {
    return "";
  }
}

/**
 * Return true if the URL should be routed through yt-dlp instead of direct browser downloads.
 */
export function prefersYtDlp(rawUrl) {
  if (classifyMedia(rawUrl).isStream) return true;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host === "vimeo.com" ||
      host.endsWith(".vimeo.com") ||
      host === "vimeocdn.com" ||
      host.endsWith(".vimeocdn.com") ||
      host === "v.redd.it"
    );
  } catch {
    return false;
  }
}

/**
 * Return true if currentVersion is missing or strictly older than minVersion (e.g. "1.0.8" < "1.0.9").
 */
export function isVersionOlder(currentVersion, minVersion) {
  if (!currentVersion || typeof currentVersion !== "string") return true;
  const cur = currentVersion.trim().split(".").map((n) => parseInt(n, 10) || 0);
  const min = minVersion.trim().split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(cur.length, min.length);
  for (let i = 0; i < len; i += 1) {
    const a = cur[i] || 0;
    const b = min[i] || 0;
    if (a < b) return true;
    if (a > b) return false;
  }
  return false;
}

/**
 * Format bytes into human-readable string.
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}
