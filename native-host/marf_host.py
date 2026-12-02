#!/usr/bin/env python3
"""
Media Archiver (DLV) - Firefox Native Messaging Host.

Bridges the Firefox WebExtension to yt-dlp, ffmpeg, and deno over Firefox's
native messaging protocol (4-byte little-endian unsigned length prefix + UTF-8 JSON
on stdin/stdout).

Supported inbound commands:
  - ping: Check yt-dlp and ffmpeg availability and return version/tools_dir info.
  - download: Run yt-dlp in a worker thread, streaming progress, status lines,
    and optional post-download MP3 extraction via ffmpeg (keeping the video).
  - expandPlaylist: Run yt-dlp --flat-playlist --dump-single-json and return entries.
  - installTool: Download standalone yt-dlp or deno binaries from GitHub Releases
    into the user-writable managed tools directory.
  - updateTool: Run yt-dlp (-U / --update-to nightly) or deno (upgrade).
  - cancel: Terminate the active yt-dlp subprocess.

PyInstaller note:
  Must be built as a console/stdio executable (do NOT pass --noconsole/--windowed),
  because Firefox communicates with the host via stdin/stdout pipes.
"""

from datetime import datetime, timezone
import glob
import json
import os
import platform
import re
import shlex
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
import zipfile

HOST_VERSION = "1.0.10"
LOG_PATH = os.path.join(tempfile.gettempdir(), "marf_host.log")


def log_debug(msg):
    """Append a diagnostic line to the temp log file (best-effort)."""
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"{msg}\n")
    except Exception:
        pass


def win_subprocess_kwargs():
    """Prevent child CLI tools from flashing console windows when launched from a frozen GUI/host on Windows."""
    if sys.platform == "win32" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        return {"creationflags": subprocess.CREATE_NO_WINDOW}
    return {}

PROGRESS_RE = re.compile(
    r"\[download\]\s+(?P<percent>\d+(?:\.\d+)?)%\s+of\s+(?:~\s*)?\S+(?:\s+at\s+(?P<speed>\S+))?(?:\s+ETA\s+(?P<eta>\S+))?"
)
DEST_RE = re.compile(r"\[download\]\s+Destination:\s+(?P<path>.+)$")
MERGER_RE = re.compile(r'\[Merger\]\s+Merging formats into\s+"(?P<path>.+)"$')
ALREADY_RE = re.compile(r"\[download\]\s+(?P<path>.+?)\s+has already been downloaded$")

_stdout_lock = threading.Lock()
_proc_lock = threading.Lock()
_active_proc = None
_active_id = None
_cancel_requested = False


def read_message():
    """Read one length-prefixed JSON message from stdin, or return None on EOF."""
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0:
        return None
    data = sys.stdin.buffer.read(msg_len)
    if not data or len(data) < msg_len:
        return None
    return json.loads(data.decode("utf-8"))


def send_message(payload):
    """Send one length-prefixed JSON message to stdout (thread-safe)."""
    encoded = json.dumps(payload).encode("utf-8")
    frame = struct.pack("<I", len(encoded)) + encoded
    with _stdout_lock:
        sys.stdout.buffer.write(frame)
        sys.stdout.buffer.flush()


def parse_progress_line(line):
    """Parse a single yt-dlp output line for download percentage or output filename."""
    line = line.strip()
    if not line:
        return None

    m = PROGRESS_RE.search(line)
    if m:
        return {
            "kind": "progress",
            "percent": float(m.group("percent")),
            "speed": m.group("speed") or "",
            "eta": m.group("eta") or "",
        }

    for regex in (MERGER_RE, DEST_RE, ALREADY_RE):
        m = regex.search(line)
        if m:
            return {
                "kind": "filename",
                "filename": os.path.basename(m.group("path").strip()),
            }

    return None


def normalize_ytdlp_url(url):
    """Rewrite Reddit alternative subdomains (old/new/np) to www.reddit.com for yt-dlp."""
    if not url:
        return url
    return re.sub(r"^(https?://)(?:old|new|np)\.reddit\.com(/|$)", r"\1www.reddit.com\2", url, flags=re.IGNORECASE)


FILEPATH_MARKER = "__DLV_FILEPATH__:"


def get_tools_dir():
    """Return the user-writable directory where Media Archiver stores managed yt-dlp/deno/ffmpeg binaries."""
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return os.path.join(base, "marf_host", "bin")
    return os.path.join(os.path.expanduser("~"), ".local", "share", "marf_host", "bin")


