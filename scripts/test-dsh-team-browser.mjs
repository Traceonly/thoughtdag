import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';

const assets = resolve('dsh/dist-app');
let running = false;
const launches = [];
const nodeRequests = [];
let nodeDelivered = false;
const resultRequests = [];
const runId = '92aa2635-5ae1-492e-a34e-90a93b543427';
const server = createServer(async (req, res) => {
  const { pathname: path, searchParams } = new URL(req.url, 'http://localhost');
  const json = (value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  if (path === '/') {
    res.setHeader('content-type', 'text/html');
    return res.end(`<iframe src="/thoughtdag/" style="width:100%;height:95vh"></iframe><script>
      const frame = document.querySelector('iframe');
      window.active = 'lead-a'; window.opened = [];
      const send = (type, extra) => frame.contentWindow.postMessage({source:'dsh-thoughtdag',type,...extra}, location.origin);
      window.receive = () => send('td:current-session', {session:{id:window.active,title:'Fixture',cwd:null}});
      addEventListener('message', (e) => {
        if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
        const d = e.data;
        if (d.type === 'td:request-current' || d.type === 'td:team-current') window.receive();
        if (d.type === 'td:team-children') send('td:team-children-result', {parentSessionId:d.parentSessionId,requestId:d.requestId,addresses:[{parentSessionId:'lead-a',childSessionId:'child-a'}]});
        if (d.type === 'td:team-open') window.opened.push([d.parentSessionId,d.childSessionId]);
      });
    </script>`);
  }
  if (path === '/plugins/dsh-agent-teams/state') {
    const captainSessionId = searchParams.get('session');
    const tasks = [
      { id: 't1', subject: '画布调查', state: 'completed', assignee: 'Fixture Flash', dependencies: [] },
      { id: 't2', subject: '运行时调查', state: 'completed', assignee: 'Fixture Flash', dependencies: [] },
      { id: 't4', subject: '交叉验证', state: 'blocked', assignee: 'Fixture Flash', dependencies: ['t1', 't2'] },
    ];
    if (captainSessionId === 'node-lead' && nodeRequests.length) return json({ teams: [{ teamId: 'node-team', captainSessionId, phase: nodeDelivered ? 'running' : 'staged', members: [], tasks, delivery: { ok: nodeDelivered } }] });
    return json({ teams: captainSessionId === 'lead-a' && launches.length ? [{ teamId: 'team', captainSessionId, phase: running ? 'running' : 'staged', members: [{ id: running ? 'child-a' : '', name: 'Fixture Flash', activity: 'working' }], tasks }] : [] });
  }
  if (path === '/thoughtdag/api/sessions/lead-a/followup' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    launches.push(JSON.parse(body));
    return json({ accepted: true });
  }
  if (path === '/thoughtdag/api/sessions/node-lead/collaboration-result') {
    resultRequests.push(searchParams.get('run'));
    return json({ result: searchParams.get('run') === runId ? 'Synthesized node answer' : null });
  }
  if (path === '/thoughtdag/api/models') return json({ default: 'fixture/flash', models: [{ id: 'fixture/flash', name: 'Mock plain model' }, { id: 'harness/agent/fixture/flash', name: 'Mock agent' }] });
  if (path === '/thoughtdag/api/stream' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    nodeRequests.push(JSON.parse(body));
    res.setHeader('content-type', 'text/event-stream');
    return res.end(`data: ${JSON.stringify({ harnessSession: 'node-lead', collaborationRun: runId })}\n\ndata: {"text":"Plan submitted for approval"}\n\ndata: [DONE]\n\n`);
  }
  if (path.startsWith('/thoughtdag/api/') || path.startsWith('/thoughtdag/agents/')) return json({ roots: [], sessions: [], models: [] });
  if (path.startsWith('/thoughtdag/')) {
    const file = resolve(assets, path.slice('/thoughtdag/'.length) || 'index.html');
    if (file.startsWith(assets + sep)) {
      try {
        const content = await readFile(file);
        const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[extname(file)];
        if (mime) res.setHeader('content-type', mime);
        return res.end(content);
      } catch { /* Not a bundled asset. */ }
    }
  }
  res.statusCode = 404; res.end();
});

await new Promise((done) => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.TD_BROWSER || undefined });
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('thoughtdag.tutorialDone', '1'));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: '团队', exact: true }).click();
  await frame.getByRole('textbox', { name: '团队任务' }).fill('Fixture review');
  await frame.getByRole('button', { name: '交给 Lead 拟定计划' }).click();
  await frame.getByText('Lead · 待审批').waitFor();
  assert.equal(launches.length, 1);
  assert.match(launches[0].text, /approval 为 required/);
  assert.equal(await frame.getByRole('button', { name: '定位团队关系图' }).count(), 0);
  await frame.getByRole('button', { name: '定位任务依赖图' }).click();
  const taskGraph = frame.locator('.react-flow__viewport').getByRole('region', { name: '任务依赖图' });
  await taskGraph.getByText('t4 · 交叉验证').waitFor();
  assert.deepEqual(await taskGraph.locator('[data-dependency]').evaluateAll(edges => edges.map(edge => edge.dataset.dependency)), ['t1:t4', 't2:t4']);
  await frame.getByRole('button', { name: '返回团队面板' }).click();
  running = true;
  await frame.getByRole('button', { name: '定位团队关系图' }).click();
  const member = frame.locator('.react-flow__viewport').getByRole('button', { name: 'Fixture Flash · 工作中' });
  await member.click();
  await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await page.evaluate(() => window.opened), [['lead-a', 'child-a']]);
  await page.reload();
  await frame.getByRole('button', { name: '团队', exact: true }).click();
  await frame.getByRole('button', { name: '定位团队关系图' }).click();
  await member.waitFor();
  assert.equal(launches.length, 1, 'reload restores existing team without submitting another request');
  await page.evaluate(() => { window.active = 'lead-b'; window.receive(); });
  await member.waitFor({ state: 'detached' });
  await frame.getByRole('button', { name: '团队', exact: true }).click();
  await frame.getByRole('textbox', { name: '团队任务' }).waitFor();
  await frame.getByRole('button', { name: '团队', exact: true }).click();
  const askTogether = frame.getByRole('button', { name: /协作提问|Ask with a team/ });
  assert.equal(await askTogether.isDisabled(), true, 'an empty question must not launch collaboration');
  await frame.locator('textarea:visible').fill('A question for collaboration');
  assert.equal(await askTogether.isEnabled(), true, 'entering a question enables collaboration');
  await askTogether.click();
  const collaboration = frame.locator('details').filter({ hasText: /节点协作|Node collaboration/ }).first();
  await collaboration.getByText(/待原生审批|Awaiting approval/).waitFor();
  assert.deepEqual(resultRequests, []);
  nodeDelivered = true;
  await collaboration.getByText(/汇总已就绪|Result ready/).waitFor();
  await collaboration.locator('summary').click();
  await collaboration.getByText('Synthesized node answer', { exact: true }).waitFor();
  assert.ok(resultRequests.length && resultRequests.every(id => id === runId));
  assert.equal(nodeRequests.length, 1);
  assert.equal(nodeRequests[0].harness.collaboration, true);
  assert.equal(nodeRequests[0].model, 'harness/agent/fixture/flash');
  assert.equal(nodeRequests[0].harness.session, undefined);
  assert.ok(nodeRequests[0].messages.some(m => m.content === 'A question for collaboration'));
  assert.equal(launches.length, 1, 'native submission does not use the old toolbar action');
  const ordinaryPage = await browser.newPage();
  await ordinaryPage.addInitScript(() => localStorage.setItem('thoughtdag.tutorialDone', '1'));
  await ordinaryPage.goto(`http://127.0.0.1:${server.address().port}/`);
  const ordinary = ordinaryPage.frameLocator('iframe').locator('textarea:visible');
  await ordinary.fill('An ordinary question');
  await ordinary.press('Enter');
  await ordinaryPage.frameLocator('iframe').getByText('Plan submitted for approval', { exact: true }).first().waitFor();
  assert.equal(nodeRequests.length, 2);
  assert.ok(nodeRequests[1].model === undefined || nodeRequests[1].model === 'fixture/flash');
  assert.notEqual(nodeRequests[1].harness?.collaboration, true, 'Enter must never activate team collaboration');
  assert.ok(nodeRequests[1].messages.some(m => m.content === 'An ordinary question'));
  assert.equal(await ordinaryPage.frameLocator('iframe').locator('summary').filter({ hasText: /节点协作|Node collaboration/ }).count(), 0);
  await ordinaryPage.close();
  console.log('Built ThoughtDAG: native team and ordinary submissions, scoped summary, task graph and navigation passed.');
} finally {
  await browser?.close();
  server.close();
}
