#!/usr/bin/env python3
"""生成并上传 latest.json（含 macOS / Windows / Linux 分平台资产信息）到指定 Release。

环境变量：REPO=owner/repo，TAG=vX.Y.Z，GH_TOKEN 由 gh cli 自动读取。
- release-dmg.yml：REQUIRE_ASSET=1，必须已有 macOS DMG；
- release-desktop.yml：REQUIRE_PLATFORMS=1，必须已有 Windows ZIP 与 Linux AppImage；
- release-manifest.yml：无强制要求，资产尚未上传时跳过。
"""
import json
import os
import subprocess
import sys

repo = os.environ["REPO"]
tag = os.environ["TAG"]
require_asset = os.environ.get("REQUIRE_ASSET", "0") == "1"
require_platforms = os.environ.get("REQUIRE_PLATFORMS", "0") == "1"

if not tag:
    print("no release tag, skip")
    sys.exit(0)

rel = json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/releases/tags/{tag}"], text=True))
assets = rel.get("assets", [])


def digest_sha256(asset):
    d = str(asset.get("digest") or "").strip()
    if d.lower().startswith("sha256:"):
        d = d.split(":", 1)[1]
    return d.lower() if len(d) == 64 and all(c in "0123456789abcdef" for c in d.lower()) else ""


def entry(asset):
    return {
        "name": asset["name"],
        "url": asset["browser_download_url"],
        "sha256": digest_sha256(asset),
        "size": int(asset.get("size") or 0),
    }


dmgs = [a for a in assets if a.get("name", "").lower().endswith(".dmg")]
dmg = next((a for a in dmgs if "universal" in a.get("name", "").lower()), dmgs[0] if dmgs else None)

win_zips = [a for a in assets if a.get("name", "").lower().endswith(".zip") and "win" in a.get("name", "").lower()]
win_zips.sort(key=lambda a: ("x64" not in a["name"].lower(), a["name"]))
win = win_zips[0] if win_zips else None

appimages = [a for a in assets if a.get("name", "").lower().endswith(".appimage")]
appimages.sort(key=lambda a: ("x64" not in a["name"].lower() and "amd64" not in a["name"].lower(), a["name"]))
linux = appimages[0] if appimages else None

if require_asset:
    if not dmg:
        raise SystemExit(f"release {tag} has no DMG asset yet")
    if not digest_sha256(dmg):
        raise SystemExit(f"release {tag} DMG asset has no sha256 digest yet")

if require_platforms:
    missing = []
    if not win or not digest_sha256(win):
        missing.append("Windows ZIP")
    if not linux or not digest_sha256(linux):
        missing.append("Linux AppImage")
    if missing:
        raise SystemExit(f"release {tag} missing required platform assets: {', '.join(missing)}")

if not dmg and not win and not linux:
    print(f"release {tag} has no release assets yet, skip manifest (release-dmg may still be building)")
    sys.exit(0)

platforms = {}
if dmg:
    platforms["darwin"] = entry(dmg)
if win:
    platforms["win32"] = entry(win)
if linux:
    platforms["linux"] = entry(linux)

manifest = {
    "version": tag.lstrip("v"),
    "tag": tag,
    "notes": (rel.get("body") or "")[:1500],
    "publishedAt": rel.get("published_at"),
    "platforms": platforms,
}
# 保留旧版 macOS 客户端读取的顶层字段（2.0.3 及更早版本只认 dmgURL/digest）
if dmg:
    manifest.update({
        "dmgName": dmg["name"],
        "dmgURL": dmg["browser_download_url"],
        "digest": dmg.get("digest") or ("sha256:" + digest_sha256(dmg)),
        "size": int(dmg.get("size") or 0),
    })

with open("latest.json", "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(json.dumps({
    "version": manifest["version"],
    "tag": manifest["tag"],
    "platforms": {k: v["name"] for k, v in platforms.items()},
}, ensure_ascii=False))
subprocess.check_call(["gh", "release", "upload", tag, "latest.json", "--repo", repo, "--clobber"])