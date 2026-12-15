/* Publish Boulton's Drive version to a test address.

     node deploy/publish-drive.mjs alpha   build what is in the folder now and put it on
                                           https://boulton-alpha.toolsmithy.app
     node deploy/publish-drive.mjs beta    put the build that is on alpha RIGHT NOW on
                                           https://boulton-beta.toolsmithy.app (no rebuild:
                                           beta gets exactly the files that were tested)
     node deploy/publish-drive.mjs public  the same, onto https://boulton.toolsmithy.app:
                                           the released Boulton everyone uses

   Run from the "Boulton WIP" folder. Which version a copy is comes from its
   address (app/src/local/branch.ts), so the same files serve both.
   (Node, not Python: this PC's Python cannot see the Cloudflare sign-in.) */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(ROOT, "app"), OUT = path.join(ROOT, "release-drive");
const SITE = path.join(ROOT, "..", "ToolSmithy Site WIP", "app"); // any folder works; wrangler comes through npx
// Words that must never appear in a published build (names, private paths): one
// regular expression in the untracked file deploy/private-words.local. No file = no scan.
const WORDS = path.join(ROOT, "deploy", "private-words.local");
const PRIVATE = fs.existsSync(WORDS) ? new RegExp(fs.readFileSync(WORDS, "utf8").trim(), "i") : null;
// the database engine's own files (third party; its function names trip the scan)
const ENGINE = /^(pglite|initdb)-.*\.(data|wasm)$/;

const stop = (why) => { console.error(`STOPPED: ${why} Nothing was published.`); process.exit(1); };
const run = (cmd, cwd) => { try { execSync(cmd, { cwd, stdio: "inherit" }); } catch { stop(`${cmd} failed.`); } };
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
/** dest becomes a copy of src (a few tries: a file-sync tool may hold files for a moment). */
function fresh(src, dest) {
  for (let go = 0; ; go++) {
    try { fs.rmSync(dest, { recursive: true, force: true }); fs.cpSync(src, dest, { recursive: true }); return; }
    catch (e) { if (go === 5) throw e; execSync("node -e \"setTimeout(()=>{},3000)\""); }
  }
}

const branch = process.argv[2];
if (!["alpha", "beta", "public"].includes(branch)) stop("say alpha, beta or public.");
const address = branch === "public" ? "https://boulton.toolsmithy.app" : `https://boulton-${branch}.toolsmithy.app`;
const dest = path.join(OUT, branch);
if (branch === "alpha") {
  // built outside the project folder: file syncing can lock it mid-build
  const built = path.join(process.env.LOCALAPPDATA, "boulton-dev", "drive-build");
  run("npx tsc --noEmit", APP);
  run(`npx vite build --mode drive --outDir "${built}" --emptyOutDir`, APP);
  const index = fs.readFileSync(path.join(built, "index.html"), "utf8");
  for (const m of index.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g))
    if (!fs.existsSync(path.join(built, m[1]))) stop(`the build is missing ${m[1]}.`);
  if (!PRIVATE) console.warn("No deploy/private-words.local: the build is not scanned for private words.");
  const hits = !PRIVATE ? [] : walk(built).filter((f) => !ENGINE.test(path.basename(f)) && PRIVATE.test(fs.readFileSync(f, "latin1")));
  if (hits.length) stop(`private words in ${hits.map((f) => path.relative(built, f)).join(", ")}.`);
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  fs.writeFileSync(path.join(built, "version.txt"),
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`);
  fresh(built, dest);
} else {
  const src = path.join(OUT, "alpha");
  if (!fs.existsSync(path.join(src, "version.txt"))) stop("nothing has been published to alpha yet.");
  fresh(src, dest);
}
run(`npx wrangler deploy --config "${path.join(ROOT, "deploy", `drive-${branch}.toml`)}"`, SITE);
console.log(`\n${branch}: build ${fs.readFileSync(path.join(dest, "version.txt"), "utf8")} is live at ${address} (check /version.txt)`);
