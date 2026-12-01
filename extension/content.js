(() => {
  const seen = new Set();
  const items = [];

  function resolveUrl(raw) {
    if (!raw || typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:") || trimmed.startsWith("javascript:")) {
      return "";
    }
    try {
      const parsed = new URL(trimmed, document.baseURI);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.href;
    } catch {
      return "";
    }
  }

  function pickBestSrcset(srcset) {
    if (!srcset || typeof srcset !== "string") return "";
    let bestUrl = "";
    let bestScore = -1;
    for (const part of srcset.split(",")) {
      const tokens = part.trim().split(/\s+/);
      if (!tokens[0]) continue;
      let score = 1;
      if (tokens[1]) {
        const num = parseFloat(tokens[1]);
        if (!Number.isNaN(num)) score = num;
      }
      if (score >= bestScore) {
        bestScore = score;
        bestUrl = tokens[0];
      }
    }
    return bestUrl;
  }

  function addItem(rawUrl, kind, meta = {}) {
    const url = resolveUrl(rawUrl);
    if (!url || seen.has(url)) return;
    seen.add(url);
    items.push({
      url,
      kind,
      isStream: Boolean(meta.isStream),
      title: meta.title || "",
      width: meta.width || 0,
      height: meta.height || 0,
      source: meta.source || "dom",
    });
  }

  function findFacebookVideoUrl(videoEl) {
    if (!location.hostname.includes("facebook.com")) return "";
    const fbVideoRe = /\/(?:reel\/\d+|videos\/\d+|watch\/?\?(?:[^#]*&)?v=\d+|share\/[vr]\/[A-Za-z0-9_-]+)/;
    let node = videoEl.parentElement;
    for (let depth = 0; depth < 16 && node && node !== document.body; depth += 1) {
      for (const a of node.querySelectorAll("a[href]")) {
        const href = a.href || "";
        if (!fbVideoRe.test(href)) continue;
        try {
          const parsed = new URL(href);
          if (parsed.pathname.startsWith("/watch")) {
            const vid = parsed.searchParams.get("v");
            return vid ? `https://www.facebook.com/watch/?v=${vid}` : parsed.origin + parsed.pathname;
          }
          return `${parsed.origin}${parsed.pathname}`;
        } catch {
          return href;
        }
      }
      node = node.parentElement;
    }
    return "";
  }

  // 1. <video> and <source>
  const isFbFeed = location.hostname.includes("facebook.com") && (location.pathname === "/" || location.pathname === "");
  let mseVideo = null;
  for (const video of document.querySelectorAll("video")) {
    const width = video.videoWidth || video.clientWidth || 0;
    const height = video.videoHeight || video.clientHeight || 0;
    const title = video.getAttribute("title") || video.getAttribute("aria-label") || document.title;
    const srcCandidate = video.currentSrc || video.src || "";
    if (srcCandidate.startsWith("blob:") && width >= 150 && height >= 100) {
      const fbUrl = findFacebookVideoUrl(video);
      if (fbUrl) {
        addItem(fbUrl, "video", { title, width, height, isStream: true, source: "facebook-feed" });
      } else if (!isFbFeed) {
        if (!mseVideo || width * height > mseVideo.width * mseVideo.height) {
          mseVideo = { width, height, title };
        }
      }
    }
    if (video.currentSrc) addItem(video.currentSrc, "video", { title, width, height });
    if (video.src) addItem(video.src, "video", { title, width, height });
    for (const srcEl of video.querySelectorAll("source")) {
      if (srcEl.src) addItem(srcEl.src, "video", { title, width, height });
    }
    if (video.poster) {
      addItem(video.poster, "image", { title: `${title} (poster)`, width, height });
    }
  }

  // 2. <audio> and <source>
  for (const audio of document.querySelectorAll("audio")) {
    const title = audio.getAttribute("title") || audio.getAttribute("aria-label") || document.title;
    if (audio.currentSrc) addItem(audio.currentSrc, "audio", { title });
    if (audio.src) addItem(audio.src, "audio", { title });
    for (const srcEl of audio.querySelectorAll("source")) {
      if (srcEl.src) addItem(srcEl.src, "audio", { title });
    }
  }

  // 3. <img> and <picture><source>
  for (const img of document.querySelectorAll("img")) {
    const width = img.naturalWidth || img.width || 0;
    const height = img.naturalHeight || img.height || 0;
    const title = img.alt || img.title || "";
    const srcsetBest = pickBestSrcset(img.srcset);
    if (srcsetBest) addItem(srcsetBest, "image", { title, width, height });
    if (img.currentSrc) addItem(img.currentSrc, "image", { title, width, height });
    if (img.src) addItem(img.src, "image", { title, width, height });
  }

  for (const source of document.querySelectorAll("picture source")) {
    const best = pickBestSrcset(source.srcset);
    if (best) addItem(best, "image", { title: "" });
  }

  // 4. OpenGraph / meta media tags
  for (const meta of document.querySelectorAll('meta[property="og:image"], meta[property="og:video"], meta[name="twitter:image"]')) {
    const prop = meta.getAttribute("property") || meta.getAttribute("name") || "";
    const content = meta.getAttribute("content");
    if (content) {
      addItem(content, prop.includes("video") ? "video" : "image", { title: document.title, source: "meta" });
    }
  }

  // 5. CSS background-image on elements (capped for speed on huge DOMs)
  const allEls = document.querySelectorAll("*");
  const limit = Math.min(allEls.length, 1500);
  for (let i = 0; i < limit; i++) {
    const bg = getComputedStyle(allEls[i]).backgroundImage;
    if (!bg || bg === "none") continue;
    const matches = bg.matchAll(/url\((['"]?)(.*?)\1\)/g);
    for (const m of matches) {
      if (m[2]) addItem(m[2], "image", { source: "css" });
    }
  }

  // 6. Reddit v.redd.it links/posts (e.g. on old.reddit.com feed)
  for (const el of document.querySelectorAll('a[href*="v.redd.it/"], [data-url*="v.redd.it/"]')) {
    const raw = el.getAttribute("data-url") || el.getAttribute("href") || "";
    const match = raw.match(/https?:\/\/v\.redd\.it\/[a-zA-Z0-9]+/);
    if (!match) continue;
    const postTitle =
      el.closest(".thing")?.querySelector("a.title")?.textContent?.trim() ||
      el.textContent?.trim() ||
      document.title;
    addItem(match[0], "video", {
      title: postTitle,
      isStream: true,
      source: "reddit-link",
    });
  }

  return {
    pageUrl: location.href,
    pageTitle: document.title,
    mseVideo,
    items,
  };
})();