def get_tool_download_spec(target, platform_name=sys.platform, machine=None):
    """Return official GitHub Release download metadata for yt-dlp, deno, or ffmpeg."""
    arch = (machine or platform.machine() or "x86_64").lower()
    is_arm = "arm" in arch or "aarch64" in arch

    if target == "yt-dlp":
        if platform_name == "win32":
            return {
                "url": "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
                "archive": "none",
                "binary": "yt-dlp.exe",
            }
        if platform_name == "darwin":
            return {
                "url": "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos",
                "archive": "none",
                "binary": "yt-dlp",
            }
        filename = "yt-dlp_linux_aarch64" if is_arm else "yt-dlp_linux"
        return {
            "url": f"https://github.com/yt-dlp/yt-dlp/releases/latest/download/{filename}",
            "archive": "none",
            "binary": "yt-dlp",
        }

    if target == "deno":
        if platform_name == "win32":
            return {
                "url": "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip",
                "archive": "zip",
                "binary": "deno.exe",
            }
        if platform_name == "darwin":
            zip_name = "deno-aarch64-apple-darwin.zip" if is_arm else "deno-x86_64-apple-darwin.zip"
            return {
                "url": f"https://github.com/denoland/deno/releases/latest/download/{zip_name}",
                "archive": "zip",
                "binary": "deno",
            }
        zip_name = "deno-aarch64-unknown-linux-gnu.zip" if is_arm else "deno-x86_64-unknown-linux-gnu.zip"
        return {
            "url": f"https://github.com/denoland/deno/releases/latest/download/{zip_name}",
            "archive": "zip",
            "binary": "deno",
        }

    if target == "ffmpeg":
        if platform_name == "win32":
            return {
                "url": "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip",
                "archive": "zip",
                "binary": "ffmpeg.exe",
                "extra_binaries": ["ffmpeg.exe", "ffprobe.exe"],
            }
        if platform_name == "darwin":
            zip_name = "ffmpeg-master-latest-macosarm64-gpl.zip" if is_arm else "ffmpeg-master-latest-macos64-gpl.zip"
            return {
                "url": f"https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/{zip_name}",
                "archive": "zip",
                "binary": "ffmpeg",
                "extra_binaries": ["ffmpeg", "ffprobe"],
            }
        tar_name = "ffmpeg-master-latest-linuxarm64-gpl.tar.xz" if is_arm else "ffmpeg-master-latest-linux64-gpl.tar.xz"
        return {
            "url": f"https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/{tar_name}",
            "archive": "tar.xz",
            "binary": "ffmpeg",
            "extra_binaries": ["ffmpeg", "ffprobe"],
        }

    raise ValueError(f"Unsupported tool target: {target}")


def resolve_ytdlp_executable():
    """Prefer managed yt-dlp in tools_dir, falling back to yt-dlp on PATH."""
    tools_dir = get_tools_dir()
    exe_name = "yt-dlp.exe" if sys.platform == "win32" else "yt-dlp"
    managed = os.path.join(tools_dir, exe_name)
    if os.path.isfile(managed):
        return managed
    return shutil.which("yt-dlp") or "yt-dlp"


def resolve_ffmpeg_executable():
    """Prefer managed ffmpeg in tools_dir, falling back to ffmpeg on PATH."""
    tools_dir = get_tools_dir()
    exe_name = "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"
    managed = os.path.join(tools_dir, exe_name)
    if os.path.isfile(managed):
        return managed
    return shutil.which("ffmpeg") or ""


def resolve_deno_executable(deno_path):
    """Resolve explicit deno_path (file or folder), or managed deno in tools_dir."""
    raw = (deno_path or "").strip().strip('"')
    if raw:
        expanded = os.path.expanduser(raw)
        if os.path.isdir(expanded):
            exe_name = "deno.exe" if sys.platform == "win32" else "deno"
            return os.path.join(expanded, exe_name)
        return expanded
    exe_name = "deno.exe" if sys.platform == "win32" else "deno"
    managed = os.path.join(get_tools_dir(), exe_name)
    if os.path.isfile(managed):
        return managed
    return ""


def sanitize_subdir(name):
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    cleaned = cleaned.strip("._ ")
    return cleaned[:120]


