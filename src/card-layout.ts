/** F197: column card order (`entomatical.cards.order.*`) and workspace card/lane/drawer/composer layout. */
const COLUMNS = { queued: "queued", running: "running", review: "review", "needs-input": "needsYou", done: "done" } as const;
const ORDERS = ["waiting", "updated", "newest", "oldest"];

export function cardOrder(read: (key: string) => unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(COLUMNS)
    .map(([status, name]) => [status, read(`cards.order.${name}`)] as const)
    .filter((row): row is readonly [string, string] => typeof row[1] === "string" && ORDERS.includes(row[1])));
}

export interface CardLayout {
  order: Record<string, { by: string; ids: [string, string][] }>;
  heights: Record<string, number>;
  lanes: Record<string, number>;
  drawer?: number;
  composer?: { w?: number; h?: number };
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const within = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);
const keep = <T>(rows: Record<string, unknown>, value: (key: string, v: unknown) => T | undefined): Record<string, T> =>
  Object.fromEntries(Object.entries(rows).flatMap(([key, v]) => { const kept = value(key, v); return kept === undefined ? [] : [[key, kept] as const]; }));

export function changeCardLayout(was: unknown, change: unknown, known: (id: string) => boolean): CardLayout {
  const old = record(was), next = record(change);
  const rows = (part: string) => ({ ...record(old[part]), ...record(next[part]) });
  const drawer = within("drawer" in next ? next.drawer : old.drawer, 200, 4000);
  const cmpRaw = "composer" in next ? (next.composer === null ? {} : { ...record(old.composer), ...record(next.composer) }) : record(old.composer);
  const cmpW = within(cmpRaw.w, 200, 4000), cmpH = within(cmpRaw.h, 160, 4000);
  const composer = cmpW !== undefined || cmpH !== undefined ? { ...(cmpW === undefined ? {} : { w: cmpW }), ...(cmpH === undefined ? {} : { h: cmpH }) } : undefined;
  return {
    order: keep(rows("order"), (status, v) => {
      const { by, ids } = record(v);
      if (!Object.hasOwn(COLUMNS, status) || typeof by !== "string" || !ORDERS.includes(by) || !Array.isArray(ids)) return undefined;
      const list = ids.filter((row): row is [string, string] => Array.isArray(row) && row.length === 2 && row.every((x) => typeof x === "string") && known(row[0]));
      return list.length ? { by, ids: list } : undefined;
    }),
    heights: keep(rows("heights"), (id, v) => (known(id) ? within(v, 30, 4000) : undefined)),
    lanes: keep(rows("lanes"), (status, v) => (Object.hasOwn(COLUMNS, status) ? within(v, 0.01, 100) : undefined)),
    ...(drawer === undefined ? {} : { drawer }),
    ...(composer === undefined ? {} : { composer }),
  };
}
