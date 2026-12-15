/* The two-person Drive test (drive-test.html). Dev only. */
import { Drive, DriveError } from "./drive";

const env = import.meta.env as Record<string, string>;
const drive = new Drive({
  clientId: env.VITE_TS_GOOGLE_CLIENT_ID, apiKey: env.VITE_TS_GOOGLE_API_KEY, appId: env.VITE_TS_GOOGLE_APP_ID,
});
const $ = (id: string) => document.getElementById(id)!;
const logEl = $("log");
const say = (text: string, cls = "") => {
  const s = document.createElement("div"); s.className = cls; s.textContent = text; logEl.appendChild(s);
};
const why = (e: unknown) => e instanceof DriveError ? `${e.status} ${e.message}` : String((e as Error).message ?? e);

// Sign-in that stays in this tab (Google sends the person back here with
// the answer after the #). The page's own ?query rides along as "state".
const back = new URLSearchParams(location.hash.slice(1));
const q = new URLSearchParams(back.get("state") ?? location.search);
if (back.get("access_token")) {
  drive.token = back.get("access_token")!;
  history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q : ""));
  void drive.me().then((me) => { $("who").textContent = "connected as " + me.user.emailAddress; say("Connected as " + me.user.emailAddress + ".", "ok"); });
}
(window as unknown as { connectInTab: () => void }).connectInTab = () => {
  location.href = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: env.VITE_TS_GOOGLE_CLIENT_ID, response_type: "token", prompt: "select_account",
    redirect_uri: location.origin + location.pathname,
    scope: "https://www.googleapis.com/auth/drive.file", state: location.search.slice(1),
  });
};
let team = { folder: q.get("folder") ?? "", data: q.get("data") ?? "", changes: q.get("changes") ?? "" };
let added = q.get("added") ?? "";
const late = q.get("late") ?? "";
const joining = !!team.folder || !!late;
$(joining ? "owner" : "joiner").style.opacity = "0.45";
if (!joining) { try { team = JSON.parse(localStorage.getItem("ts:driveTest") ?? "") || team; } catch { /* */ } }

const on = (id: string, fn: () => Promise<void>) => $(id).addEventListener("click", () => {
  if (!drive.token && id !== "signin") return say("Connect Google Drive first.", "bad");
  fn().catch((e) => say("  FAILED: " + why(e), "bad"));
});

on("signin", async () => {
  await drive.connect();
  const me = await drive.me();
  $("who").textContent = "connected as " + me.user.emailAddress;
  say(`Connected (${joining ? "teammate" : "owner"}).`, "ok");
});

on("make", async () => {
  const root = await drive.folder("Tool Smithy");
  await drive.folder("Boulton", root);
  const teams = await drive.folder("Teams", root);
  const folder = await drive.folder("Test team " + new Date().toISOString().slice(11, 19), teams);
  const data = await drive.create("team.json", folder, { name: "Test team", made: new Date().toISOString() });
  const changes = await drive.create("changes.json", folder, { changes: [] });
  team = { folder, data, changes };
  localStorage.setItem("ts:driveTest", JSON.stringify(team));
  say("1. Made Tool Smithy / Teams / Test team with team.json and changes.json.", "ok");
});

on("share", async () => {
  const email = ($("mate") as HTMLInputElement).value.trim();
  if (!email || !team.folder) return say("Make the team and type an address first.", "bad");
  await drive.share(team.folder, email);
  say(`2. Shared the team folder with ${email}. Send them this link:`, "ok");
  say(`${location.origin}${location.pathname}?folder=${team.folder}&data=${team.data}&changes=${team.changes}`);
});