def build_ytdlp_cmd(
    url,
    output_dir,
    fmt="best",
    use_browser_cookies=False,
    rate_limit="",
    extract_mp3=False,
    deno_path="",
    playlist_subdir="",
    use_download_archive=False,
    referer="",
):
    """Build the yt-dlp CLI argument list and return (cmd, expanded_output_dir)."""
    url = normalize_ytdlp_url(url)
    expanded_dir = os.path.expanduser(output_dir or "~/Downloads/media-archive")
    clean_subdir = sanitize_subdir(playlist_subdir)
    if clean_subdir:
        expanded_dir = os.path.join(expanded_dir, clean_subdir)
    cmd = [
        resolve_ytdlp_executable(),
        "--newline",
        "--progress",
        "--no-playlist",
        "-P",
        expanded_dir,
        "-o",
        "%(uploader,channel&{:.40s} - |)s%(title,description|Video).90s [%(id)s].%(ext)s",
    ]

    if use_download_archive:
        cmd.extend(["--download-archive", os.path.join(expanded_dir, ".ytdlp-archive.txt")])

    resolved_deno = resolve_deno_executable(deno_path)
    if resolved_deno:
        cmd.extend(["--js-runtimes", f"deno:{resolved_deno}"])

    cmd.extend(["--no-simulate", "--print", f"after_move:{FILEPATH_MARKER}%(filepath)s"])

    if use_browser_cookies:
        cmd.extend(["--cookies-from-browser", "firefox"])

    if referer and referer.startswith(("http://", "https://")) and referer != url:
        cmd.extend(["--referer", referer])

    if rate_limit and re.fullmatch(r"\d+(?:\.\d+)?[KMGkmg]?", str(rate_limit).strip()):
        cmd.extend(["--limit-rate", str(rate_limit).strip()])

    audio_pref = "(ba[format_note*=original]/ba[language^=en]/ba)"

    if fmt == "audio":
        cmd.extend(["-f", "ba[format_note*=original]/ba[language^=en]/ba/b", "-x", "--audio-format", "mp3"])
    elif fmt == "1080p":
        cmd.extend(["-f", f"bv*[height<=1080]+{audio_pref}/bv*[height<=1080]+ba/b[height<=1080]/b"])
    elif fmt == "720p":
        cmd.extend(["-f", f"bv*[height<=720]+{audio_pref}/bv*[height<=720]+ba/b[height<=720]/b"])
    elif fmt == "480p":
        cmd.extend(["-f", f"bv*[height<=480]+{audio_pref}/bv*[height<=480]+ba/b[height<=480]/b"])
    else:
        cmd.extend(["-f", f"bv*+{audio_pref}/bv*+ba/b"])

    cmd.append(url)
    return cmd, expanded_dir


def handle_ping():
    """Report yt-dlp version, deno/ffmpeg availability, and managed tools directory."""
    ytdlp_path = resolve_ytdlp_executable()
    ytdlp_exists = os.path.isfile(ytdlp_path) or bool(shutil.which(ytdlp_path))
    ffmpeg_path = resolve_ffmpeg_executable()
    env = build_subprocess_env()
    deno_path = resolve_deno_executable("") or shutil.which("deno", path=env.get("PATH"))
    version = None
    err = None

    if ytdlp_exists:
        try:
            res = subprocess.run(
                [ytdlp_path, "--version"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
                **win_subprocess_kwargs(),
            )
            version = res.stdout.strip()
        except Exception as exc:
            err = str(exc)
    else:
        err = "yt-dlp executable not found in PATH or managed tools folder"

    send_message(
        {
            "type": "pong",
            "host_version": HOST_VERSION,
            "ytdlp_version": version,
            "deno": bool(deno_path),
            "ffmpeg": bool(ffmpeg_path),
            "ytdlp_error": err,
            "tools_dir": get_tools_dir(),
        }
    )


def extract_mp3_from_video(video_path):
    """Extract an MP3 file alongside video_path using ffmpeg, keeping the video file."""
    if not video_path or not os.path.exists(video_path):
        return False, "Downloaded video file not found for MP3 extraction"

    mp3_path = os.path.splitext(video_path)[0] + ".mp3"
    ffmpeg_cmd = [
        resolve_ffmpeg_executable() or "ffmpeg",
        "-y",
        "-i",
        video_path,
        "-vn",
        "-codec:a",
        "libmp3lame",
        "-q:a",
        "2",
        mp3_path,
    ]
    try:
        res = subprocess.run(
            ffmpeg_cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            **win_subprocess_kwargs(),
        )
        if res.returncode != 0:
            err_tail = (res.stderr or "").strip().splitlines()
            return False, err_tail[-1] if err_tail else f"ffmpeg exited with code {res.returncode}"
        return True, mp3_path
    except FileNotFoundError:
        return False, "Video downloaded, but ffmpeg is not installed in PATH for MP3 extraction"
    except Exception as exc:
        return False, str(exc)


def needs_ytdlp_update(lines):
    text = "\n".join(lines).lower()
    markers = (
        "older than 90 days",
        "error solving",
        "signature solving failed",
        "n challenge solving failed",
        "yt-dlp -u",
    )
    return any(m in text for m in markers)


def format_cmd(cmd):
    if sys.platform == "win32":
        return subprocess.list2cmdline(cmd)
    return shlex.join(cmd)


def build_subprocess_env():
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    tools_dir = get_tools_dir()
    if os.path.isdir(tools_dir):
        env["PATH"] = tools_dir + os.pathsep + env.get("PATH", "")
    if sys.platform == "win32" and not shutil.which("deno", path=env.get("PATH")):
        local_app_data = os.environ.get("LOCALAPPDATA", "")
        extra_dirs = [
            os.path.join(os.path.expanduser("~"), ".deno", "bin"),
            os.path.join(local_app_data, "Microsoft", "WinGet", "Links"),
            os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "Deno", "bin"),
        ]
        if local_app_data:
            extra_dirs.extend(
                glob.glob(os.path.join(local_app_data, "Microsoft", "WinGet", "Packages", "DenoLand.Deno*"))
            )
        existing = [d for d in extra_dirs if d and os.path.isdir(d)]
        if existing:
            env["PATH"] = os.pathsep.join(existing) + os.pathsep + env.get("PATH", "")
    return env


