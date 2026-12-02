# Media Archiver

A simple Firefox sidebar extension for saving videos, playlists, audio, and images from web pages—built for personal archiving without hammering websites.

---

## Quick Start (Windows)

Direct image and plain video downloads work right after Step 1. Steps 2 and 3 add support for streaming sites, playlists, and MP3 extraction.

### Step 1: Install the Extension
1. Download the signed **`.xpi`** file from the [Latest GitHub Release](https://github.com/vrum/firefox-media-archiver/releases/latest).
2. Drag and drop the `.xpi` file onto an open Firefox window (or open it with `Ctrl+O` in Firefox) and click **Add**.

### Step 2: Install the Helper App (`marf_host`)
Firefox add-ons aren't allowed to run local programs on their own, so a small helper app bridges Firefox to your downloader tools:
1. Download **`MediaArchiver-Host-Setup.exe`** from the [Latest GitHub Release](https://github.com/vrum/firefox-media-archiver/releases/latest).
2. Run it (no Python or admin rights needed).

### Step 3: Download the Tools in Settings
1. Click the **Media Archiver** icon in your Firefox toolbar to open the sidebar.
2. Open the **Settings** tab and scroll to **Tools & Updates**.
3. Click each download button once:
   - **Download yt-dlp** — Downloads videos, audio, and playlists from 1000+ supported sites.
   - **Download Deno** — JavaScript runtime used by `yt-dlp` for sites that require JS challenge solving.
   - **Download FFmpeg** — Merges separate HD video/audio streams and extracts MP3 audio.

That's it—you're ready to archive.

---

## Linux & macOS Quick Start

Linux and macOS already include Python 3 on most systems, so you don't need an `.exe` installer:

1. Install the extension (same as Step 1 above).
2. Clone or download this repository and run the setup script:
   ```bash
   ./native-host/install.sh
   ```
3. Open the **Media Archiver** sidebar → **Settings → Tools & Updates** and click **Download yt-dlp**, **Download Deno**, and **Download FFmpeg**.

---

## Using Media Archiver

- **Media Tab** — Lists videos, audio, and images found on the current page. Filter by type, hide tiny icons, download individual files, click **`+ MP3`** to save both the video and an MP3 copy, or click **Download All**. You can also right-click on any page/image/link to open the sidebar or archive a single item.
- **Download Page / Queue Playlist** — Downloads the current page's video, or expands an entire playlist into a folder named after the playlist.
- **Queue Tab** — Downloads one item at a time with a configurable pause between items (`5s` default) and remembers your queue if you close Firefox. Automatically pauses if 3 downloads in a row fail from the same site. Click any failed item to view or copy the command and log, or click **Open Folder** to open your download directory.
- **Settings Tab** — Change your download folder, quality preset, speed limit, delay between downloads, toggle `metadata.jsonl` index logging, skip already-archived videos (`--download-archive`), check tool status badges, or enable **Use Firefox logged-in session** for sites that require sign-in.

---

## Manual Setup & Building from Source

*(You only need this section if you want to run from source, modify the code, or build the installers yourself.)*

### Running from Source (Temporary Add-on)
1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...** and select `extension/manifest.json`.
3. Register the native host from the repo root:
   - **Windows (PowerShell):** `powershell -ExecutionPolicy Bypass -File .\native-host\install.ps1`
   - **Linux / macOS:** `./native-host/install.sh`

### Packaging the Extension
Zip the **contents** of `extension/` so `manifest.json` is at the root of the archive:
- **Linux / macOS:** `cd extension && zip -r ../media-archiver.zip .`
- **Windows (PowerShell):** `Compress-Archive -Path .\extension\* -DestinationPath .\media-archiver.zip -Force`

To distribute a signed `.xpi` outside Mozilla's public store, submit `media-archiver.zip` on [addons.mozilla.org](https://addons.mozilla.org/) as **Unlisted (Self-Distributed)**.

### Building the Windows Executable & Installer
From `native-host/`:
```powershell
.\build_exe.ps1
```
Or manually with PyInstaller (keep `--console` so Firefox can talk to it over stdin/stdout):
```bash
cd native-host
pip install pyinstaller
pyinstaller --onefile --console --clean --name marf_host marf_host.py
```
To build `MediaArchiver-Host-Setup.exe`, compile `native-host/installer.iss` with [Inno Setup 6](https://jrsoftware.org/isinfo.php).

### Automated GitHub Releases
Pushing a version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) runs [.github/workflows/release.yml](.github/workflows/release.yml) to test, package the extension (and sign via `web-ext sign` if `AMO_JWT_ISSUER` and `AMO_JWT_SECRET` repo secrets are set), build `marf_host.exe` + `MediaArchiver-Host-Setup.exe`, and publish a GitHub Release.

### Running Tests
```bash
node --test tests/test_queue.mjs
python3 -m unittest discover -s tests -p "test_*.py" -v
```

---

## Disclaimers

- **Intended Use & Copyright:** Media Archiver is a personal archiving tool. You are responsible for how you use it and for complying with copyright laws and the terms of service of any websites you visit. Do not use it to bypass DRM or access controls.
- **No Affiliation:** Not affiliated with or endorsed by Mozilla, Firefox, `yt-dlp`, `Deno`, `FFmpeg`, or any supported website.
- **No Warranty:** Provided "AS IS" without warranty of any kind.

## License

[MIT License](LICENSE)
