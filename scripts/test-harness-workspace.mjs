#!/usr/bin/env node
// A Harness Agent question that starts a fresh session (#85). The harness
// files a session under a workspace only when it is created with that
// workspace's id; a bare cwd leaves it ungrouped. The plugin
// (dsh/lib/index.js) is mounted on a stand-in host with a workspace registry,
// and each question records the request it sent to session.create:
//   - the workspace's own folder, a symlink to it and a trailing slash all
//     create by the workspace's id (the host stores workspace paths through
//     realpath)
//   - a subfolder, a folder no workspace has and a folder that does not
//     exist create by the folder, as before
//   - no folder sends nothing, and a host without the registry gets the
//     folder
//
// Run: node scripts/test-harness-workspace.mjs
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0, failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'td-ws-')));
const ws = join(tmp, 'project');
const other = join(tmp, 'elsewhere');
mkdirSync(join(ws, 'src'), { recursive: true });
mkdirSync(other);
const canonicalWorkspace = await import('node:fs/promises').then(fs => fs.realpath(ws));
symlinkSync(ws, join(tmp, 'link'), process.platform === 'win32' ? 'junction' : 'dir');

// the stand-in host: a registry with one workspace, and a session controller
// that records each create request and stops the turn there
const creates = [];
const runA = '78c2ae77-a81e-481e-aea3-590ddfa628d4';
const runB = '899087e4-7111-4379-baf1-159b40b78f60';
const resultEvents = (run, text) => [
  { type: 'turn/start', data: { turn: 1 } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `ThoughtDAG collaboration run: ${run}\nStage the plan.` }] } },
  { type: 'turn/end', data: { turn: 1 } },
  { type: 'turn/start', data: { turn: 2 } },
  { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: `<thoughtdag-result run="${run}">${text}</thoughtdag-result>` }] } } },
  { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
];
const sessions = new Map([
  ['mock-lead-a', { snapshotEvents: () => resultEvents(runA, 'Answer A') }],
  ['mock-lead-b', { snapshotEvents: () => resultEvents(runB, 'Answer B') }],
]);
let apiHandler = null;
let dropRegistry = null;
const noop = () => {};
const ctx = {
  effect: (fn) => fn(),
  on: noop,
  inject: (deps, fn) => {
    if (deps[0] !== 'workspaceRegistry') return;
    const registry = { list: () => [{ id: 'workspace-1', path: canonicalWorkspace }] };
    fn({ workspaceRegistry: registry, effect: (f) => { dropRegistry = f(); } });
  },
  logger: { info: noop, warn: noop, error: noop, debug: noop },
  webServer: { register: ({ path, handler }) => { if (path.endsWith('/api')) apiHandler = handler; return noop; } },
  sessions,
  llm: { stream: async function* () { yield { type: 'text-delta', text: 'Host credential route' }; } },
  sessionController: {
    modelCatalog: async () => ({ groups: [{ id: 'fixture', models: [{ id: 'flash' }] }], default: { provider: 'fixture', model: 'flash' } }),
    create: async (req) => { creates.push(req); throw new Error('stand-in host: stop after create'); },
  },
};
const plugin = await import(pathToFileURL(join(ROOT, 'dsh', 'lib', 'index.js')).href);
await plugin.apply(ctx, { whyTools: false, whyPrompt: false });
const host = createServer((req, res) => apiHandler(req, res));
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${host.address().port}/thoughtdag/api/claude`;

/** The create request one question sends, for a canvas folder (or none). */
async function createFor(cwd) {
  creates.length = 0;
  await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'harness/agent', messages: [{ role: 'user', content: 'hello' }], ...(cwd !== undefined ? { harness: { cwd } } : {}) }),
  }).then((r) => r.text());
  return creates.length === 1 ? creates[0] : { calls: creates.length };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  console.log('A fresh Harness Agent session, by folder');
  let r = await createFor(ws);
  ok("the workspace's folder: created by the workspace's id", same(r, { workspaceId: 'workspace-1' }), JSON.stringify(r));
  r = await createFor(join(tmp, 'link'));
  ok('a symlink to it: the same workspace', same(r, { workspaceId: 'workspace-1' }), JSON.stringify(r));
  r = await createFor(ws + '/');
  ok('a trailing slash: the same workspace', same(r, { workspaceId: 'workspace-1' }), JSON.stringify(r));
  r = await createFor(join(ws, 'src'));
  ok('a subfolder: created by the folder', same(r, { cwd: join(ws, 'src') }), JSON.stringify(r));
  r = await createFor(other);
  ok('a folder no workspace has: created by the folder', same(r, { cwd: other }), JSON.stringify(r));
  r = await createFor(join(tmp, 'gone'));
  ok('a folder that does not exist: created by the folder, for the host to report', same(r, { cwd: join(tmp, 'gone') }), JSON.stringify(r));
  r = await createFor(undefined);
  ok('no folder: nothing sent', same(r, {}), JSON.stringify(r));
  const stream = url.replace(/claude$/, 'stream');
  const request = (model, collaboration) => fetch(stream, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Collaborate' }], harness: { collaboration, session: 'old-lead', forkSession: 'old-parent', forkAnchor: 'turn-1', cwd: ws } }),
  });
  creates.length = 0;
  await Promise.all([request('harness/agent', true), request('harness/agent', true)].map(p => p.then(r => r.text())));
  ok('two collab requests create separate sessions without using the supplied session or fork', creates.length === 2 && creates.every(r => same(r, { workspaceId: 'workspace-1' })), JSON.stringify(creates));
  const fixtureUpstream = createServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid API key (fixture)' } }));
  });
  await new Promise(resolve => fixtureUpstream.listen(0, '127.0.0.1', resolve));
  try {
    const providers = [{ baseURL: `http://127.0.0.1:${fixtureUpstream.address().port}`, apiKey: 'dummy', models: ['fixture/flash', 'custom-only'] }];
    const ordinary = model => fetch(stream, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, providers, messages: [{ role: 'user', content: 'Hello' }] }),
    }).then(r => r.text());
    ok('a catalog model uses host credentials despite a same-id custom provider', (await ordinary('fixture/flash')).includes('Host credential route'));
    ok('a custom-only model preserves its authentication error', (await ordinary('custom-only')).includes('Invalid API key (fixture)'));
  } finally { fixtureUpstream.close(); }
  const wrongLane = await request('other/model', true);
  await wrongLane.text();
  ok('collaboration is rejected before dispatch on a non-Harness lane', wrongLane.status === 400 && creates.length === 2);
  const resultFor = (session, run) => fetch(url.replace(/claude$/, `sessions/${session}/collaboration-result?run=${run}`));
  const [a, b, mismatch, invalid] = await Promise.all([
    resultFor('mock-lead-a', runA), resultFor('mock-lead-b', runB),
    resultFor('mock-lead-a', runB), resultFor('mock-lead-a', 'invalid'),
  ]);
  ok('real plugin route returns the respective summaries for two Lead sessions', (await a.json()).result === 'Answer A' && (await b.json()).result === 'Answer B');
  ok('a valid run from another session does not expose its summary', (await mismatch.json()).result === null);
  ok('malformed run is rejected', invalid.status === 400);
  await invalid.text();
  dropRegistry?.();
  r = await createFor(ws);
  ok('a host without the registry: created by the folder', same(r, { cwd: ws }), JSON.stringify(r));
} finally {
  host.close();
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