def append_metadata_entry(output_dir, entry):
    """Append one JSON line to metadata.jsonl inside output_dir (best-effort)."""
    try:
        os.makedirs(output_dir, exist_ok=True)
        meta_path = os.path.join(output_dir, "metadata.jsonl")
        payload = {
            "downloadedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            **entry,
        }
        with open(meta_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(payload, ensure_ascii=False) + "\n")
    except Exception as exc:
        log_debug(f"metadata write failed: {exc}")


def run_download(
    item_id,
    url,
    output_dir,
    fmt,
    use_browser_cookies=False,
    rate_limit="",
    extract_mp3=False,
    deno_path="",
    playlist_subdir="",
    save_metadata=False,
    title="",
    use_download_archive=False,
    referer="",
):
    global _active_proc, _active_id, _cancel_requested

    try:
        cmd, expanded_dir = build_ytdlp_cmd(
            url,
            output_dir,
            fmt,
            use_browser_cookies=use_browser_cookies,
            rate_limit=rate_limit,
            extract_mp3=extract_mp3,
            deno_path=deno_path,
            playlist_subdir=playlist_subdir,
            use_download_archive=use_download_archive,
            referer=referer,
        )
        os.makedirs(expanded_dir, exist_ok=True)
    except Exception as exc:
        log_debug(f"[{item_id}] dir error: {exc}")
        send_message({"type": "error", "id": item_id, "error": str(exc)})
        return

    cmd_str = format_cmd(cmd)
    log_debug(f"[{item_id}] starting: {cmd_str}")
    send_message({"type": "progress", "id": item_id, "statusLine": f"Starting yt-dlp -> {expanded_dir}"})

    try:
        env = build_subprocess_env()
        # Always detach stdin so yt-dlp/ffmpeg cannot read from Firefox's native messaging pipe.
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
            **win_subprocess_kwargs(),
        )
    except FileNotFoundError:
        send_message({"type": "error", "id": item_id, "error": "yt-dlp not found in PATH", "command": cmd_str})
        return
    except Exception as exc:
        send_message({"type": "error", "id": item_id, "error": str(exc), "command": cmd_str})
        return

    with _proc_lock:
        _active_proc = proc
        _active_id = item_id
        _cancel_requested = False

    last_filename = None
    final_filepath = None
    last_lines = []
    stream_error = None

    try:
        assert proc.stdout is not None
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            stripped = line.strip()
            if not stripped:
                continue

            if stripped.startswith(FILEPATH_MARKER):
                final_filepath = stripped[len(FILEPATH_MARKER) :].strip()
                last_filename = os.path.basename(final_filepath)
                continue

            last_lines.append(stripped)
            if len(last_lines) > 30:
                last_lines.pop(0)

            parsed = parse_progress_line(stripped)
            if not parsed:
                send_message({"type": "progress", "id": item_id, "statusLine": stripped[:160]})
                continue

            if parsed["kind"] == "filename":
                last_filename = parsed["filename"]
                send_message({
                    "type": "progress",
                    "id": item_id,
                    "filename": last_filename,
                    "statusLine": stripped[:160],
                })
            elif parsed["kind"] == "progress":
                payload = {
                    "type": "progress",
                    "id": item_id,
                    "percent": parsed["percent"],
                    "speed": parsed["speed"],
                    "eta": parsed["eta"],
                    "statusLine": "",
                }
                if last_filename:
                    payload["filename"] = last_filename
                send_message(payload)

        rc = proc.wait()
    except Exception as exc:
        stream_error = str(exc)
        rc = -1
    finally:
        with _proc_lock:
            was_cancelled = _cancel_requested
            _active_proc = None
            _active_id = None
            _cancel_requested = False

    if was_cancelled:
        log_debug(f"[{item_id}] cancelled")
        send_message({"type": "cancelled", "id": item_id})
    elif stream_error:
        log_debug(f"[{item_id}] stream_error: {stream_error}")
        send_message({
            "type": "error",
            "id": item_id,
            "error": stream_error,
            "command": cmd_str,
            "details": "\n".join(last_lines),
        })
    elif rc == 0:
        mp3_filename = ""
        if extract_mp3 and fmt != "audio":
            video_path = final_filepath or (os.path.join(expanded_dir, last_filename) if last_filename else None)
            send_message({"type": "progress", "id": item_id, "percent": 100, "statusLine": "Extracting MP3 audio..."})
            ok, mp3_or_err = extract_mp3_from_video(video_path)
            if not ok:
                log_debug(f"[{item_id}] mp3 extract failed: {mp3_or_err}")
                send_message({
                    "type": "error",
                    "id": item_id,
                    "error": mp3_or_err,
                    "command": cmd_str,
                    "details": "\n".join(last_lines),
                })
                return
            mp3_filename = os.path.basename(mp3_or_err)

        if save_metadata:
            entry = {
                "url": normalize_ytdlp_url(url),
                "title": title or last_filename or "",
                "filename": last_filename or "",
                "format": fmt,
            }
            if mp3_filename:
                entry["mp3"] = mp3_filename
            append_metadata_entry(expanded_dir, entry)

        resolved_file = final_filepath or (os.path.join(expanded_dir, last_filename) if last_filename else "")
        log_debug(f"[{item_id}] completed filePath={resolved_file!r} folderPath={expanded_dir!r}")
        payload = {"type": "completed", "id": item_id, "folderPath": expanded_dir}
        if last_filename:
            payload["filename"] = last_filename
        if resolved_file:
            payload["filePath"] = resolved_file
        send_message(payload)
    else:
        err_lines = [l for l in last_lines if "ERROR:" in l or "WARNING:" in l]
        err_detail = "\n".join(err_lines[-3:]) if err_lines else (last_lines[-1] if last_lines else f"yt-dlp exited with code {rc}")
        log_debug(f"[{item_id}] failed rc={rc}: {err_detail}")
        send_message({
            "type": "error",
            "id": item_id,
            "error": err_detail,
            "command": cmd_str,
            "details": "\n".join(last_lines),
            "updateSuggested": needs_ytdlp_update(last_lines),
        })


