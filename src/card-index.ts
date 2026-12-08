/**
 * F181: the typed door to the Done-card index (<board folder>/index/cards.jsonl). Its code is in tools/board.js, because the CLI the
 * board places for sessions is that one file with no node_modules: the board requires the same file, so `board.js search` and the
 * prompt buttons (src/prompt-buttons.ts) rank cards the same way. No model reads or writes the index.
 */

/** One card's line: what it was asked, what it changed and how it ended. src "backfill": rebuilt from an old card, so files and commit are a best reading. */
export interface CardRow {
  id: string; title: string; prompt: string; outcome: "merged" | "done" | "discarded"; doneAt: string;
  provider?: string; commit?: string; files: string[]; ids: string[]; last?: string; src?: string;
}
/** A related card: the words, ids and files it shares with the query. */
export interface CardHit { row: CardRow; score: number; words: string[]; ids: string[]; files: string[] }
export interface RebuildCounts { cards: number; fromEvents: number; fromGit: number; noFiles: number; kept: number }

interface CardIndexApi {
  indexFile(dir: string): string;
  indexWords(text: string): string[];
  refsIn(text: string): string[];
  cardRow(task: object, facts?: { commit?: string; files?: string[]; last?: string; doneAt?: string; src?: string }): CardRow;
  readIndex(dir: string): CardRow[];
  indexCard(dir: string, task: object, rec?: { commit?: string; files?: string[]; last?: string; events?: string }): CardRow;
  /**
   * near: the share of the best word score a card needs when only words match it (default 0.5). lengthWeight: how much a long text
   * is held back (default 0.75). floor: a word match worth less than this many of the board's rarest words is left out (default 0).
   */
  searchCards(rows: CardRow[], query: string, opts?: { n?: number; near?: number; lengthWeight?: number; floor?: number; files?: string[]; exclude?: string }): CardHit[];
  rebuildIndex(repo: string, dir: string, opts?: { tasks?: object[]; pause?: () => Promise<void> }): Promise<RebuildCounts>;
}

let api: CardIndexApi | undefined;
export const cardIndex = (): CardIndexApi => (api ??= require("../tools/board.js") as CardIndexApi);
