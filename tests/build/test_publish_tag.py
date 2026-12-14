#!/usr/bin/env python3
"""Test the release CLI calls without credentials or GitHub writes."""

import _paths
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from publish_tag import publish


class PublishTag(unittest.TestCase):
    def setUp(self):
        self.repo = "owner/repo"
        self.sha = "a" * 40
        self.tag = "v1.2.3"
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.archive = root / "firmware.tar.gz"
        self.checksum = root / "firmware.tar.gz.sha256"
        self.archive.write_bytes(b"archive")
        self.checksum.write_text("checksum")
        self.notes = root / "notes.md"
        self.footer = (
            f"Source: [{self.sha}](https://github.com/{self.repo}/commit/{self.sha}).\n"
            f"Built and tested in [GitHub Actions](https://github.com/{self.repo}/actions/runs/2)."
        )
        self.notes.write_text("Default instructions\n\n" + self.footer + "\n")
        self.current = self.enterContext(
            patch("publish_tag.subprocess.check_output", return_value=self.sha)
        )
        self.run = self.enterContext(patch("publish_tag.subprocess.run"))

    def publish(self, *responses):
        self.run.reset_mock()
        self.run.side_effect = responses
        publish(self.repo, self.tag, self.sha, self.archive, self.notes)
        return [c.args[0] for c in self.run.call_args_list]

    def existing(self, body, *files):
        assets = [
            {"name": f.name, "digest": "sha256:" + hashlib.sha256(f.read_bytes()).hexdigest()}
            for f in files
        ]
        return subprocess.CompletedProcess([], 0, json.dumps({"body": body, "assets": assets}))

    def test_new_release(self):
        for suffix in ("", "-rc1"):
            self.tag = "v1.2.3" + suffix
            _, create = self.publish(
                subprocess.CompletedProcess([], 1, "", "gh: Not Found (HTTP 404)"), None
            )
            self.assertEqual(create[:4], ["gh", "release", "create", self.tag])
            self.assertIn("--verify-tag", create)
            self.assertIn("--latest=false" if suffix else "--latest", create)
            self.assertEqual("--prerelease" in create, bool(suffix))

    def test_replacement(self):
        old = self.footer.replace(self.sha, "b" * 40).replace("runs/2", "runs/1")
        body = "Custom notes\n\n"
        for footer in (
            old,
            old.replace("Built and tested in [GitHub Actions]", "[Firmware builds and tests]"),
        ):
            self.archive.write_bytes(b"old firmware")
            self.checksum.write_text("old checksum")
            existing = self.existing(body + footer, self.archive, self.checksum, self.notes)
            self.archive.write_bytes(b"new firmware")
            self.checksum.write_text("new checksum")
            _, upload, edit = self.publish(existing, None, None)
            self.assertEqual(
                upload,
                ["gh", "release", "upload", self.tag, self.archive, self.checksum, "--clobber"],
            )
            self.assertEqual(edit, ["gh", "release", "edit", self.tag, "--notes-file", "-"])
            self.assertEqual(self.run.call_args.kwargs["input"], body + self.footer)

    def test_retry(self):
        _, upload = self.publish(self.existing("Custom only", self.archive), None)
        self.assertEqual(upload[4:], [self.checksum, "--clobber"])
        self.assertEqual(
            len(self.publish(self.existing(self.footer, self.archive, self.checksum))), 1
        )

    def test_stale(self):
        self.current.return_value = "b" * 40
        self.assertEqual(self.publish(), [])

    def test_failures(self):
        with self.assertRaises(SystemExit):
            self.publish(subprocess.CompletedProcess([], 1, "", "HTTP 403"))
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(self.existing("Notes"), subprocess.CalledProcessError(1, "upload"))


if __name__ == "__main__":
    unittest.main()
