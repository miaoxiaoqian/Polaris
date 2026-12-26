import { CronDate } from "croner";
import type { HubDatabase } from "../database.js";
import { normalizeCronTimezone } from "../../state/cron-timezone.js";
import type { TaskState } from "../../superagent/types.js";
import { dueAt, localDay, validDeadline } from "../../task-deadline.js";
import { checklistEntries, checklistProgress, type ChecklistProgress } from "../../task-checklist.js";

export type PanelView = {
  search?: string;
  focus?: string;
  source?: string;
  category?: string;
  filter?: string;
  page?: number;
  // Internal phone messages only. Never populated from HTTP query strings.
  mobile?: true;
  previousPage?: { page: number; ids: string[] };
  day?: string;
  start?: string;
  end?: string;
  asOf?: string;
  timeZone?: string;
};
type Row = {
  id: string;
  source: string;
  text: string;
  state: "queued" | "active" | "review" | "done" | "failed";
  checked?: number;
  task_state: TaskState | null;
  bot_id?: string | null;
  result?: string;
  needs_acceptance?: number;
  child_attention?: number;
  deadline?: string;
  revision?: number;
  notes?: string;
  checklist?: ChecklistProgress;
  category?: string;
  updated_at: number;
};

const filters = {
  all: "1",
  todo: "NOT closed AND state!='active'",
  review: "NOT closed AND state='review'",
  active: "state='active'",
  closed: "closed",
  today: "NOT closed AND due_today",
  overdue: "NOT closed AND past_due",
} as const;

// Used by both the task list and the private progress notices. A child
// waiting for a decision takes priority over its running parent.
export const childAttentionSQL = `(t.state IN ('planning','running','reviewing') AND EXISTS (
  SELECT 1 FROM sa_tasks c WHERE c.parent_id=t.id AND c.state IN ('awaiting_approval','waiting_input','needs_attention')
))`;
export const needsAcceptanceSQL =
  "(t.state='completed' AND t.acceptance_criteria IS NOT NULL AND t.user_accepted_at IS NULL)";

