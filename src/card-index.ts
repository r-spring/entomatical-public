import { lazy } from "./util";

/** F181: typed bridge to the Done-card index in tools/board.js. */
export interface CardRow {
  id: string; title: string; prompt: string; outcome: "merged" | "done" | "discarded" | "handoff"; doneAt: string;
  provider?: string; commit?: string; files: string[]; ids: string[]; last?: string; src?: string;
  kind?: "card" | "handoff"; path?: string;
}
export interface CardHit { row: CardRow; score: number; words: string[]; ids: string[]; files: string[] }
export interface RebuildCounts { cards: number; fromEvents: number; fromGit: number; noFiles: number; kept: number }

interface CardIndexApi {
  indexFile(dir: string): string;
  backfillReady(dir: string): boolean;
  indexWords(text: string): string[];
  refsIn(text: string): string[];
  cardRow(task: object, facts?: { commit?: string; files?: string[]; last?: string; doneAt?: string; src?: string }): CardRow;
  readIndex(dir: string): CardRow[];
  indexCard(dir: string, task: object, rec?: { commit?: string; files?: string[]; last?: string; events?: string }): CardRow;
  searchCards(rows: CardRow[], query: string, opts?: { n?: number; near?: number; lengthWeight?: number; floor?: number; files?: string[]; exclude?: string }): CardHit[];
  rebuildIndex(repo: string, dir: string, opts?: { tasks?: object[]; pause?: () => Promise<void> }): Promise<RebuildCounts>;
  handoffRows(repo: string): CardRow[];
}

export const cardIndex = lazy(() => require("../tools/board.js") as CardIndexApi);
