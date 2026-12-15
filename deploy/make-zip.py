"""Bundles what the NAS needs into deploy/boulton-deploy.zip.

Run from the "Boulton WIP" folder after `npm run build` in app/:
    python deploy/make-zip.py
"""
import os
import zipfile

OUT = "deploy/boulton-deploy.zip"
z = zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED)
z.write("deploy/docker-compose.yml", "docker-compose.yml")
for f in ["package.json", "package-lock.json", "tsconfig.json"]:
    z.write("server/" + f, "server/" + f)
for root, _, files in os.walk("server/src"):
    for f in files:
        p = os.path.join(root, f).replace("\\", "/")
        z.write(p, p)
for root, _, files in os.walk("app/dist"):
    for f in files:
        p = os.path.join(root, f).replace("\\", "/")
        z.write(p, "web/" + p[len("app/dist/"):])
z.close()
print(os.path.getsize(OUT), [i.filename for i in zipfile.ZipFile(OUT).infolist()])