const open = async (step: string) => {
  const d = await drive.read<{ name: string }>(team.data);
  const c = await drive.read<{ changes: unknown[] }>(team.changes);
  say(`${step} Opened team.json ("${d.name}") and changes.json (${c.changes.length} changes).`, "ok");
  return c;
};
on("try1", async () => {
  try { await open("3."); say("3. RESULT: readable WITHOUT picking (better than expected)."); }
  catch (e) { say("3. RESULT: not readable before picking, as expected: " + why(e)); }
});
on("pick", async () => {
  const got = await drive.pick([team.data, team.changes]);
  say(`4. Picked ${got.length} file(s).`, got.length ? "ok" : "bad");
});
on("pickFolder", async () => {
  const got = await drive.pick([team.folder], true);
  say(`4b. Picked ${got.length} folder(s).`, got.length ? "ok" : "bad");
});
on("try2", async () => {
  const c = await open("5.");
  c.changes.push({ by: "teammate", at: new Date().toISOString() });
  await drive.write(team.changes, c);
  say("5. RESULT: teammate can read AND write the team files.", "ok");
  try { const l = await drive.list(team.folder); say(`   Folder listing shows ${l.files.length} file(s): ${l.files.map((f) => f.name).join(", ")}`); }
  catch (e) { say("   Folder listing failed: " + why(e)); }
});
on("add", async () => {
  added = await drive.create("attachment-from-teammate.json", team.folder, { hello: "from the teammate" });
  say("6. RESULT: teammate could add a file to the team folder. Owner: open this link for step 7:", "ok");
  say(`${location.origin}${location.pathname}?added=${added}`);
});
on("readB", async () => {
  if (!added) return say("Open the step-7 link from the teammate first.", "bad");
  try { await drive.read(added); say("7. RESULT: owner CAN read the teammate's new file.", "ok"); }
  catch (e) {
    say("7. RESULT: owner can NOT read the teammate's new file without picking: " + why(e));
    const got = await drive.pick([added]);
    if (got.length) { await drive.read(added); say("   ...but can after picking it.", "ok"); }
  }
});
on("late", async () => {
  if (!team.folder) return say("No test team remembered in this browser.", "bad");
  const id = await drive.create("added-later-by-owner.json", team.folder, { hello: "added after the teammate joined" });
  say("8. Owner added a new file. Teammate: open this link for step 9:", "ok");
  say(`${location.origin}${location.pathname}?late=${id}`);
});
on("readLate", async () => {
  if (!late) return say("Open the step-9 link from the owner first.", "bad");
  try { await drive.read(late); say("9. RESULT: teammate CAN read a file added after they joined, with no extra picking.", "ok"); }
  catch (e) { say("9. RESULT: teammate can NOT read a file added later without picking it: " + why(e)); }
});
const img = q.get("img") ?? "";
const show = (label: string, src: string) => new Promise<boolean>((done) => {
  const f = document.createElement("figure"), i = document.createElement("img");
  i.onload = () => { f.append(i, label); $("pics").appendChild(f); done(true); };
  i.onerror = () => done(false);
  i.referrerPolicy = "no-referrer";
  i.src = src;
});
on("img", async () => {
  const file = ($("file") as HTMLInputElement).files?.[0];
  if (!file || !team.folder) return say("Choose a picture first (and make a test team in this browser).", "bad");
  const id = await drive.upload(file, team.folder);
  await drive.shareByLink(id);
  say(`10. Uploaded ${file.name} and set it to "anyone with the link". Teammate: open this link for step 11:`, "ok");
  say(`${location.origin}${location.pathname}?img=${id}`);
});
$("seeImg").addEventListener("click", () => void (async () => {
  if (!img) return say("Open the step-11 link from the owner first.", "bad");
  if (drive.token) {
    try { await show("a: with my sign-in", URL.createObjectURL(await drive.bytes(img, "token"))); say("11a. With the teammate's own sign-in: VISIBLE.", "ok"); }
    catch (e) { say("11a. With the teammate's own sign-in: no (" + why(e) + ")"); }
  } else say("11a. skipped (not connected).");
  try { await show("b: with the app's key", URL.createObjectURL(await drive.bytes(img, "key"))); say("11b. With the app's key, no sign-in: VISIBLE.", "ok"); }
  catch (e) { say("11b. With the app's key: no (" + why(e) + ")"); }
  say((await show("c: Drive thumbnail", `https://drive.google.com/thumbnail?id=${img}&sz=w1000`))
    ? "11c. Plain Drive picture link: VISIBLE." : "11c. Plain Drive picture link: no.", "ok");
  say((await show("d: Google image host", `https://lh3.googleusercontent.com/d/${img}=w1000`))
    ? "11d. Google image host link: VISIBLE." : "11d. Google image host link: no.", "ok");
})());
$("copy").addEventListener("click", () => void navigator.clipboard.writeText(logEl.innerText));
