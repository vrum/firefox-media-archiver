# Media Archiver

A lightweight Firefox extension + `yt-dlp` native messaging host for archiving videos, playlists, audio, and images from web pages with a persistent download queue in the sidebar.

## Features

- **Sidebar Media Browser**: Scans the active tab (DOM + network requests) for videos, audio, HLS/DASH streams, and images, including MSE players, Facebook feed videos, and `old.reddit.com` `v.redd.it` posts.
- **Individual & Bulk Enqueue**: Download single items or click **Download All** for all currently filtered media on the page.
- **Download Page & Playlists via `yt-dlp`**: Click **Download Page (yt-dlp)** for a single video, or **Queue Playlist (yt-dlp)** when viewing a YouTube playlist (saving files into a subfolder named after the playlist).
- **Download Video + Extract MP3 (`+ MP3`)**: Download and keep the video file, then extract an `.mp3` alongside it using `ffmpeg`.
- **Respectful Persistent Serial Queue**: Downloads run 1 at a time with a configurable delay between downloads (default `5s`), persist across Firefox restarts via `browser.storage.local`, and automatically pause after 3 consecutive failures from the same source site.
- **One-Click Tool Management**: Download or update standalone `yt-dlp` and `deno` binaries directly from **Settings → Tools & Updates**, with automatic update prompts when `yt-dlp` reports solver/version errors.
- **Failure Diagnostics**: Click any failed Queue card to inspect and copy the exact command and output log.

---

## Architecture

- `extension/` — Firefox WebExtension (Manifest V2, zero build step, ES modules).
- `native-host/` — Python 3 native messaging bridge (`dlv_host.py`) with Windows/Linux installers and PyInstaller build scripts for standalone packaging.
- `tests/` — Node and Python unit tests.

---

## Prerequisites

- **Mozilla Firefox** (109.0 or newer).
- **For `yt-dlp` support (optional — direct image/video file downloads work without it):**
  - **Python 3** (in `PATH`, unless using a PyInstaller-built `dlv_host` binary)
  - **`yt-dlp`**, **`deno`**, and **`ffmpeg`** (can be installed via `winget` / package manager, or downloaded in one click from **Settings → Tools & Updates** once the native host is registered; `ffmpeg` is required for merging separate streams and `+ MP3` extraction)

---

## Windows Installation

### 1. Install Prerequisites (optional if downloading tools from Settings)

```powershell
winget install Python.Python.3.12
winget install yt-dlp.yt-dlp
winget install DenoLand.Deno
winget install Gyan.FFmpeg
```

Restart your terminal (and Firefox, if open) so `PATH` updates take effect.

### 2. (Optional) Build Standalone Native Host with PyInstaller

To run `dlv_host` without requiring Python on the target machine:

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\build_exe.ps1
```

This produces `native-host\dist\dlv_host.exe`.

### 3. Register the Native Messaging Host

From the repository root, run:

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\install.ps1
```

This writes `%LOCALAPPDATA%\dlv_host\dlv_host.json` (registering `dlv_host.exe` if built, otherwise `dlv_host.bat`) and sets `HKCU:\Software\Mozilla\NativeMessagingHosts\dlv_host` for extension ID `dlv@local.extension`.

> **Note:** Do not move or delete the repository folder after running `install.ps1`, as the native messaging manifest points to its path. If you move it, re-run `install.ps1`.

