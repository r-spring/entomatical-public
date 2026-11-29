const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const browser = require('./compile-webview-cdp');
const { Cdp, waitFor } = browser;
// The board's speech settings moved to the extension's own settings (26 November 2026): the board keeps the Mic and its live text,
// and Sync models (F122), which sat in the speech panel, is in Accounts.
test('the board has no speech settings; the Mic still dictates into its box, and Sync models sits in Accounts', { timeout: 60_000 }, async (t) => {
 if (!browser.edgePath()) return t.skip('A browser is required for the board check');
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-board-'));
 const url = require('node:url').pathToFileURL(path.join(__dirname, 'compile-webview-harness.html')).href;
 let edge, page;
 try {
  edge = await browser.launchEdge(url, dir);
  const target = await waitFor(async () => (await browser.listTargets(edge.port)).find(p => p.type === 'page' && p.url.toLowerCase() === url.toLowerCase()), 'board page');
  page = await Cdp.connect(target.webSocketDebuggerUrl);
  await waitFor(() => page.evaluate('window.__ready === true'), 'board ready');
  await page.evaluate(`window.__host(${JSON.stringify({ tasks: [], live: [], own: [], accounts: ['acct'], dictation: 'Record speech' })}); true`);
  assert.deepEqual(await page.evaluate(`(() => ({ panel: !!document.querySelector('.speech-controls'), provider: !!document.querySelector('[aria-label="Dictation provider"]'),
   sync: !!document.querySelector('.accounts [aria-label="Provider to sync models for"]') }))()`), { panel: false, provider: false, sync: true });
  const text = await page.evaluate(`(() => { document.querySelector('.dictate button').click(); window.__host({ dictating: 'recording' }); window.__host({ dictatedLive: 'Hello' });
   const live = promptBox.value; window.__host({ dictated: 'Hello from dictation' }); window.__host({ dictating: false });
   return { live, final: promptBox.value, posted: window.__posted.filter(m => m.type === 'dictate').length }; })()`);
  assert.deepEqual(text, { live: 'Hello', final: 'Hello from dictation', posted: 1 });
 } finally {
  page?.close();
  if (edge) await edge.kill();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
 }
});