def parse_playlist_json(data):
    playlist_title = (data.get("title") or "").strip()
    entries = []
    for entry in data.get("entries") or []:
        if not isinstance(entry, dict):
            continue
        title = (entry.get("title") or "").strip()
        if title in ("[Private video]", "[Deleted video]"):
            continue
        vid_id = entry.get("id")
        raw_url = entry.get("webpage_url") or entry.get("url") or ""
        if raw_url and not raw_url.startswith("http") and vid_id:
            raw_url = f"https://www.youtube.com/watch?v={vid_id}"
        elif not raw_url and vid_id:
            raw_url = f"https://www.youtube.com/watch?v={vid_id}"
        if not raw_url:
            continue
        entries.append(
            {
                "url": raw_url,
                "title": title or vid_id or raw_url,
            }
        )
    return playlist_title, entries


def handle_expand_playlist(request_id, url, use_browser_cookies=False, deno_path=""):
    cmd = [
        resolve_ytdlp_executable(),
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
    ]
    resolved_deno = resolve_deno_executable(deno_path)
    if resolved_deno:
        cmd.extend(["--js-runtimes", f"deno:{resolved_deno}"])
    if use_browser_cookies:
        cmd.extend(["--cookies-from-browser", "firefox"])

    if referer and referer.startswith(("http://", "https://")) and referer != url:
        cmd.extend(["--referer", referer])
    cmd.append(normalize_ytdlp_url(url))

    try:
        env = build_subprocess_env()
        res = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
            env=env,
            **win_subprocess_kwargs(),
        )
        if res.returncode != 0:
            err_lines = (res.stderr or res.stdout or "").strip().splitlines()
            err_msg = err_lines[-1] if err_lines else f"yt-dlp exited with code {res.returncode}"
            send_message({"type": "playlistError", "requestId": request_id, "error": err_msg})
            return

        data = json.loads(res.stdout)
        playlist_title, entries = parse_playlist_json(data)
        send_message(
            {
                "type": "playlistExpanded",
                "requestId": request_id,
                "title": playlist_title,
                "entries": entries,
            }
        )
    except Exception as exc:
        send_message({"type": "playlistError", "requestId": request_id, "error": str(exc)})


