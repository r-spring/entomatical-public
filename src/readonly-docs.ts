import * as vscode from "vscode";

/** In-memory read-only text documents (newest 50 / 32 MiB kept) so closing helper/diff tabs never prompts to save. */
const READONLY_SCHEME = "entomatical-text";
const MAX_DOCS = 50, MAX_BYTES = 32 * 1024 * 1024;

class ReadonlyDocs implements vscode.Disposable {
  private readonly texts = new Map<string, string>();
  private totalBytes = 0;
  private next = 0;
  private readonly registrations: vscode.Disposable[] = [];

  private deleteId(id: string) {
    const existing = this.texts.get(id);
    if (existing === undefined) return;
    this.texts.delete(id);
    this.totalBytes = Math.max(0, this.totalBytes - existing.length * 2);
  }

  private evict(keepId: string) {
    if (this.texts.size <= MAX_DOCS && this.totalBytes <= MAX_BYTES) return;
    const open = new Set<string>();
    for (const doc of vscode.workspace?.textDocuments ?? []) {
      if (doc.uri?.scheme === READONLY_SCHEME && doc.uri.query) open.add(doc.uri.query);
    }
    for (const skipOpen of [true, false]) {
      for (const id of [...this.texts.keys()]) {
        if (this.texts.size <= MAX_DOCS && this.totalBytes <= MAX_BYTES) return;
        if (id === keepId || (skipOpen && open.has(id))) continue;
        this.deleteId(id);
      }
    }
  }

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
        if (this.registrations.length === 0) { this.texts.clear(); this.totalBytes = 0; }
      },
    };
    this.registrations.push(sub);
    return sub;
  }

  uri(name: string, text: string): vscode.Uri {
    const id = String(++this.next);
    this.texts.set(id, text);
    this.totalBytes += text.length * 2;
    this.evict(id);
    return vscode.Uri.from({ scheme: READONLY_SCHEME, path: `/${name.replace(/[\\/?#]/g, "-")}`, query: id });
  }

  text(uri: vscode.Uri): string | undefined { return this.texts.get(uri.query); }

  dispose() {
    for (const sub of this.registrations.splice(0)) sub.dispose();
    this.texts.clear();
    this.totalBytes = 0;
  }
}

const defaultDocs = new ReadonlyDocs();
export const registerReadOnlyDocs = (): vscode.Disposable => defaultDocs.register();
export const readOnlyUri = (name: string, text: string): vscode.Uri => defaultDocs.uri(name, text);
export const readOnlyText = (uri: vscode.Uri) => defaultDocs.text(uri);

export async function showReadOnly(name: string, text: string) {
  const doc = await vscode.workspace.openTextDocument(readOnlyUri(name, text));
  await vscode.window.showTextDocument(doc, { preview: false });
}
