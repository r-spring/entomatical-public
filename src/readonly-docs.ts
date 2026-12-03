import * as vscode from "vscode";

/**
 * Read-only documents for text Entomatical shows in an editor: a helper's result or input (Open in editor) and both sides of Show changes.
 * Untitled documents opened with that text were editable and asked to be saved on close (item 10 of session 3482f4's second review).
 * A content provider's documents are read-only. The text lives in memory only, newest 50 kept.
 */
export const READONLY_SCHEME = "entomatical-text";
const MAX_DOCS = 50;
const MAX_BYTES = 32 * 1024 * 1024; // 32 MiB of retained UTF-16 code units

export class ReadonlyDocs implements vscode.Disposable {
  private readonly texts = new Map<string, string>();
  private totalBytes = 0;
  private next = 0;
  private readonly registrations: vscode.Disposable[] = [];

  private byteSize(text: string): number {
    return text.length * 2;
  }

  private deleteId(id: string) {
    const existing = this.texts.get(id);
    if (existing === undefined) return;
    this.texts.delete(id);
    this.totalBytes = Math.max(0, this.totalBytes - this.byteSize(existing));
  }

  private openIds(): Set<string> {
    const open = new Set<string>();
    for (const doc of vscode.workspace?.textDocuments ?? []) {
      if (doc.uri?.scheme === READONLY_SCHEME && doc.uri.query) open.add(doc.uri.query);
    }
    return open;
  }

  private evict(keepId: string) {
    if (this.texts.size <= MAX_DOCS && this.totalBytes <= MAX_BYTES) return;
    const open = this.openIds();
    // Prefer evicting closed documents first so still-open tabs are not blanked.
    for (const id of [...this.texts.keys()]) {
      if (this.texts.size <= MAX_DOCS && this.totalBytes <= MAX_BYTES) return;
      if (id === keepId || open.has(id)) continue;
      this.deleteId(id);
    }
    // If still above limits, evict oldest remaining documents other than the just-created one.
    for (const id of [...this.texts.keys()]) {
      if (this.texts.size <= MAX_DOCS && this.totalBytes <= MAX_BYTES) return;
      if (id === keepId) continue;
      this.deleteId(id);
    }
  }

  /** Each URI names its own text, which never changes, so the provider needs no change event. */
  register(): vscode.Disposable {
    const provider = vscode.workspace.registerTextDocumentContentProvider(READONLY_SCHEME, {
      provideTextDocumentContent: (uri) => this.texts.get(uri.query) ?? "",
    });
    const onClose = vscode.workspace?.onDidCloseTextDocument?.((doc) => {
      if (doc.uri?.scheme === READONLY_SCHEME && doc.uri.query) this.deleteId(doc.uri.query);
    });
    let disposed = false;
    const sub: vscode.Disposable = {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        provider.dispose();
        onClose?.dispose();
        const idx = this.registrations.indexOf(sub);
        if (idx >= 0) this.registrations.splice(idx, 1);
        if (this.registrations.length === 0) {
          this.texts.clear();
          this.totalBytes = 0;
        }
      },
    };
    this.registrations.push(sub);
    return sub;
  }

  uri(name: string, text: string): vscode.Uri {
    const id = String(++this.next);
    this.texts.set(id, text);
    this.totalBytes += this.byteSize(text);
    this.evict(id);
    return vscode.Uri.from({ scheme: READONLY_SCHEME, path: `/${name.replace(/[\\/?#]/g, "-")}`, query: id });
  }

  text(uri: vscode.Uri): string | undefined {
    return this.texts.get(uri.query);
  }

  dispose() {
    for (const sub of this.registrations.splice(0)) sub.dispose();
    this.texts.clear();
    this.totalBytes = 0;
  }
}

const defaultDocs = new ReadonlyDocs();

/** Each URI names its own text, which never changes, so the provider needs no change event. */
export function registerReadOnlyDocs(): vscode.Disposable {
  return defaultDocs.register();
}

/** A read-only document's URI for this text; name is the tab title (an extension picks the language: .md for Markdown). */
export function readOnlyUri(name: string, text: string): vscode.Uri {
  return defaultDocs.uri(name, text);
}

/** The text behind a read-only URI (what the provider serves). */
export const readOnlyText = (uri: vscode.Uri) => defaultDocs.text(uri);

export function disposeReadOnlyDocs() {
  defaultDocs.dispose();
}

export async function showReadOnly(name: string, text: string) {
  const doc = await vscode.workspace.openTextDocument(readOnlyUri(name, text));
  await vscode.window.showTextDocument(doc, { preview: false });
}