// SQLite lower() only folds ASCII. Match simple case pairs and full-width
// forms in the same bound pattern. Each ASCII character is a literal class,
// including *, ?, [ and ]. ] and - go first in their class, ^ goes last.
function searchPattern(term: string) {
  const pattern = Array.from(term, (ch) => {
    const lower = ch.toLowerCase();
    const pair = lower === ch ? ch.toUpperCase() : lower;
    const forms = pair !== ch && pair.toLowerCase() === lower && [...pair].length === 1 ? ch + pair : ch;
    if (ch < "!" || ch > "~") return forms === ch ? ch : "[" + forms + "]";
    const wide = Array.from(forms, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("");
    return "[" + (ch === "^" ? wide + forms : forms + wide) + "]";
  }).join("");
  return pattern === term || term.includes("\0")
    ? { literal: true, value: term }
    : { literal: false, value: "*" + pattern + "*" };
}

// Preserve a pasted original when normalization changes a symbol or kana.
// Decomposed accents are common in filenames copied from macOS.
function searchTerm(word: string) {
  const raw = word.replace(/[！-～]/gu, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  const normalized = raw.normalize("NFKC");
  const forms = new Set([normalized, raw, normalized.normalize("NFD")]);
  const variants = Array.from(forms, searchPattern);
  // Check the exact spelling with a fast byte search before falling back
  // to full-width and case variants.
  if (!variants[0]!.literal) variants.unshift({ literal: true, value: word });
  return variants;
}

const countSQL = `SELECT json_object(${Object.entries(filters)
  .map(([key, expression]) => `'${key}',COUNT(CASE WHEN ${expression} THEN 1 END)`)
  .join(",")}) AS totals FROM matched`;

// Only memoize a pure zone/date conversion, never a task or a query result.
const calendarEnds = new Map<string, string>();

// A calendar deadline belongs at the end of its own day in the viewer's
// zone. Using today's offset for every date can swap rows across a page
// boundary at a clock change.
async function calendarOrder(db: HubDatabase, owner: string, view?: PanelView) {
  const zone = view?.timeZone && view.timeZone.length <= 64 && normalizeCronTimezone(view.timeZone);
  if (!zone) {
    // Older clients send only a day and the instant its midnight started.
    const offset = Date.parse(view?.start ?? "") - Date.parse((view?.day ?? "") + "T00:00:00.000Z");
    return {
      end: "julianday(deadline)+?",
      args: [1 + ((Number.isFinite(offset) ? offset : 0) - 1) / 86400000],
    };
  }
  // SQLite cannot disambiguate a repeated final hour. Convert each distinct
  // calendar date once, without loading titles, notes or results.
  const local = zone === Intl.DateTimeFormat().resolvedOptions().timeZone;
  const days = await db.all<{ deadline: string }>(
    "SELECT DISTINCT deadline FROM task_plugin_details WHERE owner_id=? AND length(deadline)=10",
    [owner],
  );
  const ends: Record<string, string> = {};
  for (const { deadline } of days) {
    const key = zone + "/" + deadline;
    let end = calendarEnds.get(key);
    if (!end) {
      if (!validDeadline(deadline)) continue;
      const instant = local ? dueAt(deadline) : new CronDate(deadline + "T24:00:00", zone).getTime() - 1;
      end = new Date(instant).toISOString();
      if (calendarEnds.size >= 8192) calendarEnds.clear();
      calendarEnds.set(key, end);
    }
    ends[deadline] = end;
  }
  return {
    dates: ", calendar AS MATERIALIZED (SELECT key AS local_day, value AS day_end FROM json_each(?))",
    join: " LEFT JOIN calendar ON local_day=deadline",
    end: "julianday(day_end)",
    args: [JSON.stringify(ends)],
  };
}

// Page on IDs first. In particular, SQLite must not materialize a large
// result, prompt or long note for each row just to sort the inbox.
export async function readBoard(db: HubDatabase, owner: string, view?: PanelView) {
  const pageSize = view?.mobile ? 8 : 300;
  const terms = [...new Set(view?.search?.slice(0, 160).trim().split(/\s+/).filter(Boolean) ?? [])];
  const page = Number.isSafeInteger(view?.page) && view!.page! > 0 ? Math.min(view!.page!, 1_000_000) : 0;
  const filter =
    view?.filter && Object.hasOwn(filters, view.filter) ? (view.filter as keyof typeof filters) : "all";
  const source = view?.source && view.source !== "all" ? view.source : undefined;
  // Literal byte comparisons go first, before costlier mixed-case matches.
  const patterns = terms
    .map(searchTerm)
    .sort((a, b) => a.length - b.length || b[0]!.value.length - a[0]!.value.length);
  const values = patterns.flat().map((term) => term.value);
  // Omitted means all categories. Empty also matches rows with no details yet.
  const category =
    view?.category === undefined
      ? ""
      : view.category
        ? " AND d.category<>'' AND d.category=?"
        : " AND COALESCE(d.category,'')=?";
  if (view?.category !== undefined) values.unshift(view.category);
  const bindings = [Date.now() - 86400000, owner, ...values, owner, ...values];
  const search = (columns: string) =>
    patterns
      .map((variants) => {
        const any = variants.map(({ literal }) =>
          literal ? `instr(CAST(${columns} AS BLOB),CAST(? AS BLOB))>0` : `(${columns}) GLOB ?`,
        );
        return ` AND (${any.join(" OR ")})`;
      })
      .join("");
  const taskSearch = search(
    "t.title||' '||t.prompt||' '||COALESCE(t.acceptance_criteria,'')||' '||COALESCE(t.result,'')||' '||COALESCE(t.bot_name,b.name,'')||' '||COALESCE(d.notes,'')",
  );
  const inboxSearch = search(
    "i.text||' '||i.criteria||' '||COALESCE(i.result,'')||' '||COALESCE(i.bot_name,'')||' '||COALESCE(d.notes,'')",
  );
  const candidates = `WITH combined AS (
    SELECT i.id,0 AS managed,i.source,i.state='checked' OR i.state='done' AS closed,
      CASE WHEN i.state='checked' THEN 'done' WHEN i.state='active' AND i.started_at<? THEN 'review' ELSE i.state END AS state,
      COALESCE(i.finished_at,i.received_at) AS recent,i.rowid AS sequence,
      NULLIF(d.deadline,'') AS deadline,0 AS needs_acceptance,0 AS child_attention
    FROM task_plugin_items i
    LEFT JOIN task_plugin_details d ON d.owner_id=i.owner_id AND d.task_id=i.id
    WHERE i.owner_id=? AND i.state NOT IN ('dismissed','managed')${category}${inboxSearch}
    UNION ALL
    SELECT t.id,1,COALESCE(i.source,CASE WHEN t.handoff_json IS NULL THEN 'superagent' ELSE 'handoff' END),
      (t.state='cancelled' OR (t.state='completed' AND (t.acceptance_criteria IS NULL OR t.user_accepted_at IS NOT NULL))),
      CASE WHEN t.state IN ('draft','pending','paused') THEN 'queued'
           WHEN t.state IN ('awaiting_approval','waiting_input','needs_attention') THEN 'review'
           WHEN t.state='completed' THEN 'done'
           WHEN t.state IN ('failed','cancelled') THEN 'failed' ELSE 'active' END,
      t.updated_at,t.rowid,NULLIF(d.deadline,''),
      ${needsAcceptanceSQL},${childAttentionSQL}
    FROM sa_tasks t
    LEFT JOIN task_plugin_items i ON i.owner_id=t.owner_id AND i.id=t.id AND i.state='managed'
    LEFT JOIN task_plugin_details d ON d.owner_id=t.owner_id AND d.task_id=t.id
    ${taskSearch ? "LEFT JOIN bots b ON b.id=t.target_bot_id" : ""}
    WHERE t.owner_id=? AND t.parent_id IS NULL${view ? "" : " AND i.id IS NOT NULL"}${category}${taskSearch}
  ), matched AS ${terms.length ? "MATERIALIZED" : ""} (
    SELECT id,managed,source,closed,deadline,recent,sequence,needs_acceptance,child_attention,
      CASE WHEN child_attention OR needs_acceptance THEN 'review' ELSE state END AS state,
      (deadline=? OR (length(deadline)>10 AND deadline>=? AND deadline<?)) AS due_today,
      CASE WHEN length(deadline)=10 THEN deadline<? ELSE deadline<? END AS past_due
    FROM combined ${source ? "WHERE source=?" : ""}
  )`;
  // All-day tasks expire at the next local midnight. Instants compare in
  // UTC. Do both before paging, including for messages delivered later.
  const asOf = view?.asOf?.length === 24 && validDeadline(view.asOf) ? view.asOf : new Date().toISOString();
  const day = view?.day?.length === 10 && validDeadline(view.day) ? view.day : localDay(new Date(asOf));
  bindings.push(view?.day ?? "", view?.start ?? "", view?.end ?? "", day, asOf);
  if (source) bindings.push(source);
  // Count the matched keys in the same statement as the search. A separate
  // count would scan all long notes, prompts and results twice on every page.
  const totals = terms.length ? `,(${countSQL}) AS totals` : "";
  // Check both adjacent pages in one read. A completed task, an insertion or
  // a new deadline may otherwise move an unseen task behind the old offset.
  const previous = view?.mobile && view.previousPage;
  const first = previous ? Math.min(page, previous.page) : page;
  type PageKey = {
    totals?: string;
    id: string;
    managed: number;
    state: Row["state"];
    child_attention: number;
    needs_acceptance: number;
  };
  const focus = !page && !previous && !terms.length && !source && !category && filter === "all" ? view?.focus : undefined;
  const byId = (id: string) => db.all<PageKey>(
    candidates + " SELECT id,managed,state,child_attention,needs_acceptance FROM matched WHERE id=?",
    [...bindings, id],
  );
  let keys: PageKey[];
  if (view?.mobile && focus) {
    // Private replies refer to a stable ID. They don't need the first
    // page or timezone conversions for every other task.
    keys = await byId(focus);
  } else {
    const order = await calendarOrder(db, owner, view);
    keys = await db.all<PageKey>(
      candidates +
        (order.dates ?? "") +
        ` SELECT id,managed,state,child_attention,needs_acceptance${totals} FROM matched${order.join ?? ""}
    WHERE ${filters[filter]} ORDER BY closed, (NOT closed AND deadline IS NULL),
      CASE WHEN NOT closed THEN CASE WHEN length(deadline)=10 THEN ${order.end} ELSE julianday(deadline) END END,
      (state='active'),recent DESC,sequence DESC,id LIMIT ? OFFSET ?`,
      [...bindings, ...order.args, (previous ? 2 : 1) * pageSize + 1, first * pageSize],
    );
  }
  if (previous) {
    const start = (previous.page - first) * pageSize;
    const shown = keys.slice(start, start + pageSize);
    if (shown.length !== previous.ids.length || shown.some(({ id }, i) => id !== previous.ids[i]))
      return { items: [] as Row[], refresh: true, more: false, page };
    if (page > first) keys.splice(0, pageSize);
    else keys.splice(pageSize + 1);
  }
  const more = keys.length > pageSize;
  if (more) keys.pop();
  let counts: Record<string, number> | undefined;
  if (!view?.mobile && (more || page || filter !== "all")) {
    const summary =
      keys[0]?.totals ?? (await db.get<{ totals: string }>(candidates + " " + countSQL, bindings))?.totals;
    if (summary) counts = JSON.parse(summary);
  }
  let focusOnly: string | undefined;
  if (focus && more && !keys.some(k => k.id === focus)) {
    const [extra] = await byId(focus);
    if (extra) {
      keys.push(extra);
      focusOnly = extra.id;
    }
  }
  const inbox = keys.filter((k) => !k.managed).map((k) => k.id);
  const managed = keys.filter((k) => k.managed).map((k) => k.id);
  const params = (ids: string[]) => ids.map(() => "?").join(",");
  const metadata = view?.mobile
    ? ",d.deadline,NULLIF(d.category,'') AS category,COALESCE(d.revision,0) AS revision"
    : view
      ? `,d.deadline,NULLIF(d.category,'') AS category,substr(d.notes,1,120) AS notes,
        length(d.notes)>120 AS more_notes,COALESCE(d.revision,0) AS revision,
        CASE WHEN length(d.notes)>120 AND instr(d.notes,'[')>0 THEN d.notes END AS checklist_source`
      : "";
  const origin =
    view && !view.mobile
      ? `,CASE WHEN i.source='chat' THEN i.scope END AS origin_conversation_id,
          CASE WHEN i.source='chat' THEN i.external_id END AS origin_message_id,
          NULLIF(i.personal_title,0) AS personal_title`
      : "";
  // Personal tasks can contain several pages of text. Keep the full strings
  // in the search expression, but only send previews to the unified list.
  const personalContent = view?.mobile
    ? "substr(i.text,1,200) AS text"
    : view
      ? `substr(i.text,1,200) AS text,substr(i.criteria,1,80) AS criteria,substr(i.result,1,200) AS result,
       (length(i.text)>200 OR length(i.criteria)>80 OR length(COALESCE(i.result,''))>200) AS more_content`
      : "i.text,i.criteria,i.result";
  const rows: (Row & { checklist_source?: string | null })[] = [];
  if (inbox.length)
    rows.push(
      ...(await db.all<Row>(
        `SELECT i.id,i.source,${personalContent},i.inferred,i.state='checked' AS checked,
      i.received_at,i.started_at,i.finished_at,i.bot_id,i.bot_name,i.conversation_id ${metadata} ${origin}
     FROM task_plugin_items i LEFT JOIN task_plugin_details d ON d.owner_id=i.owner_id AND d.task_id=i.id
     WHERE i.owner_id=? AND i.id IN (${params(inbox)})`,
        [owner, ...inbox],
      )),
    );
  if (managed.length)
    rows.push(
      ...(await db.all<Row>(
        `SELECT t.id,COALESCE(i.source,CASE WHEN t.handoff_json IS NULL THEN 'superagent' ELSE 'handoff' END) AS source,
      ${view ? "t.title" : "i.text"} AS text,t.state AS task_state,t.version,i.inferred,
      COALESCE(i.received_at,t.created_at) AS received_at,t.updated_at,t.started_at,t.finished_at,
      COALESCE(t.bot_name,b.name) AS bot_name ${origin} ${view?.mobile ? "" : ",t.target_bot_id AS bot_id"}
      ${view ? metadata : ",t.result,t.conversation_id"}
     FROM sa_tasks t LEFT JOIN task_plugin_items i ON i.id=t.id AND i.owner_id=t.owner_id AND i.state='managed'
     LEFT JOIN bots b ON b.id=t.target_bot_id
     LEFT JOIN task_plugin_details d ON d.owner_id=t.owner_id AND d.task_id=t.id
     WHERE t.owner_id=? AND t.parent_id IS NULL AND t.id IN (${params(managed)})`,
        [owner, ...managed],
      )),
    );
  const index = new Map(rows.map((r) => [r.id, r]));
  const items = keys.map((key) => {
    const item = index.get(key.id)!;
    // Only a count may leave the host in addition to the existing preview.
    // Parse after paging, never against a note cut through a code fence.
    if (view && !view.mobile) {
      const entries = checklistEntries(item.checklist_source ?? item.notes ?? "");
      delete item.checklist_source;
      if (entries.length) item.checklist = checklistProgress(entries);
    }
    item.state = key.state;
    if (key.managed) {
      item.needs_acceptance = key.needs_acceptance;
      item.child_attention = key.child_attention;
      // Older inbox clients cannot approve a second dispatch.
      if (!view && item.task_state === "completed") item.state = "done";
      else if (!view && ["queued", "review"].includes(item.state)) {
        item.state = "review";
        item.result = "请在新版任务面板核对审批和执行进度。";
      }
    }
    if (view) {
      // An absent source, actor, date or timestamp carries no list information.
      for (const column of Object.keys(item) as (keyof Row)[]) {
        if (item[column] === null) delete item[column];
      }
    }
    return item;
  });
  if (!view) return { items };
  if (view.mobile) return { items, more, page };
  // Read the partial category index independently of filters and pagination.
  // Removed items retain their details for undo, but do not supply options.
  const names = await db.all<{ category: string }>(
    `SELECT DISTINCT d.category FROM task_plugin_details d
     WHERE d.owner_id=? AND d.category<>'' AND (
       EXISTS (SELECT 1 FROM task_plugin_items i WHERE i.id=d.task_id AND i.owner_id=d.owner_id
               AND i.state NOT IN ('dismissed','managed'))
       OR EXISTS (SELECT 1 FROM sa_tasks t WHERE t.id=d.task_id AND t.owner_id=d.owner_id AND t.parent_id IS NULL)
     ) ORDER BY d.category`,
    [owner],
  );
  return {
    items,
    unified: true,
    dateOnly: true,
    overdueFilter: true,
    reviewFilter: true,
    categories: names.map((row) => row.category),
    more,
    page,
    counts,
    focusOnly,
  };
}