def handle_self_update(request_id):
    """Download the latest marf_host binary (or script) and replace in place."""
    is_frozen = bool(getattr(sys, "frozen", False))
    if is_frozen and sys.platform == "win32":
        url = "https://github.com/vrum/firefox-media-archiver/releases/latest/download/marf_host.exe"
        target_path = sys.executable
    else:
        url = "https://raw.githubusercontent.com/vrum/firefox-media-archiver/main/native-host/marf_host.py"
        target_path = os.path.abspath(__file__)

    tmp_new = target_path + ".new"
    tmp_old = target_path + ".old"

    try:
        req = urllib.request.Request(url, headers={"User-Agent": "marf-native-host/1.0"})
        send_message({
            "type": "toolProgress",
            "requestId": request_id,
            "target": "marf_host",
            "statusLine": "Downloading latest marf_host...",
        })
        with urllib.request.urlopen(req, timeout=60) as resp, open(tmp_new, "wb") as out_f:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            last_report = 0.0
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                out_f.write(chunk)
                downloaded += len(chunk)
                now = time.monotonic()
                if now - last_report >= 0.35:
                    last_report = now
                    mb_done = downloaded / (1024 * 1024)
                    if total > 0:
                        pct = int((downloaded * 100) / total)
                        status_line = f"Downloading marf_host: {mb_done:.1f} / {total / (1024 * 1024):.1f} MB ({pct}%)"
                    else:
                        status_line = f"Downloading marf_host: {mb_done:.1f} MB"
                    send_message({
                        "type": "toolProgress",
                        "requestId": request_id,
                        "target": "marf_host",
                        "statusLine": status_line,
                    })

        if sys.platform != "win32":
            os.chmod(tmp_new, 0o755)

        if is_frozen and sys.platform == "win32":
            # Windows allows renaming a running .exe so the new binary can take its place.
            if os.path.exists(tmp_old):
                try:
                    os.remove(tmp_old)
                except Exception:
                    pass
            os.replace(target_path, tmp_old)
            os.replace(tmp_new, target_path)
        else:
            os.replace(tmp_new, target_path)

        send_message({
            "type": "toolUpdated",
            "requestId": request_id,
            "target": "marf_host",
            "ok": True,
            "output": "Updated marf_host; reconnecting...",
        })
    except Exception as exc:
        if os.path.exists(tmp_new):
            try:
                os.remove(tmp_new)
            except Exception:
                pass
        send_message({
            "type": "toolUpdated",
            "requestId": request_id,
            "target": "marf_host",
            "ok": False,
            "output": f"Failed to update marf_host: {exc}",
        })


def handle_update_tool(request_id, target, channel="stable", deno_path=""):
    if target == "marf_host":
        handle_self_update(request_id)
        return
    if target == "ffmpeg":
        # FFmpeg has no built-in self-updater; re-fetch the latest static build.
        handle_install_tool(request_id, "ffmpeg")
        return

    env = build_subprocess_env()
    if target == "deno":
        deno_exe = resolve_deno_executable(deno_path) or shutil.which("deno", path=env.get("PATH"))
        if not deno_exe:
            send_message({
                "type": "toolUpdated",
                "requestId": request_id,
                "target": target,
                "ok": False,
                "output": "deno executable not found in PATH",
            })
            return
        cmd = [deno_exe, "upgrade"]
    else:
        cmd = [resolve_ytdlp_executable(), "--update-to", "nightly"] if channel == "nightly" else [resolve_ytdlp_executable(), "-U"]

    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
            **win_subprocess_kwargs(),
        )
        lines = []
        assert proc.stdout is not None
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            stripped = line.strip()
            if not stripped:
                continue
            lines.append(stripped)
            send_message({
                "type": "toolProgress",
                "requestId": request_id,
                "target": target,
                "statusLine": "\n".join(lines[-8:]),
            })
        rc = proc.wait(timeout=180)
        output = "\n".join(lines).strip()
        ok = rc == 0
        if target == "yt-dlp" and ok:
            handle_ping()
        send_message({
            "type": "toolUpdated",
            "requestId": request_id,
            "target": target,
            "ok": ok,
            "output": output or (f"{target} updated" if ok else f"Exited with code {rc}"),
        })
    except Exception as exc:
        send_message({
            "type": "toolUpdated",
            "requestId": request_id,
            "target": target,
            "ok": False,
            "output": str(exc),
        })


