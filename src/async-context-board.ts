import { samePath } from "./workspace";

export function sameOptPath(a: string | undefined, b: string | undefined): boolean {
  return !a || !b ? a === b : samePath(a, b);
}

/** Shared refresh-generation, repo/error state, reset, and viewState base for GithubBoard and PrBoard. */
export abstract class AsyncContextBoard<TRepo extends object, TErrorKind extends string = string> {
  protected readonly onChange: () => void;
  protected available = false;
  protected repo: TRepo | undefined;
  protected error: string | undefined;
  protected errorKind: TErrorKind | undefined;
  protected loading = false;
  protected search = "";
  protected refreshGen = 0;
  protected cwd: string | undefined;

  constructor(onChange?: () => void) {
    this.onChange = onChange ?? (() => undefined);
  }

  protected clearItems(): void {}
  protected onResetExtra(): void {}

  protected clearRepoState(): void {
    this.available = false;
    this.repo = undefined;
    this.clearItems();
    this.error = undefined;
    this.errorKind = undefined;
  }

  protected beginRefresh(cwd: string, search?: string): { gen: number; targetCwd: string; switched: boolean } {
    const targetCwd = cwd?.trim() ?? "";
    const gen = ++this.refreshGen;
    const switched = !sameOptPath(this.cwd, targetCwd || undefined);
    this.cwd = targetCwd || undefined;
    if (search !== undefined) this.search = search.trim();
    if (switched) this.clearRepoState();
    return { gen, targetCwd, switched };
  }

  protected isCurrent(gen: number): boolean {
    return gen === this.refreshGen;
  }

  protected setErrorState(
    gen: number,
    available: boolean,
    repo: TRepo | undefined,
    error: string | undefined,
    errorKind: TErrorKind | undefined,
  ): boolean {
    if (!this.isCurrent(gen)) return false;
    this.available = available;
    this.repo = available ? repo : undefined;
    this.clearItems();
    this.error = error;
    this.errorKind = errorKind;
    this.loading = false;
    this.onChange();
    return true;
  }

  protected baseViewState() {
    return {
      available: this.available,
      ...(this.repo ? { repo: { ...this.repo } } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(this.errorKind ? { errorKind: this.errorKind } : {}),
      loading: this.loading,
      search: this.search,
      refreshGen: this.refreshGen,
      ...(this.cwd ? { cwd: this.cwd } : {}),
    };
  }

  /** Resets board state and invalidates any in-flight refresh. */
  reset(): void {
    this.refreshGen++;
    this.clearRepoState();
    this.loading = false;
    this.search = "";
    this.cwd = undefined;
    this.onResetExtra();
    this.onChange();
  }
}

export const CONTEXT_REFRESH_MS = 5 * 60_000;

/** Shared generation-guarded snapshot cache for VS Code context providers (Asana, Obsidian). */
export class ContextSnapshotStore<TSnap> {
  generation = 0;
  sinceGen = 0;
  lastKey: string | undefined;
  snapshot: TSnap | undefined;
  snapKey: string | undefined;
  lastRefreshAt = 0;
  hasBoard = false;

  begin(key: string | undefined): number {
    const id = ++this.generation;
    if (key !== this.lastKey) { this.lastKey = key; this.sinceGen = id; }
    this.lastRefreshAt = Date.now();
    return id;
  }

  get(currentKey: string | undefined): TSnap | undefined {
    return this.snapshot && currentKey && this.snapKey === currentKey ? this.snapshot : undefined;
  }

  set(key: string | undefined, snap: TSnap | undefined): void {
    this.snapKey = snap ? key : undefined;
    this.snapshot = snap;
  }

  isCurrent(gen: number, key: string | undefined, currentKey: string | undefined): boolean {
    return gen === this.generation && key === currentKey;
  }

  isLive(gen: number, key: string | undefined, currentKey: string | undefined): boolean {
    return key === currentKey && gen >= this.sinceGen && gen <= this.generation;
  }

  isStale(active: boolean, hasKey: boolean): boolean {
    return this.hasBoard && active && hasKey && (!this.lastRefreshAt || Date.now() - this.lastRefreshAt >= CONTEXT_REFRESH_MS);
  }

  reset(): void {
    this.snapshot = undefined;
    this.snapKey = undefined;
    this.lastRefreshAt = 0;
    this.hasBoard = false;
    this.sinceGen = ++this.generation;
    this.lastKey = undefined;
  }
}
