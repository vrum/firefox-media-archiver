import test from "node:test";
import assert from "node:assert/strict";

import { classifyMedia, deriveFilename, extractYouTubePlaylistInfo, formatBytes, getSourceHost, isHttpUrl, isMediaSegmentUrl, isVersionOlder, prefersYtDlp, sanitizeFilename } from "../extension/shared/media-utils.js";
import {
  clearCompletedItems,
  enqueueItems,
  getActiveDownload,
  getNextQueued,
  recoverInterrupted,
  removeQueueItem,
  retryFailedItems,
  updateQueueItem,
} from "../extension/shared/queue-store.js";

test("classifyMedia detects video, audio, image, and HLS/DASH streams", () => {
  assert.deepEqual(classifyMedia("https://example.com/clip.mp4"), { kind: "video", isStream: false });
  assert.deepEqual(classifyMedia("https://example.com/playlist.m3u8"), { kind: "video", isStream: true });
  assert.deepEqual(classifyMedia("https://example.com/stream", "application/dash+xml"), { kind: "video", isStream: true });
  assert.deepEqual(classifyMedia("https://example.com/track.mp3"), { kind: "audio", isStream: false });
  assert.deepEqual(classifyMedia("https://example.com/photo", "image/webp; charset=utf-8"), { kind: "image", isStream: false });
  assert.deepEqual(classifyMedia("https://example.com/page.html", "text/html"), { kind: null, isStream: false });
});

test("deriveFilename & sanitizeFilename handle query strings and unsafe chars", () => {
  assert.equal(sanitizeFilename('my:video/file*?.mp4'), "my_video_file__.mp4");
  assert.equal(deriveFilename("https://cdn.example.com/a/b/cat.png?w=800"), "cat.png");
  assert.equal(deriveFilename("https://cdn.example.com/blob", "Cool Photo", "image/jpeg"), "blob.jpg");
  assert.equal(isHttpUrl("https://example.com"), true);
  assert.equal(isHttpUrl("blob:https://example.com/123"), false);
  assert.equal(formatBytes(1536), "1.5 KB");
});

test("isMediaSegmentUrl filters out HLS/DASH chunks and byte-range segments", () => {
  assert.equal(isMediaSegmentUrl("https://video.fbcdn.net/v/t42/chunk.mp4?bytestart=0&byteend=65535"), true);
  assert.equal(isMediaSegmentUrl("https://rr1---sn.googlevideo.com/videoplayback?id=123&range=0-999"), true);
  assert.equal(isMediaSegmentUrl("https://cdn.example.com/seg-1.m4s"), true);
  assert.equal(isMediaSegmentUrl("https://cdn.example.com/seg-1.ts"), true);
  assert.equal(isMediaSegmentUrl("https://cdn.example.com/master.m3u8"), false);
  assert.equal(isMediaSegmentUrl("https://cdn.example.com/full-video.mp4"), false);
});

test("extractYouTubePlaylistInfo detects playlist and watch-in-playlist URLs", () => {
  assert.deepEqual(
    extractYouTubePlaylistInfo("https://www.youtube.com/watch?v=abc123&list=PLxyz987&index=2"),
    {
      playlistId: "PLxyz987",
      playlistUrl: "https://www.youtube.com/playlist?list=PLxyz987",
      isWatchInPlaylist: true,
    }
  );
  assert.deepEqual(
    extractYouTubePlaylistInfo("https://music.youtube.com/playlist?list=OLAK5uy_test"),
    {
      playlistId: "OLAK5uy_test",
      playlistUrl: "https://www.youtube.com/playlist?list=OLAK5uy_test",
      isWatchInPlaylist: false,
    }
  );
  assert.equal(extractYouTubePlaylistInfo("https://www.youtube.com/watch?v=abc123"), null);
  assert.equal(extractYouTubePlaylistInfo("https://example.com/?list=123"), null);
  assert.equal(getSourceHost("https://www.youtube.com/watch?v=1"), "youtube.com");
  assert.equal(getSourceHost("https://old.reddit.com/r/all"), "reddit.com");
  assert.equal(prefersYtDlp("https://vod-progressive.akamaized.net/exp=1/file.mp4"), false);
  assert.equal(prefersYtDlp("https://fpdl.vimeocdn.com/vimeo-prod/video.mp4"), true);
  assert.equal(prefersYtDlp("https://cdn.example.com/master.m3u8"), true);
  assert.equal(isVersionOlder("", "1.0.9"), true);
  assert.equal(isVersionOlder("1.0.8", "1.0.9"), true);
  assert.equal(isVersionOlder("1.0.9", "1.0.9"), false);
  assert.equal(isVersionOlder("1.0.10", "1.0.9"), false);
});

test("queue-store enqueues, deduplicates active items, and recovers interrupted downloads", () => {
  let queue = [];
  const first = enqueueItems(queue, [
    { url: "https://example.com/a.mp4", backend: "direct", filename: "a.mp4" },
    { url: "https://example.com/b.jpg", backend: "direct", filename: "b.jpg" },
  ]);
  queue = first.queue;
  assert.equal(first.added.length, 2);
  assert.equal(queue.length, 2);

  // Duplicate active URL+backend+mode should be skipped, but +MP3 mode is distinct
  const dup = enqueueItems(queue, [{ url: "https://example.com/a.mp4", backend: "direct" }]);
  assert.equal(dup.added.length, 0);

  const withMp3 = enqueueItems(queue, [{ url: "https://example.com/a.mp4", backend: "yt-dlp", extractMp3: true }]);
  assert.equal(withMp3.added.length, 1);
  assert.equal(withMp3.added[0].extractMp3, true);

  // Start first item
  const next = getNextQueued(queue);
  assert.equal(next.url, "https://example.com/a.mp4");
  queue = updateQueueItem(queue, next.id, { status: "downloading", progress: 42 }).queue;
  assert.equal(getActiveDownload(queue).id, next.id);

  // Simulate browser restart -> recoverInterrupted resets downloading to queued
  const rec = recoverInterrupted(queue, true);
  assert.equal(rec.changed, true);
  queue = rec.queue;
  assert.equal(queue[0].status, "queued");
  assert.equal(queue[0].progress, 0);

  // Mark one failed, one completed, then retryFailed & clearCompleted
  queue = updateQueueItem(queue, queue[0].id, { status: "failed", error: "network" }).queue;
  queue = updateQueueItem(queue, queue[1].id, { status: "completed", progress: 100 }).queue;

  queue = retryFailedItems(queue);
  assert.equal(queue[0].status, "queued");
  assert.equal(queue[0].error, null);

  queue = clearCompletedItems(queue);
  assert.equal(queue.length, 1);

  queue = removeQueueItem(queue, queue[0].id);
  assert.equal(queue.length, 0);
});