def handle_install_tool(request_id, target):
    """Download and install yt-dlp, deno, or ffmpeg into the managed tools directory."""
    try:
        spec = get_tool_download_spec(target)
        tools_dir = get_tools_dir()
        os.makedirs(tools_dir, exist_ok=True)
        dest_path = os.path.join(tools_dir, spec["binary"])
        tmp_dl = dest_path + ".download"
        binaries = spec.get("extra_binaries") or [spec["binary"]]
        installed_paths = []

        req = urllib.request.Request(spec["url"], headers={"User-Agent": "dlv-native-host/1.0"})
        send_message({
            "type": "toolProgress",
            "requestId": request_id,
            "target": target,
            "statusLine": f"Connecting to GitHub Releases for {target}...",
        })
        with urllib.request.urlopen(req, timeout=60) as resp, open(tmp_dl, "wb") as out_f:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            last_report = 0.0
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                out_f.write(chunk)
                downloaded += len(chunk)
                now = time.monotonic()
                if now - last_report >= 0.35:
                    last_report = now
                    mb_done = downloaded / (1024 * 1024)
                    if total > 0:
                        mb_total = total / (1024 * 1024)
                        pct = int((downloaded * 100) / total)
                        status_line = f"Downloading {target}: {mb_done:.1f} / {mb_total:.1f} MB ({pct}%)"
                    else:
                        status_line = f"Downloading {target}: {mb_done:.1f} MB"
                    send_message({
                        "type": "toolProgress",
                        "requestId": request_id,
                        "target": target,
                        "statusLine": status_line,
                    })

        if spec["archive"] in ("zip", "tar.xz"):
            send_message({
                "type": "toolProgress",
                "requestId": request_id,
                "target": target,
                "statusLine": f"Extracting {target}...",
            })

        if spec["archive"] == "zip":
            with zipfile.ZipFile(tmp_dl, "r") as zf:
                for bin_name in binaries:
                    member = next(
                        (name for name in zf.namelist() if os.path.basename(name) == bin_name),
                        None,
                    )
                    if not member:
                        if bin_name == spec["binary"]:
                            raise RuntimeError(f"{bin_name} not found inside downloaded archive")
                        continue
                    out_bin = os.path.join(tools_dir, bin_name)
                    tmp_bin = out_bin + ".new"
                    with zf.open(member) as src_f, open(tmp_bin, "wb") as dst_f:
                        shutil.copyfileobj(src_f, dst_f)
                    os.replace(tmp_bin, out_bin)
                    installed_paths.append(out_bin)
            os.remove(tmp_dl)
        elif spec["archive"] == "tar.xz":
            with tarfile.open(tmp_dl, "r:xz") as tf:
                for bin_name in binaries:
                    member = next(
                        (m for m in tf.getmembers() if m.isfile() and os.path.basename(m.name) == bin_name),
                        None,
                    )
                    if not member:
                        if bin_name == spec["binary"]:
                            raise RuntimeError(f"{bin_name} not found inside downloaded archive")
                        continue
                    out_bin = os.path.join(tools_dir, bin_name)
                    tmp_bin = out_bin + ".new"
                    src_f = tf.extractfile(member)
                    assert src_f is not None
                    with src_f, open(tmp_bin, "wb") as dst_f:
                        shutil.copyfileobj(src_f, dst_f)
                    os.replace(tmp_bin, out_bin)
                    installed_paths.append(out_bin)
            os.remove(tmp_dl)
        else:
            os.replace(tmp_dl, dest_path)
            installed_paths.append(dest_path)

        if sys.platform != "win32":
            for p in installed_paths:
                os.chmod(p, 0o755)

        if target in ("yt-dlp", "ffmpeg", "deno"):
            handle_ping()

        send_message({
            "type": "toolUpdated",
            "requestId": request_id,
            "target": target,
            "ok": True,
            "output": f"Installed {target} to {dest_path}",
        })
    except Exception as exc:
        send_message({
            "type": "toolUpdated",
            "requestId": request_id,
            "target": target,
            "ok": False,
            "output": f"Failed to install {target}: {exc}",
        })


