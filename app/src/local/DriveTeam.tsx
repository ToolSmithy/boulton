/* The Drive build's screens for sharing a team: the card on the Team page
   (save the team to Google Drive, add people, see that it is in step) and
   the page a teammate lands on from their link. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Copy } from "lucide-react";
import { navigate } from "../api.ts";
import { Button, Field, inputCls, Spinner, useAction } from "../ui.tsx";
import { addPerson, connect, connected, arrivedLink, fetchMyTeams, finding, forgetLink, invitedTeams, joinTeams, linkNames, mailOn, peopleOn, sharedTeam, shareTeam, startOver, state, syncNow, watch } from "./sync.ts";

let tick = 0;
const useSync = () => { useSyncExternalStore((fn) => watch(() => { tick++; fn(); }), () => tick); return state; };

export function DriveCard({ wsId, canAdmin }: { wsId: string; canAdmin: boolean }) {
  const s = useSync();
  const { run, busy } = useAction();
  const [email, setEmail] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [people, setPeople] = useState<{ email: string; owner: boolean }[]>([]);
  const [, redraw] = useState(0);
  const team = sharedTeam(wsId);
  const on = connected();
  useEffect(() => { if (team && on) void peopleOn(wsId).then(setPeople).catch(() => {}); }, [wsId, !!team, on, link]);

  return (
    <section className="rounded-xl border border-line bg-card p-4">
      <h2 className="text-sm font-semibold">Google Drive</h2>
      {!team ? (
        <>
          <p className="mt-1 text-sm text-ink-muted">This team is only in this browser so far. Save it to your Google Drive to keep it safe and to work on it with other people. It goes in a folder called Tool Smithy, in Teams.</p>
          {canAdmin && <Button className="mt-3" busy={busy} onClick={() => void run(async () => { await shareTeam(wsId); await syncNow(); redraw((n) => n + 1); })}>Save this team to Google Drive</Button>}
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-muted">
            {!on ? "Saved to Google Drive, but this tab is not connected to Drive right now, so changes are waiting."
              : s.error ? `Not in step: ${s.error}`
              : s.at ? "In step with Google Drive. Changes are shared within a few seconds." : "Checking with Google Drive…"}
          </p>
          {!on && <Button className="mt-3" busy={busy} onClick={() => void run(async () => { await connect(); await syncNow(); redraw((n) => n + 1); })}>Connect Google Drive</Button>}
          {s.busy && <Spinner label="Sharing changes…" className="mt-2 !justify-start" />}
          {people.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm">
              {people.map((p) => <li key={p.email} className="flex items-center gap-2"><Check size={14} className="text-ok" />{p.email}{p.owner && <span className="text-xs text-ink-muted">keeps the team's folder</span>}</li>)}
            </ul>
          )}
          {team.me === 0 && on && (
            <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { setLink(await addPerson(wsId, email)); setEmail(""); }); }}>
              <Field label="Share with a teammate's Google address">
                <div className="flex gap-2">
                  <input className={inputCls} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
                  <Button type="submit" busy={busy}>Share</Button>
                </div>
              </Field>
              <p className="text-xs text-ink-muted">{mailOn()
                ? "That is all you need to do. When they next sign in to Boulton with that Google account, the team is waiting for them: one press on Join and they are in. Google also emails them a link to it."
                : "Google emails them a link. They open it, choose their Google account and select the one file with their name on it, and they are in. (Sign out and in again here, and the people you add after that will need no link and no file to select.)"}</p>
              <p className="text-xs text-ink-muted">So that joining is this simple, the team's files in Google Drive can be read by anyone who has the team's link. Only the people listed here can change anything.</p>
            </form>
          )}
          <button type="button" className="mt-4 block text-xs text-ink-muted underline" onClick={() => {
            if (confirm("Empty this browser's copy of Boulton and fetch everything again from Google Drive?\n\nNothing in Google Drive is removed. You will sign in again, then press \"Find my teams in Google Drive\"."))
              void startOver();
          }}>Fetch a fresh copy from Google Drive</button>
          {link && (
            <div className="mt-3 rounded-lg border border-line bg-shell p-2.5">
              <p className="text-xs font-medium">Send them this link</p>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate text-xs">{link}</code>
                <Button kind="ghost" onClick={() => { void navigator.clipboard.writeText(link); setCopied(true); }}>{copied ? <Check size={15} /> : <Copy size={15} />}</Button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Where a teammate's link lands: one button, then Google's file chooser, then the team. */
