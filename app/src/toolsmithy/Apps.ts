/* The Tool Smithy family list — KIT FILE, identical in every app.
   Source of truth: `ToolSmithy Master Reference\kit\Apps.ts`.
   Never edit the copy inside an app; change it in the master kit and
   run `python sync-kit.py` there (TSMR §3d).

   ONE list of the apps and where each lives online. The title block
   of every app (Shell.tsx) uses it to switch between apps, and the
   website reads its addresses from here too. When an app gets an
   online version, or a test version, this is the one place to say
   so; then sync the kit and publish. */
import boulton from "./switch-boulton.png";
import priestley from "./switch-priestley.png";
import medici from "./switch-medici.png";
import playfair from "./switch-playfair.png";
import cicero from "./switch-cicero.png";
import home from "./switch-toolsmithy.png";

export const HOME_URL = "https://toolsmithy.app";
export const HOME_LOGO = home;

/** Which version of an app someone is in. */
export type Branch = "public" | "beta" | "alpha";

export type FamilyApp = {
  id: string;
  name: string;
  subtitle: string;
  /** small logo for the switcher (96px) */
  logo: string;
  /** the released online version, once there is one */
  web?: string;
  /** test versions, for invited testers */
  test?: { beta?: string; alpha?: string };
};

/** In the order the family is always listed. */
export const FAMILY: FamilyApp[] = [
  {
    id: "boulton", name: "Boulton", subtitle: "Production Master",
    logo: boulton,
    web: "https://boulton.toolsmithy.app",
    test: { beta: "https://boulton-beta.toolsmithy.app", alpha: "https://boulton-alpha.toolsmithy.app" },
  },
  {
    id: "priestley", name: "Priestley", subtitle: "Plan Master",
    logo: priestley,
    test: { alpha: "https://priestley-alpha.toolsmithy.app" },
  },
  { id: "medici", name: "Medici", subtitle: "Patron Master", logo: medici },
  { id: "playfair", name: "Playfair", subtitle: "Money Master", logo: playfair },
  { id: "cicero", name: "Cicero", subtitle: "Reply Master", logo: cicero },
];

/** The version this page is: read from the address, where a test
 *  version is `<app>-alpha.toolsmithy.app` or `<app>-beta...`.
 *  Everything else (the released address, a downloaded app, a
 *  preview) is "public". For looking at the badge in a preview:
 *  localStorage.setItem("toolsmithy:demoBranch", "alpha") + reload. */
export function branchHere(): Branch {
  try {
    const m = /^[a-z0-9]+-(alpha|beta)\.toolsmithy\.app$/
      .exec(window.location.hostname);
    if (m) return m[1] as Branch;
    const demo = localStorage.getItem("toolsmithy:demoBranch");
    if (demo === "alpha" || demo === "beta") return demo;
  } catch { /* no window, or storage shut: public */ }
  return "public";
}

/** Where an app opens for someone using `branch`: the newest version
 *  at or below theirs that the app has. Nothing = not online yet. */
export function addressOf(a: FamilyApp, branch: Branch): string | undefined {
  if (branch === "alpha") return a.test?.alpha ?? a.test?.beta ?? a.web;
  if (branch === "beta") return a.test?.beta ?? a.web;
  return a.web;
}

/** Which version `addressOf` gives, for a small label. */
export function branchOf(a: FamilyApp, branch: Branch): Branch {
  const w = addressOf(a, branch);
  return w && w === a.test?.alpha ? "alpha"
    : w && w === a.test?.beta ? "beta" : "public";
}
