# Media Archiver

A lightweight Firefox extension + `yt-dlp` native messaging host for archiving videos, playlists, audio, and images from web pages with a persistent download queue in the sidebar.

## Features

- **Sidebar Media Browser**: Scans the active tab (DOM + network requests) for videos, audio, HLS/DASH streams, and images, including YouTube/MSE players, Facebook feed videos, and `old.reddit.com` `v.redd.it` posts.
- **Individual & Bulk Enqueue**: Download single items or click **Download All** for all currently filtered media on the page.
- **Download Page & Playlists via `yt-dlp`**: Click **Download Page (yt-dlp)** for a single video, or **Queue Playlist (yt-dlp)** when watching/viewing a YouTube playlist.
- **Download Video + Extract MP3 (`+ MP3`)**: Download and keep the video file, then extract an `.mp3` alongside it using `ffmpeg`.
- **Respectful Persistent Serial Queue**: Downloads run 1 at a time with a configurable delay between downloads (default `5s`), persist across Firefox restarts via `browser.storage.local`, and automatically pause after 3 consecutive failures from the same source site.
- **Queue & Format Controls**: Pause/Resume, Cancel, Retry, Retry Failed, Clear Done, Clear All, speed limits (`--limit-rate`), and optional Firefox logged-in session cookies (`--cookies-from-browser firefox`).

---

## Prerequisites

- **Mozilla Firefox** (109.0 or newer).
- **For `yt-dlp` support (optional — direct image/video file downloads work without it):**
  - **Python 3** (in `PATH`)
  - **`yt-dlp`** (in `PATH`)
  - **`ffmpeg`** (recommended, in `PATH`, required by `yt-dlp` when merging separate video/audio streams or converting audio to MP3)
  - **`deno`** or **Node.js** (recommended for YouTube when using `--cookies-from-browser`, required by `yt-dlp`'s EJS solver)

---

## Windows Installation

### 1. Install Prerequisites (for `yt-dlp` support)

Open PowerShell or Command Prompt and install Python 3, `yt-dlp`, and `ffmpeg` (for example, using `winget`):

```powershell
winget install Python.Python.3.12
winget install yt-dlp.yt-dlp
winget install Gyan.FFmpeg
```

Restart your terminal (and Firefox, if it is already open) so the updated `PATH` takes effect, then verify:

```powershell
python --version
yt-dlp --version
ffmpeg -version
```

### 2. (Optional) Build Standalone Native Host with PyInstaller

To distribute or run `dlv_host` without requiring Python on the target machine:

- **Windows:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\native-host\build_exe.ps1
  ```
  Produces `native-host\dist\dlv_host.exe`. Re-run `.\native-host\install.ps1` and it will automatically register `dlv_host.exe` instead of `dlv_host.bat`.
- **Linux:**
  ```bash
  ./native-host/build.sh
  ```
  Produces `native-host/dist/dlv_host`. Re-run `./native-host/install.sh` to register it.

### 3. Register the Native Messaging Host

From the root of this repository, run:

```powershell
powershell -ExecutionPolicy Bypass -File .\native-host\install.ps1
```

This script:
- Writes `%LOCALAPPDATA%\dlv_host\dlv_host.json` pointing to `native-host\dlv_host.bat`
- Registers `HKCU:\Software\Mozilla\NativeMessagingHosts\dlv_host` for extension ID `dlv@local.extension`
- Checks that `python`/`py`, `yt-dlp`, and `ffmpeg` are reachable in `PATH`

> **Note:** Do not move or delete the repository folder after running `install.ps1`, as the registry/manifest points directly to `native-host\dlv_host.bat`. If you move the folder, re-run `install.ps1`.

### 4. Load the Extension in Firefox

1. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**.
3. Browse to the repository's `extension\` folder and select `manifest.json`.
4. Click the **DLV** icon in the Firefox toolbar (or open View → Sidebar → **DLV Media Downloader**) to open the sidebar.
5. Check the status pill in the top-right of the sidebar: it should show **`yt-dlp <version>`** with a green dot.

> **Note on Temporary Add-ons:** Standard release Firefox unloads temporary add-ons when Firefox closes (your download queue in `browser.storage.local` is preserved for the extension ID, though). To install permanently without keeping it temporary:
> - **Option A (Recommended for personal use):** Zip the contents of `extension/` (`manifest.json` at the zip root) and upload it to [addons.mozilla.org](https://addons.mozilla.org/) as **Unlisted (Self-Distributed)** to get a Mozilla-signed `.xpi` file you can install permanently.
> - **Option B:** Use Firefox Developer Edition or Firefox Nightly with `xpinstall.signatures.required` set to `false` in `about:config`.

---

## Linux Installation

### 1. Install Prerequisites (for `yt-dlp` support)

Ensure `python3`, `yt-dlp`, and `ffmpeg` are installed and in `PATH`.

### 2. (Optional) Build Standalone Native Host with PyInstaller

To distribute or run `dlv_host` without requiring Python on the target machine:

- **Windows:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\native-host\build_exe.ps1
  ```
  Produces `native-host\dist\dlv_host.exe`. Re-run `.\native-host\install.ps1` and it will automatically register `dlv_host.exe` instead of `dlv_host.bat`.
- **Linux:**
  ```bash
  ./native-host/build.sh
  ```
  Produces `native-host/dist/dlv_host`. Re-run `./native-host/install.sh` to register it.

### 3. Register the Native Messaging Host

```bash
./native-host/install.sh
```

This makes `native-host/dlv_host.py` executable and writes `~/.mozilla/native-messaging-hosts/dlv_host.json`.

### 4. Load the Extension in Firefox

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...** and select `extension/manifest.json`.
3. Click the **DLV** toolbar icon to open the sidebar.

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
  - Click any failed card to view the exact `yt-dlp` command and full output log.
  - Automatically pauses if 3 consecutive downloads from the same source website fail.
- **Settings Tab**:
  - Configure the `yt-dlp` output directory (default `~/Downloads/dlv`), quality preset (`best`, `1080p`, `720p`, `480p`, `audio`), speed limit, delay between downloads (`5s` default), optional **Deno Path** (`--js-runtimes deno:<path>`), direct download subfolder (`dlv`), Firefox cookies (`--cookies-from-browser firefox`), and startup auto-resume.
  - Download standalone `yt-dlp` and `deno` binaries directly into DLV's local bin folder (`%LOCALAPPDATA%\dlv_host\bin` on Windows, `~/.local/share/dlv/bin` on Linux), or update them (`yt-dlp -U` / `yt-dlp --update-to nightly` / `deno upgrade`) from **Settings → Tools & Updates** (or from the prompt banner in the Queue tab when `yt-dlp` reports a solver/version issue).

---

## Troubleshooting

- **Sidebar shows `yt-dlp offline`:**
  - Make sure you ran `install.ps1` (Windows) or `install.sh` (Linux).
  - Verify `python` (or `py`) and `yt-dlp` are in your system `PATH`, then restart Firefox and click the status pill in the sidebar to re-check.
- **`yt-dlp` fails to merge video and audio:**
  - Install `ffmpeg` and ensure it is in `PATH`.

---

## Running Tests

```bash
node --test tests/test_queue.mjs
python3 -m unittest discover -s tests -p "test_*.py" -v
```
