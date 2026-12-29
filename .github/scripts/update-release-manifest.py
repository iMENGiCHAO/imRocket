#!/usr/bin/env python3
"""生成并上传 latest.json 到指定 Release。

环境变量：REPO=owner/repo，TAG=vX.Y.Z，GH_TOKEN 由 gh cli 自动读取。
- release-dmg.yml 在 DMG 上传完成后设置 REQUIRE_ASSET=1 调用，缺 DMG 或摘要视作失败；
- release-manifest.yml 在 Release published/edited 时调用，DMG 尚未上传则跳过（不把工作流标红）。
"""
import json
import os
import subprocess
import sys

repo = os.environ["REPO"]
tag = os.environ["TAG"]
require_asset = os.environ.get("REQUIRE_ASSET", "0") == "1"

if not tag:
    print("no release tag, skip")
    sys.exit(0)

rel = json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/releases/tags/{tag}"], text=True))
assets = rel.get("assets", [])
dmgs = [a for a in assets if a.get("name", "").endswith(".dmg")]
dmg = next((a for a in dmgs if "universal" in a.get("name", "")), dmgs[0] if dmgs else None)

if not dmg:
    if require_asset:
        raise SystemExit(f"release {tag} has no DMG asset yet")
    print(f"release {tag} has no DMG asset yet, skip manifest (release-dmg may still be building)")
    sys.exit(0)

if not dmg.get("digest"):
    if require_asset:
        raise SystemExit(f"release {tag} DMG asset has no sha256 digest yet")
    print(f"release {tag} DMG asset has no digest yet, skip manifest")
    sys.exit(0)

manifest = {
    "version": tag.lstrip("v"),
    "tag": tag,
    "dmgName": dmg["name"],
    "dmgURL": dmg["browser_download_url"],
    "digest": dmg["digest"],
    "size": dmg["size"],
    "notes": (rel.get("body") or "")[:1500],
    "publishedAt": rel.get("published_at"),
}
with open("latest.json", "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
print(json.dumps({k: manifest[k] for k in ("version", "tag", "dmgName", "digest", "size")}, ensure_ascii=False))
subprocess.check_call(["gh", "release", "upload", tag, "latest.json", "--repo", repo, "--clobber"])