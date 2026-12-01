# Media Archiver

A simple, respectful Firefox sidebar extension for archiving videos, playlists, audio, and images from web pages—powered by browser downloads and `yt-dlp`.

---

## Quick Start (For Users)

> **Note:** Direct image and plain video file downloads work immediately after Step 1. Steps 2 and 3 enable `yt-dlp` support (YouTube, playlists, Facebook, Reddit, `+ MP3` audio extraction, etc.).

### Step 1: Install the Firefox Extension
- **From Firefox Add-ons (AMO):** Install **Media Archiver** directly from Mozilla's add-on store *(if published)*.
- **From GitHub Releases (Signed `.xpi`):** Download the Mozilla-signed `.xpi` file from Releases and drag-and-drop it into Firefox. *(Release Firefox requires extensions to be signed by Mozilla; unsigned `.zip`/`.xpi` files can only be loaded temporarily via `about:debugging`.)*
- **From Source (Temporary Add-on):** Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on...** → select `extension/manifest.json`.

### Step 2: Install the Companion Host (`dlv_host`)

Firefox extensions run in a sandbox and cannot launch external programs directly, so a small local helper (`dlv_host`) bridges the extension to `yt-dlp`, `deno`, and `ffmpeg`.

- **Windows:**
  - If using a prebuilt release (`dlv_host.exe`), download it from Releases and run `.\native-host\install.ps1` (or run the Windows installer if provided)—**no Python required**.
  - If running from source with Python 3 installed:
    ```powershell
    powershell -ExecutionPolicy Bypass -File .\native-host\install.ps1
    ```
    *(Keep the repo folder in place after running `install.ps1`, or re-run it if you move the folder.)*
- **Linux & macOS:**
  - Python 3 is normally already installed. Run:
    ```bash
    ./native-host/install.sh
    ```
    This auto-detects `~/.mozilla/native-messaging-hosts/` (Linux) or `~/Library/Application Support/Mozilla/NativeMessagingHosts/` (macOS).

### Step 3: Download `yt-dlp`, `Deno`, and `FFmpeg`
1. Click the **Media Archiver** icon in the Firefox toolbar to open the sidebar.
2. Check the top-right status pill—it should turn green once connected to `dlv_host`.
3. Open the **Settings** tab → **Tools & Updates** and click:
   - **Download yt-dlp** (required for sites/playlists)
   - **Download Deno** (required for YouTube JS challenges)
   - **Download FFmpeg** (required for merging HD streams and `+ MP3` extraction)

*(If you already have `yt-dlp`, `deno`, and `ffmpeg` installed on your system `PATH`, Media Archiver will detect and use them automatically.)*

---

## Features & Usage

- **Media Tab**:
  - Scans the active tab (DOM + network requests) for videos, audio, HLS/DASH streams, and images, including MSE players, Facebook feed videos, and `old.reddit.com` `v.redd.it` posts.
  - Filter by **All**, **Video**, **Audio**, or **Image**, search by name/URL, set minimum video/audio size (`> 250 KB` default), or toggle **Hide tiny** to hide small icons and reaction clips.
  - Click **Download** on any item, **`+ MP3`** on a video to also extract an MP3 while keeping the video, or **Download All (N)** to enqueue everything shown.
- **Download Page / Queue Playlist (`yt-dlp`)**:
  - **Download Page (yt-dlp)** (and **`+ MP3`**) downloads the current tab's video.
  - When a YouTube `list=` parameter is detected, **Queue Playlist (yt-dlp)** (and **`+ MP3`**) appears to expand and queue each video into a subfolder named after the playlist.
- **Queue Tab**:
  - Downloads run **1 at a time** with a configurable respectful delay (`5s` default) and persist across Firefox restarts.
  - Automatically pauses if 3 consecutive downloads from the same site fail.
  - Click any failed card to inspect and copy the exact command and full output log.
  - Use **Pause/Resume**, **Retry Failed**, **Clear Done**, **Clear All**, **Cancel**, **Retry**, and **Remove**.
- **Settings Tab**:
  - Configure output directory (`~/Downloads/dlv`), quality preset (`best`, `1080p`, `720p`, `480p`, `audio`), speed limit, delay between downloads, optional Deno path, direct download subfolder (`dlv`), Firefox logged-in session cookies (`--cookies-from-browser firefox`), and startup auto-resume.
  - Update `yt-dlp` (stable/nightly) or `deno` anytime from **Tools & Updates**.

---

## Developer Guide

### Architecture
- `extension/` — Firefox WebExtension (Manifest V2, zero build step, ES modules).
- `native-host/` — Python 3 native messaging bridge (`dlv_host.py`), installers, and PyInstaller build scripts.
- `tests/` — Node and Python unit tests.

### Running Tests
```bash
node --test tests/test_queue.mjs
python3 -m unittest discover -s tests -p "test_*.py" -v
```

### Manual Build Instructions

#### 1. Package the Firefox Extension (`.zip` / `.xpi`)
Zip the **contents** of `extension/` so `manifest.json` is at the archive root:

- **Linux / macOS:** `cd extension && zip -r ../media-archiver.zip .`
- **Windows (PowerShell):** `Compress-Archive -Path .\extension\* -DestinationPath .\media-archiver.zip -Force`

To distribute an `.xpi` on GitHub Releases for standard release Firefox, submit `media-archiver.zip` on [addons.mozilla.org](https://addons.mozilla.org/) as **Unlisted (Self-Distributed)** to get a Mozilla-signed `.xpi`.

#### 2. Build Standalone Native Host (`dlv_host`) with PyInstaller
Run `.\native-host\build_exe.ps1` (Windows) or `./native-host/build.sh` (Linux), or manually from `native-host/`:

```bash
cd native-host
pip install pyinstaller
pyinstaller --onefile --console --clean --name dlv_host dlv_host.py
```

> **Important:** Keep `--console` (do **not** use `--noconsole` / `--windowed`), because Firefox native messaging communicates with `dlv_host` over `stdin`/`stdout` pipes.

#### 3. Automated Releases via GitHub Actions
Pushing a version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) triggers [release.yml](.github/workflows/release.yml), which:
- Runs JS and Python tests.
- Packages `media-archiver-unsigned.zip` (and automatically signs an unlisted `.xpi` via `web-ext sign` if `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` repository secrets are set—note you must use a unique `gecko.id` in `extension/manifest.json` for AMO).
- Builds `dlv_host.exe` (PyInstaller) and `MediaArchiver-Host-Setup.exe` ([installer.iss](native-host/installer.iss)) on `windows-latest`.
- Publishes all artifacts to a GitHub Release.

---

## Disclaimers

- **Intended Use & Copyright:** Media Archiver is a personal archiving utility. You are solely responsible for how you use this software and for ensuring your downloads comply with applicable copyright laws, fair use rules, and the terms of service of any websites you access. Do not use this tool to infringe intellectual property rights or circumvent DRM/access controls.
- **No Affiliation:** This project is an independent open-source tool and is not affiliated with, endorsed by, or sponsored by Mozilla, Firefox, YouTube, Facebook, Reddit, `yt-dlp`, `Deno`, or `FFmpeg`.
- **No Warranty:** This software is provided "AS IS", without warranty of any kind, express or implied.

---

## License

Licensed under the [MIT License](LICENSE).