export function JoinPage({ onJoined }: { onJoined: () => Promise<void> }) {
  const link = arrivedLink();
  const { run, busy } = useAction();
  const [error, setError] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const ids = link?.map((l) => l.m).join(",") ?? "";
  useEffect(() => { if (link) void linkNames(link).then((n) => setNames(n.filter(Boolean))).catch(() => {}); }, [ids]);
  if (!link) return <div className="grid h-full place-items-center p-6 text-sm text-ink-muted">That link is not a Boulton team link. Ask for it again.</div>;
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md rounded-xl border border-line bg-card p-5 text-center">
        <h1 className="text-lg font-bold">Join {names.length ? names.join(", ") : link.length > 1 ? "your teams" : "the team"}</h1>
        <p className="mt-2 text-sm text-ink-muted">{link.length > 1
          ? `Google will show you ${link.length} files with your name on them, one for each team. Select them all and you are in.`
          : "Google will show you one file with your name on it. Select it and you are in."} Boulton saves your changes to {link.length > 1 ? "those files" : "that file"}.</p>
        {busy ? <Spinner big label={link.length > 1 ? "Fetching the teams…" : "Fetching the team…"} className="mt-5" /> : (
          <Button className="mt-4" onClick={() => void run(async () => {
            setError("");
            try { await joinTeams(link); forgetLink(); await onJoined(); navigate("/"); }
            catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
          })}>Join with Google Drive</Button>
        )}
        {error && <p className="mt-3 text-sm text-danger">{error}</p>}
      </div>
    </div>
  );
}

/** Teams this person has been added to and has not joined in this browser yet: one press to join, nothing to select. */
export function Invited({ onJoined }: { onJoined: () => Promise<void> }) {
  const [found, setFound] = useState<Awaited<ReturnType<typeof invitedTeams>>>([]);
  const { run, busy } = useAction();
  const [error, setError] = useState("");
  useEffect(() => { void invitedTeams().then(setFound).catch(() => {}); }, []);
  if (!found.length) return null;
  const names = found.map((f) => f.name || "a team");
  return (
    <div className="rounded-xl border border-accent/40 bg-card p-4">
      <h2 className="text-sm font-semibold">You have been added to {names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names.join(" and ")}</h2>
      <p className="mt-1 text-sm text-ink-muted">By {[...new Set(found.map((f) => f.owner))].join(", ")}. Google will ask which account to use, and that is all.</p>
      {busy ? <Spinner label={found.length > 1 ? "Fetching the teams… keep this tab open" : "Fetching the team… keep this tab open"} className="mt-3 !justify-start" />
        : <Button kind="primary" className="mt-3" onClick={() => void run(async () => {
            setError("");
            try { await joinTeams(found.map((f) => f.link)); setFound([]); await onJoined(); }
            catch (e) { setError(e instanceof Error ? e.message : "That did not work."); await onJoined(); }
          })}>Join</Button>}
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  );
}

/** On the welcome screen: bring back the teams this person already has in Google Drive (a new browser, a new phone, a new address). */
export function FindTeams({ onFound }: { onFound: () => Promise<void> }) {
  useSync();
  return (
    <div className="rounded-xl border border-line bg-card p-4">
      <h2 className="text-sm font-semibold">Already use Boulton?</h2>
      <p className="mt-1 text-sm text-ink-muted">Your teams are kept in your Google Drive. Fetch them into this browser and carry on where you left off.</p>
      {finding.now ? <Spinner label={findingLabel()} className="mt-3 !justify-start" />
        : <Button className="mt-3" onClick={() => void fetchMyTeams().then(onFound)}>Find my teams in Google Drive</Button>}
      {finding.note && <p className="mt-2 text-sm text-ink-muted">{finding.note}</p>}
    </div>
  );
}
const findingLabel = () => !finding.now?.of ? "Looking in Google Drive…" : `Fetching ${finding.now.name} (${finding.now.n} of ${finding.now.of})… keep this tab open`;

/** In the teams list: fetch teams this browser does not hold yet (a new phone, or a fetch that was cut short). */
export function FindMore({ onFound }: { onFound: () => Promise<void> }) {
  useSync();
  return (
    <div className="px-2 pb-1 pt-2 text-sm">
      {finding.now ? <Spinner label={findingLabel()} className="!justify-start" />
        : <button className="font-medium text-accent hover:underline" onClick={() => void fetchMyTeams().then(onFound)}>Missing a team? Find my teams in Google Drive</button>}
      {finding.note && <p className="mt-1 text-ink-muted">{finding.note}</p>}
    </div>
  );
}

/** A line across the top of the app while teams are still arriving. */
export function FindingBar({ onFound }: { onFound: () => Promise<void> }) {
  useSync();
  const n = finding.now?.n ?? 0;
  useEffect(() => { if (n > 1) void onFound(); }, [n, onFound]); // each team shows up as soon as it has arrived
  if (!finding.now) return null;
  return <div className="border-b border-line bg-card px-3 py-1.5"><Spinner label={findingLabel()} className="!justify-start text-sm" /></div>;
}
