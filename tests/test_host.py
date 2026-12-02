import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "native-host"))
import marf_host as dlv_host  # noqa: E402


class TestDlvHost(unittest.TestCase):
    def test_parse_progress_line(self):
        line = "[download]  45.2% of ~ 12.34MiB at  2.15MiB/s ETA 00:04"
        parsed = dlv_host.parse_progress_line(line)
        self.assertEqual(
            parsed,
            {
                "kind": "progress",
                "percent": 45.2,
                "speed": "2.15MiB/s",
                "eta": "00:04",
            },
        )

    def test_parse_destination_and_merger(self):
        dest = dlv_host.parse_progress_line("[download] Destination: /tmp/My Video [abc].mp4")
        self.assertEqual(dest, {"kind": "filename", "filename": "My Video [abc].mp4"})

        merger = dlv_host.parse_progress_line('[Merger] Merging formats into "/tmp/Final [abc].mkv"')
        self.assertEqual(merger, {"kind": "filename", "filename": "Final [abc].mkv"})

    def test_build_ytdlp_cmd_presets(self):
        cmd, out_dir = dlv_host.build_ytdlp_cmd("https://example.com/v", "~/Downloads/media-archive", "720p")
        self.assertTrue(out_dir.endswith("/Downloads/media-archive"))
        self.assertIn("-f", cmd)
        self.assertIn("bv*[height<=720]+(ba[format_note*=original]/ba[language^=en]/ba)/bv*[height<=720]+ba/b[height<=720]/b", cmd)

        audio_cmd, _ = dlv_host.build_ytdlp_cmd(
            "https://example.com/v", "/tmp/out", "audio", use_browser_cookies=True, rate_limit="2M"
        )
        self.assertIn("-x", audio_cmd)
        self.assertIn("mp3", audio_cmd)
        self.assertIn("--cookies-from-browser", audio_cmd)
        self.assertIn("firefox", audio_cmd)
        self.assertIn("--limit-rate", audio_cmd)
        self.assertIn("2M", audio_cmd)

        reddit_cmd, _ = dlv_host.build_ytdlp_cmd("https://old.reddit.com/r/test/comments/abc/title/", "/tmp/out")
        self.assertEqual(reddit_cmd[-1], "https://www.reddit.com/r/test/comments/abc/title/")

        mp3_cmd, _ = dlv_host.build_ytdlp_cmd("https://example.com/v", "/tmp/out", "best", extract_mp3=True)
        self.assertIn("--no-simulate", mp3_cmd)
        self.assertIn("--print", mp3_cmd)

        deno_cmd, _ = dlv_host.build_ytdlp_cmd(
            "https://example.com/v", "/tmp/out", "best", deno_path="/custom/bin/deno"
        )
        self.assertIn("--js-runtimes", deno_cmd)
        self.assertIn("deno:/custom/bin/deno", deno_cmd)

        _, pl_dir = dlv_host.build_ytdlp_cmd(
            "https://example.com/v", "/tmp/out", "best", playlist_subdir="../Cool: Playlist"
        )
        self.assertTrue(pl_dir.endswith(os.path.join("out", "Cool_ Playlist")))

        arch_cmd, _ = dlv_host.build_ytdlp_cmd(
            "https://example.com/v", "/tmp/out", "best", use_download_archive=True, referer="https://vimeo.com/page"
        )
        self.assertIn("--download-archive", arch_cmd)
        idx = arch_cmd.index("--download-archive")
        self.assertTrue(arch_cmd[idx + 1].endswith(os.path.join("out", ".ytdlp-archive.txt")))
        self.assertIn("--referer", arch_cmd)
        self.assertIn("https://vimeo.com/page", arch_cmd)

    def test_parse_playlist_json(self):
        title, entries = dlv_host.parse_playlist_json(
            {
                "title": "My Playlist",
                "entries": [
                    {"id": "vid1", "title": "First Video", "url": "vid1"},
                    {"id": "vid2", "title": "[Private video]", "url": "vid2"},
                    {"id": "vid3", "title": "Third Video", "webpage_url": "https://www.youtube.com/watch?v=vid3"},
                ],
            }
        )
        self.assertEqual(title, "My Playlist")
        self.assertEqual(
            entries,
            [
                {"url": "https://www.youtube.com/watch?v=vid1", "title": "First Video"},
                {"url": "https://www.youtube.com/watch?v=vid3", "title": "Third Video"},
            ],
        )

    def test_get_tool_download_spec(self):
        yt_win = dlv_host.get_tool_download_spec("yt-dlp", platform_name="win32", machine="AMD64")
        self.assertEqual(yt_win["binary"], "yt-dlp.exe")
        self.assertEqual(yt_win["archive"], "none")
        self.assertTrue(yt_win["url"].endswith("/yt-dlp.exe"))

        deno_win = dlv_host.get_tool_download_spec("deno", platform_name="win32", machine="AMD64")
        self.assertEqual(deno_win["binary"], "deno.exe")
        self.assertEqual(deno_win["archive"], "zip")
        self.assertIn("windows-msvc.zip", deno_win["url"])

        deno_lin = dlv_host.get_tool_download_spec("deno", platform_name="linux", machine="x86_64")
        self.assertEqual(deno_lin["binary"], "deno")
        self.assertIn("x86_64-unknown-linux-gnu.zip", deno_lin["url"])

        ff_win = dlv_host.get_tool_download_spec("ffmpeg", platform_name="win32", machine="AMD64")
        self.assertEqual(ff_win["binary"], "ffmpeg.exe")
        self.assertEqual(ff_win["archive"], "zip")
        self.assertIn("ffmpeg-master-latest-win64-gpl.zip", ff_win["url"])

        ff_lin = dlv_host.get_tool_download_spec("ffmpeg", platform_name="linux", machine="x86_64")
        self.assertEqual(ff_lin["binary"], "ffmpeg")
        self.assertEqual(ff_lin["archive"], "tar.xz")
        self.assertIn("ffmpeg-master-latest-linux64-gpl.tar.xz", ff_lin["url"])

        yt_mac = dlv_host.get_tool_download_spec("yt-dlp", platform_name="darwin", machine="arm64")
        self.assertEqual(yt_mac["binary"], "yt-dlp")
        self.assertTrue(yt_mac["url"].endswith("/yt-dlp_macos"))

        deno_mac = dlv_host.get_tool_download_spec("deno", platform_name="darwin", machine="arm64")
        self.assertIn("aarch64-apple-darwin.zip", deno_mac["url"])

        ff_mac = dlv_host.get_tool_download_spec("ffmpeg", platform_name="darwin", machine="x86_64")
        self.assertEqual(ff_mac["archive"], "zip")
        self.assertIn("ffmpeg-master-latest-macos64-gpl.zip", ff_mac["url"])

    def test_append_metadata_entry(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            dlv_host.append_metadata_entry(
                tmpdir,
                {"url": "https://example.com/v", "title": "Sample", "filename": "Sample.mp4", "format": "best"},
            )
            meta_file = os.path.join(tmpdir, "metadata.jsonl")
            self.assertTrue(os.path.exists(meta_file))
            with open(meta_file, "r", encoding="utf-8") as f:
                lines = [json.loads(line) for line in f.read().splitlines() if line.strip()]
            self.assertEqual(len(lines), 1)
            self.assertEqual(lines[0]["filename"], "Sample.mp4")
            self.assertIn("downloadedAt", lines[0])

    def test_needs_ytdlp_update(self):
        self.assertTrue(dlv_host.needs_ytdlp_update(["WARNING: [youtube] [jsc] Error solving 2 challenge requests"]))
        self.assertTrue(dlv_host.needs_ytdlp_update(["WARNING: Your yt-dlp version is older than 90 days!"]))
        self.assertFalse(dlv_host.needs_ytdlp_update(["ERROR: HTTP Error 404: Not Found"]))

    def test_native_messaging_ping_roundtrip(self):
        host_path = os.path.join(os.path.dirname(__file__), "..", "native-host", "marf_host.py")
        req = json.dumps({"type": "ping"}).encode("utf-8")
        framed_in = struct.pack("<I", len(req)) + req

        proc = subprocess.run(
            [sys.executable, host_path],
            input=framed_in,
            capture_output=True,
            timeout=10,
            check=True,
        )
        self.assertGreaterEqual(len(proc.stdout), 4)
        resp_len = struct.unpack("<I", proc.stdout[:4])[0]
        resp = json.loads(proc.stdout[4 : 4 + resp_len].decode("utf-8"))
        self.assertEqual(resp["type"], "pong")
        self.assertIn("host_version", resp)
        self.assertIn("tools_dir", resp)
        self.assertIn("deno", resp)
        self.assertIn("ffmpeg", resp)
        if shutil.which("yt-dlp"):
            self.assertIsNotNone(resp["ytdlp_version"])
        else:
            self.assertIsNotNone(resp.get("ytdlp_error"))


if __name__ == "__main__":
    unittest.main()