### 4. Load the Extension in Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `extension\manifest.json`.
3. Click the **Media Archiver** toolbar icon (or View → Sidebar → **Media Archiver**).
4. Verify the top-right status pill shows **`yt-dlp <version>`** with a green dot (if `yt-dlp` isn't installed yet, open **Settings → Tools & Updates** and click **Download yt-dlp** and **Download Deno**).

> **Permanent Installation:** Release Firefox unloads temporary add-ons on restart (your queue/settings in `browser.storage.local` are preserved). For permanent installation, zip the *contents* of `extension/` (with `manifest.json` at the zip root) and submit it on [addons.mozilla.org](https://addons.mozilla.org/) as **Unlisted (Self-Distributed)** to obtain a signed `.xpi`, or use Firefox Developer Edition / Nightly with `xpinstall.signatures.required` set to `false` in `about:config`.

---

## Linux & macOS Installation

Python 3 is normally preinstalled or available on Linux and macOS, so no PyInstaller build is needed (though `./native-host/build.sh` is available if desired).

1. Ensure `python3` is installed (and optionally `yt-dlp`, `ffmpeg`, `deno`, or use **Download yt-dlp** / **Download Deno** / **Download FFmpeg** in **Settings → Tools & Updates** after registering the host).
2. Register the native messaging host (auto-detects `~/.mozilla/native-messaging-hosts/` on Linux and `~/Library/Application Support/Mozilla/NativeMessagingHosts/` on macOS):
   ```bash
   ./native-host/install.sh
   ```
3. Open `about:debugging#/runtime/this-firefox` in Firefox, click **Load Temporary Add-on...**, and select `extension/manifest.json`.

---

## Usage

- **Media Tab**:
  - Filter by **All**, **Video**, **Audio**, or **Image**, search by name/URL, set minimum video/audio file size (`> 250 KB` default), or toggle **Hide tiny** to filter out small icons and reaction clips.
  - Click **Download** on any item, **`+ MP3`** on a video to also extract an MP3 while keeping the video, or **Download All (N)** to enqueue everything currently shown.
  - Click **Rescan** if media loaded dynamically after the page finished loading.
- **Download Page / Queue Playlist (`yt-dlp`)**:
  - **Download Page (yt-dlp)** (and **`+ MP3`**) enqueues the current tab's URL via `yt-dlp`.
  - When a YouTube `list=` parameter is detected, **Queue Playlist (yt-dlp)** (and **`+ MP3`**) appears to expand and queue each video in the playlist individually, saving files into a subfolder named after the playlist inside your `yt-dlp` output directory.
- **Queue Tab**:
  - Monitor progress, speed, ETA, and live `yt-dlp` status lines.
  - Use **Pause/Resume**, **Retry Failed**, **Clear Done**, **Clear All**, **Cancel**, **Retry**, and **Remove**.
  - Click any failed card to view and copy the exact `yt-dlp` command and full output log.
  - Automatically pauses if 3 consecutive downloads from the same source website fail.
- **Settings Tab**:
  - Configure the `yt-dlp` output directory (default `~/Downloads/dlv`), quality preset (`best`, `1080p`, `720p`, `480p`, `audio`), speed limit, delay between downloads (`5s` default), optional **Deno Path** (`--js-runtimes deno:<path>`), direct download subfolder (`dlv`), Firefox cookies (`--cookies-from-browser firefox`), and startup auto-resume.
  - Download standalone `yt-dlp`, `deno`, and `ffmpeg` (`yt-dlp/FFmpeg-Builds`) binaries or run updates (`yt-dlp -U` / `yt-dlp --update-to nightly` / `deno upgrade`) directly from **Tools & Updates**.

---

## Running Tests

```bash
node --test tests/test_queue.mjs
python3 -m unittest discover -s tests -p "test_*.py" -v
```

---

## Manual Build Instructions

### 1. Package the Firefox Extension (`.zip` / `.xpi`)

The extension uses plain ES modules with no bundler or build step required. To package it for distribution or AMO upload, zip the **contents** of `extension/` so `manifest.json` is at the archive root:

**Linux / macOS:**
```bash
cd extension
zip -r ../media-archiver.zip .
```

**Windows (PowerShell):**
```powershell
Compress-Archive -Path .\extension\* -DestinationPath .\media-archiver.zip -Force
```

*(Alternatively, with Mozilla's `web-ext` CLI: `npx web-ext build -s extension -a dist`.)*

### 2. Build the Standalone Native Host (`dlv_host`)

You can run the helper scripts (`.\native-host\build_exe.ps1` on Windows or `./native-host/build.sh` on Linux), or invoke PyInstaller manually from `native-host/`:

```bash
cd native-host
pip install pyinstaller
pyinstaller --onefile --console --clean --name dlv_host dlv_host.py
```

> **Important:** Keep `--console` (do **not** use `--noconsole` / `--windowed`), because Firefox native messaging communicates with `dlv_host` over `stdin`/`stdout` pipes.

The output binary is created at `native-host/dist/dlv_host.exe` (Windows) or `native-host/dist/dlv_host` (Linux). Run `.\native-host\install.ps1` or `./native-host/install.sh` afterward to register it with Firefox.

---

## Disclaimers

- **Intended Use & Copyright:** Media Archiver is a personal archiving utility. You are solely responsible for how you use this software and for ensuring your downloads comply with applicable copyright laws, fair use rules, and the terms of service of any websites you access. Do not use this tool to infringe intellectual property rights or circumvent DRM/access controls.
- **No Affiliation:** This project is an independent open-source tool and is not affiliated with, endorsed by, or sponsored by Mozilla, Firefox, YouTube, Facebook, Reddit, `yt-dlp`, `Deno`, or `FFmpeg`.
- **No Warranty:** This software is provided "AS IS", without warranty of any kind, express or implied.

---

## License

Licensed under the [MIT License](LICENSE).
