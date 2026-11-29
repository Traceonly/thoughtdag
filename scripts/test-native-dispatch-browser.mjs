import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { createNativeDispatchHost } from '../dsh/lib/native-dispatch-host.js';

const assets = resolve('dsh/dist-app');
const calls = [];
let plans = 0, ordinary = 0;
const parent = { id: 'fixture-parent' };
const run = createNativeDispatchHost({
  ctx: {
    llm: { async listModels() { return [{ id: 'deepseek-flash', inputModalities: ['text'] }]; }, async *stream() {
      plans++;
      yield { type: 'text-delta', text: JSON.stringify({ tasks: [
        { id: 'a', prompt: 'Analyze clarity', dependencies: [] },
        { id: 'b', prompt: 'Analyze coverage', dependencies: [] },
        { id: 's', prompt: 'Summarize findings', dependencies: ['a', 'b'] },
      ] }) };
    } },
    sessionController: { async modelCatalog() { return { default: { provider: 'deepseek-account', model: 'deepseek-flash' }, routableProviders: ['deepseek-account'], groups: [{ id: 'deepseek-account', models: [{ id: 'deepseek-flash' }] }] }; }, async create() { return { sessionId: parent.id }; } },
  },
  ownerOf: () => 'isolated-browser-fixture',
  readJson: async req => { let text = ''; for await (const chunk of req) text += chunk; return JSON.parse(text); },
  sendJson: (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); },
  resolveParent: async () => parent,
  agentPreset: 'fixture-text-only',
  getSubagents: () => ({ async startActivation(spec) {
    assert.deepEqual(spec.request.agentOptions, { provider: 'deepseek-account', model: 'deepseek-flash' });
    const result = Promise.withResolvers();
    calls.push({ spec, ...result });
    return { childId: spec.childId, messageId: `m-${calls.length}`, result: result.promise, dispose() {} };
  } }),
});
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const json = data => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(data)); };
  try {
    if (path === '/') { res.setHeader('content-type', 'text/html'); return res.end('<iframe src="/thoughtdag/" style="width:100%;height:95vh"></iframe>'); }
    if (path.startsWith('/thoughtdag/api/') && await run(req, res, path.slice('/thoughtdag/api'.length))) return;
    if (path === '/thoughtdag/api/models') return json({ default: 'fixture/flash', models: [{ id: 'fixture/flash', name: 'Fixture model' }] });
    if (path === '/thoughtdag/api/stream' && req.method === 'POST') {
      ordinary++;
      res.setHeader('content-type', 'text/event-stream');
      return res.end('data: {"text":"Ordinary answer"}\n\ndata: [DONE]\n\n');
    }
    if (path.startsWith('/thoughtdag/api/') || path.startsWith('/thoughtdag/agents/')) return json({ sessions: [], models: [], roots: [] });
    if (path.startsWith('/thoughtdag/')) {
      const file = resolve(assets, path.slice('/thoughtdag/'.length) || 'index.html');
      if (file.startsWith(assets + sep)) {
        const body = await readFile(file);
        const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[extname(file)];
        if (mime) res.setHeader('content-type', mime);
        return res.end(body);
      }
    }
    res.writeHead(404).end();
  } catch (error) { res.writeHead(500).end(String(error)); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.TD_BROWSER || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => localStorage.setItem('thoughtdag.tutorialDone', '1'));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const frame = page.frameLocator('iframe');
  const input = frame.locator('textarea:visible').first();
  await input.fill('Review this paragraph');
  await input.press('Enter');
  await frame.getByText('Ordinary answer', { exact: true }).first().waitFor();
  assert.equal(ordinary, 1);
  assert.equal(plans, 0);
  const dispatchPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await dispatchPage.addInitScript(() => localStorage.setItem('thoughtdag.tutorialDone', '1'));
  await dispatchPage.goto(`http://127.0.0.1:${server.address().port}/`);
  const dispatchFrame = dispatchPage.frameLocator('iframe');
  await dispatchFrame.locator('textarea:visible').first().fill('Review this paragraph');
  await dispatchFrame.getByRole('button', { name: /Prepare dispatch|准备任务分发/ }).click();
  assert.equal(plans, 0);
  assert.equal(ordinary, 1);
  assert.equal(await dispatchFrame.getByRole('button', { name: 'Ask with a team' }).count(), 0);
  await dispatchFrame.getByRole('button', { name: /Plan tasks|拆成任务/ }).first().click();
  const approval = dispatchFrame.getByRole('region', { name: /Task plan approval|任务计划确认/ });
  await approval.waitFor();
  assert.equal(plans, 1);
  assert.equal(calls.length, 0);
  await dispatchFrame.locator('.react-flow__controls-fitview').click();
  const stagedModels = dispatchFrame.locator('[data-dispatch-model]');
  await stagedModels.nth(2).waitFor({ state: 'attached' });
  assert.deepEqual(await stagedModels.allTextContents(), Array(3).fill('deepseek-account/deepseek-flash'));
  await approval.getByRole('button', { name: /Confirm dispatch|确认执行/ }).click();
  await dispatchFrame.getByText(/Tasks running|任务执行中/).waitFor();
  assert.equal(calls.length, 2);
  await dispatchFrame.locator('.react-flow__controls-fitview').click();
  const cards = dispatchFrame.locator('.react-flow__node[data-id^="dispatch:"]');
  await cards.nth(2).waitFor({ state: 'attached' });
  assert.equal(await cards.count(), 3);
  assert.equal(await dispatchFrame.locator('.react-flow__edge').count(), 4);
  const finish = (i, text) => calls[i].resolve({ stopReason: 'completed', output: [{ type: 'text', text }] });
  await dispatchPage.reload();
  await dispatchFrame.locator('.react-flow__controls-fitview').click();
  await dispatchFrame.getByText(/Tasks running|任务执行中/).waitFor({ timeout: 6000 }).catch(async error => {
    console.error('Reload text:', (await dispatchFrame.locator('body').innerText()).slice(0, 1500));
    throw error;
  });
  assert.equal(calls.length, 2);
  finish(0, 'First branch result');
  await cards.getByText('First branch result', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(calls.length, 2);
  finish(1, 'Second branch result');
  await cards.getByText('Second branch result', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(calls.length, 3);
  assert.match(calls[2].spec.request.prompt[0].text, /First branch result.*Second branch result/);
  const longResult = ['Consolidated result.', ...Array.from({ length: 12 }, (_, i) => `Finding ${i + 1} describes how the wording can be made clearer for a new reader.`), 'Full-text-only closing detail.'].join(' ');
  finish(2, longResult);
  const summary = dispatchFrame.locator('.react-flow__node[data-id^="dispatch:"][data-id$=":s"]');
  const viewport = dispatchFrame.locator('.react-flow__viewport');
  const zoom = () => viewport.evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  await dispatchFrame.getByText(/Tasks complete|任务已完成/).waitFor({ state: 'attached', timeout: 6000 }).catch(() => {});
  for (let i = 0; i < 10; i++) {
    const z = await zoom();
    if (z >= 0.4 && z <= 0.8) break;
    await dispatchFrame.locator(z > 0.8 ? '.react-flow__controls-zoomout' : '.react-flow__controls-zoomin').click();
    await viewport.evaluate(el => new Promise(resolve => {
      const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
      observer.observe(el, { attributes: true, attributeFilter: ['style'] });
      setTimeout(() => { observer.disconnect(); resolve(); }, 400);
    }));
  }
  await summary.locator('.map-node [data-zoom-text]').waitFor({ state: 'attached' });
  assert.equal(await summary.locator('.markdown-body').count(), 0);
  await summary.locator('.map-node .drag-handle').dblclick();
  await summary.locator('.markdown-body').getByText(/Full-text-only closing detail/).waitFor();
  assert.equal(ordinary, 1);
  console.log('Built canvas: ordinary submission, staged approval, native wires, reload and Flash fixture results passed.');
} finally {
  await browser?.close();
  server.close();
}