def handle_open_folder(output_dir):
    """Open the configured download directory in the OS file manager."""
    expanded = os.path.expanduser(output_dir or "~/Downloads/media-archive")
    try:
        os.makedirs(expanded, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(expanded)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", expanded], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            subprocess.Popen(["xdg-open", expanded], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as exc:
        log_debug(f"open_folder failed: {exc}")


def handle_open_file(file_path, fallback_dir=""):
    """Open a downloaded file in the OS default application (or fallback to its folder)."""
    expanded = os.path.expanduser(file_path) if file_path else ""
    exists = bool(expanded and os.path.exists(expanded))
    log_debug(f"open_file: file_path={file_path!r} exists={exists} fallback_dir={fallback_dir!r}")
    if not exists:
        if fallback_dir:
            handle_open_folder(fallback_dir)
        return
    try:
        if sys.platform == "win32":
            os.startfile(expanded)  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", expanded], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            subprocess.Popen(["xdg-open", expanded], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as exc:
        log_debug(f"open_file failed: {exc}")


def handle_cancel(item_id):
    global _cancel_requested
    proc_to_kill = None
    with _proc_lock:
        if _active_proc is not None and (_active_id == item_id or item_id is None):
            _cancel_requested = True
            proc_to_kill = _active_proc
            try:
                _active_proc.terminate()
            except Exception:
                pass
    if proc_to_kill is not None:
        def _force_kill():
            try:
                if proc_to_kill.poll() is None:
                    proc_to_kill.kill()
            except Exception:
                pass
        threading.Timer(2.0, _force_kill).start()


def main():
    if getattr(sys, "frozen", False):
        old_exe = sys.executable + ".old"
        if os.path.exists(old_exe):
            try:
                os.remove(old_exe)
            except Exception:
                pass

    try:
        if os.path.exists(LOG_PATH) and os.path.getsize(LOG_PATH) > 512 * 1024:
            os.replace(LOG_PATH, LOG_PATH + ".1")
    except Exception:
        pass

    if sys.platform == "win32":
        # Firefox native messaging requires raw binary stdio without CRLF translation.
        import msvcrt

        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

    while True:
        msg = read_message()
        if msg is None:
            break

        msg_type = msg.get("type")
        if msg_type == "ping":
            handle_ping()
        elif msg_type == "download":
            t = threading.Thread(
                target=run_download,
                args=(
                    msg.get("id"),
                    msg.get("url"),
                    msg.get("outputDir", "~/Downloads/media-archive"),
                    msg.get("format", "best"),
                    bool(msg.get("useBrowserCookies", False)),
                    msg.get("rateLimit", ""),
                    bool(msg.get("extractMp3", False)),
                    msg.get("denoPath", ""),
                    msg.get("playlistSubdir", ""),
                    bool(msg.get("saveMetadata", False)),
                    msg.get("title", ""),
                    bool(msg.get("useDownloadArchive", False)),
                    msg.get("referer", ""),
                ),
                daemon=True,
            )
            t.start()
        elif msg_type == "expandPlaylist":
            t = threading.Thread(
                target=handle_expand_playlist,
                args=(
                    msg.get("requestId"),
                    msg.get("url"),
                    bool(msg.get("useBrowserCookies", False)),
                    msg.get("denoPath", ""),
                ),
                daemon=True,
            )
            t.start()
        elif msg_type == "updateTool":
            t = threading.Thread(
                target=handle_update_tool,
                args=(
                    msg.get("requestId"),
                    msg.get("target", "yt-dlp"),
                    msg.get("channel", "stable"),
                    msg.get("denoPath", ""),
                ),
                daemon=True,
            )
            t.start()
        elif msg_type == "installTool":
            t = threading.Thread(
                target=handle_install_tool,
                args=(
                    msg.get("requestId"),
                    msg.get("target", "yt-dlp"),
                ),
                daemon=True,
            )
            t.start()
        elif msg_type == "openFolder":
            handle_open_folder(msg.get("outputDir", "~/Downloads/media-archive"))
        elif msg_type == "openFile":
            handle_open_file(msg.get("filePath", ""), msg.get("folderPath", ""))
        elif msg_type == "cancel":
            handle_cancel(msg.get("id"))


if __name__ == "__main__":
    main()
