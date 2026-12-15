// A generic sample team for development: three boards that exercise every
// column type and the common automation shapes. Nothing here is real data.

import type { Db } from "./db.ts";
import { uid } from "./core.ts";
import type { Action, StatusLabel, Trigger } from "./shared.ts";

export async function seedSample(db: Db, userId: string): Promise<string> {
  const ws = uid();
  await db.query("insert into workspaces (id, name, created_by) values ($1,'Sample studio',$2)", [ws, userId]);
  await db.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,'owner')", [ws, userId]);

  let boardOrd = 0;
  async function board(name: string, groups: [string, string][], columns: [string, string, StatusLabel[]?][]) {
    const id = uid();
    await db.query("insert into boards (id, workspace_id, name, ord, created_by) values ($1,$2,$3,$4,$5)", [id, ws, name, ++boardOrd, userId]);
    await db.query("insert into board_members (board_id, user_id, role) values ($1,$2,'manager')", [id, userId]);
    const g: Record<string, string> = {};
    const c: Record<string, string> = {};
    let n = 0;
    for (const [gname, color] of groups) {
      g[gname] = uid();
      await db.query("insert into groups (id, board_id, name, color, ord) values ($1,$2,$3,$4,$5)", [g[gname], id, gname, color, ++n]);
    }
    n = 0;
    for (const [cname, type, labels] of columns) {
      c[cname] = uid();
      await db.query("insert into columns (id, board_id, name, type, settings, ord) values ($1,$2,$3,$4,$5::jsonb,$6)",
        [c[cname], id, cname, type, JSON.stringify(labels ? { labels } : {}), ++n]);
    }
    return { id, g, c };
  }
  let itemOrd = 0;
  const item = (boardId: string, groupId: string, name: string, values: Record<string, unknown>) =>
    db.query(`insert into items (id, board_id, group_id, name, ord, "values", created_by) values ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
      [uid(), boardId, groupId, name, ++itemOrd, JSON.stringify(values), userId]);
  const rule = (boardId: string, trigger: Trigger, actions: Action[]) =>
    db.query("insert into automations (id, board_id, trigger, actions, created_by) values ($1,$2,$3::jsonb,$4::jsonb,$5)",
      [uid(), boardId, JSON.stringify(trigger), JSON.stringify(actions), userId]);

  // --- Video pipeline: status drives which group an item sits in ---
  const stage: StatusLabel[] = [
    { id: "active", text: "Active", color: "#00c875" },
    { id: "preparing", text: "Preparing", color: "#fdab3d" },
    { id: "concept", text: "Concept", color: "#579bfc" },
    { id: "hold", text: "On hold", color: "#c4c4c4" },
    { id: "released", text: "Released", color: "#a25ddc" },
  ];
  const vp = await board("Video pipeline",
    [["Active", "#00c875"], ["Preparing", "#fdab3d"], ["Concepts", "#579bfc"], ["On hold", "#c4c4c4"], ["Released", "#a25ddc"]],
    [["Status", "status", stage], ["Shoot", "date"], ["Release", "date"], ["Owner", "person"], ["Notes", "text"]]);
  const groupFor: Record<string, string> = { active: "Active", preparing: "Preparing", concept: "Concepts", hold: "On hold", released: "Released" };
  for (const l of stage) {
    await rule(vp.id, { type: "status_changed", columnId: vp.c.Status, labelId: l.id }, [{ type: "move_to_group", groupId: vp.g[groupFor[l.id]] }]);
  }
  await item(vp.id, vp.g.Active, "Giant cardboard castle", { [vp.c.Status]: "active", [vp.c.Shoot]: "2026-12-16", [vp.c.Release]: "2027-01-09", [vp.c.Owner]: userId });
  await item(vp.id, vp.g.Active, "Testing ten cheap airbrushes", { [vp.c.Status]: "active", [vp.c.Shoot]: "2026-12-18", [vp.c.Notes]: "Needs the spray booth" });
  await item(vp.id, vp.g.Preparing, "Painting with only primary colours", { [vp.c.Status]: "preparing", [vp.c.Shoot]: "2027-01-13" });
  await item(vp.id, vp.g.Concepts, "One-day sculpture challenge", { [vp.c.Status]: "concept" });
  await item(vp.id, vp.g.Concepts, "Restoring a flea-market easel", { [vp.c.Status]: "concept" });
  await item(vp.id, vp.g.Released, "Mural in a single afternoon", { [vp.c.Status]: "released", [vp.c.Release]: "2026-11-28" });

  // --- Sponsors: invoice status stamps a date and files finished deals ---
  const inv: StatusLabel[] = [
    { id: "tbi", text: "To be invoiced", color: "#c4c4c4" },
    { id: "invoiced", text: "Invoiced", color: "#fdab3d" },
    { id: "deposit", text: "Paid (deposit)", color: "#579bfc" },
    { id: "unpaid", text: "Released (unpaid)", color: "#e2445c" },
    { id: "done", text: "Paid & released", color: "#00c875" },
  ];
  const kind: StatusLabel[] = [
    { id: "ded", text: "Dedicated", color: "#a25ddc" },
    { id: "mix", text: "Integration", color: "#579bfc" },
    { id: "spot", text: "Spot", color: "#66ccff" },
  ];
  const sp = await board("Sponsors",
    [["This quarter", "#579bfc"], ["Next quarter", "#a25ddc"], ["Paid & released", "#00c875"]],
    [["Invoice", "status", inv], ["Type", "status", kind], ["Release", "date"], ["Total", "number"], ["Owed", "number"],
     ["Invoice no.", "text"], ["Video", "link"], ["Last change", "date"]]);
  for (const l of inv.slice(1)) {
    const actions: Action[] = [{ type: "set_date_today", columnId: sp.c["Last change"] }];
    if (l.id === "done") actions.push({ type: "move_to_group", groupId: sp.g["Paid & released"] });
    await rule(sp.id, { type: "status_changed", columnId: sp.c.Invoice, labelId: l.id }, actions);
  }
  await item(sp.id, sp.g["This quarter"], "Brushworks Co. — winter range", { [sp.c.Invoice]: "invoiced", [sp.c.Type]: "ded", [sp.c.Release]: "2026-12-20", [sp.c.Total]: 12000, [sp.c.Owed]: 12000, [sp.c["Invoice no."]]: "0301" });
  await item(sp.id, sp.g["This quarter"], "Inkwell app — 60s integration", { [sp.c.Invoice]: "tbi", [sp.c.Type]: "mix", [sp.c.Release]: "2027-01-09", [sp.c.Total]: 6500, [sp.c.Owed]: 6500 });
  await item(sp.id, sp.g["Next quarter"], "Easel & Co. — two spots", { [sp.c.Invoice]: "deposit", [sp.c.Type]: "spot", [sp.c.Total]: 8000, [sp.c.Owed]: 4000, [sp.c["Invoice no."]]: "0298" });
  await item(sp.id, sp.g["Paid & released"], "Pigment Lab — launch video", { [sp.c.Invoice]: "done", [sp.c.Type]: "ded", [sp.c.Release]: "2026-11-14", [sp.c.Total]: 15000, [sp.c.Owed]: 0, [sp.c["Invoice no."]]: "0289", [sp.c.Video]: "https://example.com/watch/launch" });

  // --- To do: a personal list where "Done" files itself away ---
  const todo: StatusLabel[] = [
    { id: "today", text: "Do today", color: "#e2445c" },
    { id: "todo", text: "To do", color: "#fdab3d" },
    { id: "later", text: "Eventually", color: "#c4c4c4" },
    { id: "done", text: "Done", color: "#00c875" },
  ];
  const td = await board("To do", [["Today", "#e2445c"], ["To do", "#fdab3d"], ["Eventually", "#c4c4c4"], ["Complete", "#00c875"]],
    [["Status", "status", todo], ["Due", "date"], ["Done on", "date"]]);
  const tg: Record<string, string> = { today: "Today", todo: "To do", later: "Eventually", done: "Complete" };
  for (const l of todo) {
    const actions: Action[] = [{ type: "move_to_group", groupId: td.g[tg[l.id]] }];
    if (l.id === "done") actions.push({ type: "set_date_today", columnId: td.c["Done on"] });
    await rule(td.id, { type: "status_changed", columnId: td.c.Status, labelId: l.id }, actions);
  }
  await item(td.id, td.g.Today, "Send the December invoices", { [td.c.Status]: "today", [td.c.Due]: "2026-12-14" });
  await item(td.id, td.g["To do"], "Book the studio electrician", { [td.c.Status]: "todo" });
  await item(td.id, td.g["To do"], "Order more masking tape", { [td.c.Status]: "todo" });
  await item(td.id, td.g.Eventually, "Sort the prop shelves", { [td.c.Status]: "later" });

  return ws;
}
