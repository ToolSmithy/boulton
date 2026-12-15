"""Publishes the current build into the "release" folder.

    cd "Boulton WIP"
    (cd app && npm run build)
    python deploy/release.py

"release" sits in a synced folder; the NAS's cloud-sync task copies it down
(/volume1/ToolSmithy/boulton/release) and the server container picks the new
version up by itself within a few seconds of the last file arriving — see
deploy/run.sh. Nothing secret ever goes in here: no .env, no database.

MANIFEST lists every file with its checksum and is written last; the NAS only
switches to a release once everything in it has arrived intact.
"""
import hashlib
import os
import shutil
import sys
import time

OUT = "release"
if not os.path.isfile("app/dist/index.html"):
    sys.exit("Build the app first: cd app && npm run build")
# a build that failed half-way leaves index.html pointing at files that are not
# there; publishing that would take the live site down
import re
_page = open("app/dist/index.html", encoding="utf-8").read()
_missing = [a for a in re.findall(r'(?:src|href)="/(assets/[^"]+)"', _page) if not os.path.isfile("app/dist/" + a)]
if _missing or not re.search(r'src="/assets/[^"]+\.js"', _page):
    sys.exit("The built app is incomplete (missing: %s). Run the build again and check it finished." % (", ".join(_missing) or "its script"))

wanted = {}  # path inside release -> bytes


def take(src, dest, text=False):
    data = open(src, "rb").read()
    if text:
        data = data.replace(b"\r\n", b"\n")
    wanted[dest] = data


take("deploy/run.sh", "run.sh", text=True)
for f in ["package.json", "package-lock.json", "tsconfig.json"]:
    take("server/" + f, "server/" + f)
for root, _, files in os.walk("server/src"):
    for f in files:
        p = os.path.join(root, f).replace("\\", "/")
        take(p, p)
for root, _, files in os.walk("app/dist"):
    for f in files:
        p = os.path.join(root, f).replace("\\", "/")
        take(p, "web/" + p[len("app/dist/"):])
wanted["VERSION"] = (time.strftime("%Y-%m-%d %H:%M:%S") + "\n").encode()

# the manifest goes first out and last in, so the NAS never trusts a mix of two releases
manifest = os.path.join(OUT, "MANIFEST")
if os.path.exists(manifest):
    os.remove(manifest)

for dest, data in wanted.items():
    full = os.path.join(OUT, dest)
    os.makedirs(os.path.dirname(full) or OUT, exist_ok=True)
    if not (os.path.isfile(full) and open(full, "rb").read() == data):
        open(full, "wb").write(data)

# clear out anything left from an older release
for root, dirs, files in os.walk(OUT, topdown=False):
    for f in files:
        rel = os.path.relpath(os.path.join(root, f), OUT).replace("\\", "/")
        if rel not in wanted:
            os.remove(os.path.join(root, f))
    for d in dirs:
        full = os.path.join(root, d)
        if not os.listdir(full):
            shutil.rmtree(full)

lines = [f"{hashlib.sha256(data).hexdigest()}  {dest}\n" for dest, data in sorted(wanted.items())]
open(manifest, "w", encoding="utf-8", newline="\n").write("".join(lines))
print(f"release ready: {len(wanted)} files, {wanted['VERSION'].decode().strip()}")
