import type { HubDatabase } from "../database.js";
import type { TaskState } from "../../superagent/types.js";

export type PanelView = {
  search?: string;
  focus?: string;
  source?: string;
  filter?: string;
  page?: number;
  day?: string;
  start?: string;
  end?: string;
};
type Row = {
  id: string;
  source: string;
  text: string;
  state: "queued" | "active" | "review" | "done" | "failed";
  task_state: TaskState | null;
  result?: string;
  needs_acceptance?: number;
  child_attention?: number;
  deadline?: string;
  revision?: number;
  notes?: string;
  updated_at: number;
};

const pageSize = 300;
const categories = {
  all: "1",
  todo: "NOT closed AND state!='active'",
  active: "state='active'",
  closed: "closed",
  today: "NOT closed AND due_today",
} as const;

// Page on IDs first. In particular, SQLite must not materialize a large
// result, prompt or long note for each row just to sort the inbox.
export async function readBoard(db: HubDatabase, owner: string, view?: PanelView) {
  const terms = [
    ...new Set(
      view?.search?.normalize("NFKC").slice(0, 160).toLowerCase().trim().split(/\s+/).filter(Boolean) ?? [],
    ),
  ];
  const page = Number.isSafeInteger(view?.page) && view!.page! > 0 ? Math.min(view!.page!, 1_000_000) : 0;
  const filter =
    view?.filter && Object.hasOwn(categories, view.filter) ? (view.filter as keyof typeof categories) : "all";
  const source = view?.source && view.source !== "all" ? view.source : undefined;
  const bindings = [Date.now() - 86400000, owner, ...terms, owner, ...terms];
  // Free text is always a bound parameter. % and _ have no wildcard meaning.
  const search = (columns: string) => terms.map(() => ` AND instr(lower(${columns}),?)>0`).join("");
  const taskSearch = search(
    "t.title||' '||t.prompt||' '||COALESCE(t.result,'')||' '||COALESCE(t.bot_name,b.name,'')||' '||COALESCE(d.notes,'')",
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
    WHERE i.owner_id=? AND i.state NOT IN ('dismissed','managed')${inboxSearch}
    UNION ALL
    SELECT t.id,1,COALESCE(i.source,CASE WHEN t.handoff_json IS NULL THEN 'superagent' ELSE 'handoff' END),
      (t.state='cancelled' OR (t.state='completed' AND (t.acceptance_criteria IS NULL OR t.user_accepted_at IS NOT NULL))),
      CASE WHEN t.state IN ('draft','pending','paused') THEN 'queued'
           WHEN t.state IN ('awaiting_approval','waiting_input','needs_attention') THEN 'review'
           WHEN t.state='completed' THEN 'done'
           WHEN t.state IN ('failed','cancelled') THEN 'failed' ELSE 'active' END,
      t.updated_at,t.rowid,NULLIF(d.deadline,''),
      (t.state='completed' AND t.acceptance_criteria IS NOT NULL AND t.user_accepted_at IS NULL),
      (t.state IN ('planning','running','reviewing') AND EXISTS (
        SELECT 1 FROM sa_tasks c WHERE c.parent_id=t.id AND c.state IN ('awaiting_approval','waiting_input','needs_attention')
      ))
    FROM sa_tasks t
    LEFT JOIN task_plugin_items i ON i.owner_id=t.owner_id AND i.id=t.id AND i.state='managed'
    LEFT JOIN task_plugin_details d ON d.owner_id=t.owner_id AND d.task_id=t.id
    ${taskSearch ? "LEFT JOIN bots b ON b.id=t.target_bot_id" : ""}
    WHERE t.owner_id=? AND t.parent_id IS NULL${view ? "" : " AND i.id IS NOT NULL"}${taskSearch}
  ), matched AS (
    SELECT id,managed,source,closed,deadline,recent,sequence,needs_acceptance,child_attention,
      CASE WHEN child_attention OR needs_acceptance THEN 'review' ELSE state END AS state,
      (deadline=? OR (length(deadline)>10 AND deadline>=? AND deadline<?)) AS due_today
    FROM combined ${source ? "WHERE source=?" : ""}
  )`;
  bindings.push(view?.day ?? "", view?.start ?? "", view?.end ?? "");
  if (source) bindings.push(source);
  // Untimed dates are due at the end of the selected local day. Use the
  // client's offset for ordering across calendar and timed records.
  const start = Date.parse(view?.start ?? "");
  const midnight = Date.parse((view?.day ?? "") + "T00:00:00.000Z");
  const offset = Number.isFinite(start - midnight) ? start - midnight : 0;
  const keys = await db.all<{
    id: string;
    managed: number;
    state: Row["state"];
    child_attention: number;
    needs_acceptance: number;
  }>(
    candidates +
      ` SELECT id,managed,state,child_attention,needs_acceptance FROM matched
    WHERE ${categories[filter]} ORDER BY closed, (NOT closed AND deadline IS NULL),
      CASE WHEN NOT closed THEN julianday(deadline)+(CASE WHEN length(deadline)=10 THEN 1+(?-1)/86400000.0 ELSE 0 END) END,
      (state='active'),recent DESC,sequence DESC,id LIMIT ? OFFSET ?`,
    [...bindings, offset, pageSize + 1, page * pageSize],
  );
  const more = keys.length > pageSize;
  if (more) keys.pop();
  const counts =
    more || page || filter !== "all"
      ? await db.get<Record<string, number>>(
          candidates +
            " SELECT " +
            Object.entries(categories)
              .map(([key, expression]) => `COUNT(CASE WHEN ${expression} THEN 1 END) AS "${key}"`)
              .join(",") +
            " FROM matched",
          bindings,
        )
      : undefined;
  let focusOnly: string | undefined;
  if (
    view?.focus &&
    !page &&
    !terms.length &&
    !source &&
    filter === "all" &&
    more &&
    !keys.some((k) => k.id === view.focus)
  ) {
    const extra = await db.get<(typeof keys)[number]>(
      candidates + " SELECT id,managed,state,child_attention,needs_acceptance FROM matched WHERE id=?",
      [...bindings, view.focus],
    );
    if (extra) {
      keys.push(extra);
      focusOnly = extra.id;
    }
  }
  const inbox = keys.filter((k) => !k.managed).map((k) => k.id);
  const managed = keys.filter((k) => k.managed).map((k) => k.id);
  const params = (ids: string[]) => ids.map(() => "?").join(",");
  const metadata = view
    ? ",d.deadline,substr(d.notes,1,120) AS notes,length(d.notes)>120 AS more_notes,COALESCE(d.revision,0) AS revision"
    : "";
  const origin = view
    ? ",CASE WHEN i.source='chat' THEN i.scope END AS origin_conversation_id,CASE WHEN i.source='chat' THEN i.external_id END AS origin_message_id"
    : "";
  // Personal tasks can contain several pages of text. Keep the full strings
  // in the search expression, but only send previews to the unified list.
  const personalContent = view
    ? `substr(i.text,1,200) AS text,substr(i.criteria,1,80) AS criteria,substr(i.result,1,200) AS result,
       (length(i.text)>200 OR length(i.criteria)>80 OR length(COALESCE(i.result,''))>200) AS more_content`
    : "i.text,i.criteria,i.result";
  const rows: Row[] = [];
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
      COALESCE(t.bot_name,b.name) AS bot_name ${origin} ${view ? metadata : ",t.result,t.target_bot_id AS bot_id,t.conversation_id"}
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
  return { items, ...(view ? { unified: true, more, page, counts, focusOnly } : {}) };
}
