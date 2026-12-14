#!/usr/bin/env python3
"""Publish the verified tag bundle without replacing a release's custom metadata."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


def publish(repo, tag, sha, archive, notes):
    # Resolve annotated and lightweight tags again after the two build jobs.
    base = f"repos/{repo}"
    current = subprocess.check_output(
        ["gh", "api", f"{base}/commits/refs/tags/{tag}", "--jq", ".sha"], text=True
    ).strip()
    if current != sha:
        print(f"Skipping superseded build for {tag}: now at {current}")
        return

    files = [archive, archive.with_suffix(archive.suffix + ".sha256")]
    result = subprocess.run(
        ["gh", "api", f"{base}/releases/tags/{tag}"], capture_output=True, text=True
    )
    if result.returncode:
        if "(HTTP 404)" not in result.stderr:
            raise SystemExit(result.stderr or "Release lookup failed")
        flags = ["--prerelease", "--latest=false"] if "-" in tag else ["--latest"]
        subprocess.run(
            [
                "gh",
                "release",
                "create",
                tag,
                *files,
                "--verify-tag",
                "--title",
                f"ESP Serial2WiFi {tag}",
                "--notes-file",
                notes,
                *flags,
            ],
            check=True,
        )
        return

    release = json.loads(result.stdout)
    # --clobber deletes the old asset before uploading. Leave matching downloads alone.
    digests = {item["name"]: item.get("digest") for item in release["assets"]}
    changed = [
        f
        for f in files
        if digests.get(f.name) != "sha256:" + hashlib.sha256(f.read_bytes()).hexdigest()
    ]
    if changed:
        subprocess.run(["gh", "release", "upload", tag, *changed, "--clobber"], check=True)

    # Only rewrite the generated footer, including the alternate v0.2.0 wording.
    body = release.get("body") or ""
    url = re.escape(f"https://github.com/{repo}")
    footer = re.compile(
        rf"^Source: \[([0-9a-f]{{40}})\]\({url}/commit/\1\)\.\r?\n"
        rf"(?:Built and tested in \[GitHub Actions\]|\[Firmware builds and tests\])"
        rf"\({url}/actions/runs/\d+\)\.\s*\Z",
        re.MULTILINE,
    )
    match = footer.search(body)
    if match and match[1] != sha:
        updated = body[: match.start()] + notes.read_text().rstrip().rsplit("\n\n", 1)[-1]
        subprocess.run(
            ["gh", "release", "edit", tag, "--notes-file", "-"],
            input=updated,
            text=True,
            check=True,
        )


if __name__ == "__main__":
    publish(
        os.environ["GH_REPO"],
        os.environ["GITHUB_REF_NAME"],
        os.environ["GITHUB_SHA"],
        Path("dist") / os.environ["ARCHIVE"],
        Path("release-notes.md"),
    )
