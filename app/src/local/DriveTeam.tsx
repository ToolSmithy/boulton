/* The Drive build's screens for sharing a team: the card on the Team page
   (save the team to Google Drive, add people, see that it is in step) and
   the page a teammate lands on from their link. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Copy } from "lucide-react";
import { navigate } from "../api.ts";
import { Button, Field, inputCls, Spinner, useAction } from "../ui.tsx";
import { addPerson, connect, connected, fetchMyTeams, finding, joinTeams, peopleOn, readLink, sharedTeam, shareTeam, startOver, state, syncNow, watch } from "./sync.ts";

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
              <p className="text-xs text-ink-muted">They get the team's Drive folder and a link. Opening the link, Google asks them once to tick the team's files so Boulton may open them. Invite them to the team above as well, so they have a place in it.</p>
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
  const link = readLink(location.hash);
  const { run, busy } = useAction();
  const [error, setError] = useState("");
  if (!link) return <div className="grid h-full place-items-center p-6 text-sm text-ink-muted">That link is not a Boulton team link. Ask for it again.</div>;
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="w-full max-w-md rounded-xl border border-line bg-card p-5 text-center">
        <h1 className="text-lg font-bold">Join {link.map((l) => l.n).join(", ")}</h1>
        <p className="mt-2 text-sm text-ink-muted">Each team is kept in a shared Google Drive folder. Google will ask you to choose which files Boulton may open: tick all of them, once, and you are in.</p>
        {busy ? <Spinner big label={link.length > 1 ? "Fetching the teams…" : "Fetching the team…"} className="mt-5" /> : (
          <Button className="mt-4" onClick={() => void run(async () => {
            setError("");
            try { await joinTeams(link); await onJoined(); navigate("/"); }
            catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
          })}>Join with Google Drive</Button>
        )}
        {error && <p className="mt-3 text-sm text-danger">{error}</p>}
      </div>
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
