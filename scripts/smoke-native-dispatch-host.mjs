import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Run only against a separately configured, signed-in preview. This test
// creates real sessions, so it never defaults to any installed GUI address.
assert.equal(process.env.TD_REAL_DISPATCH_CONFIRM, 'yes', 'Explicitly opt in to creating real preview sessions');
assert.ok(process.env.TD_REAL_DISPATCH_PORT, 'Supply the independent preview port');
const port = Number(process.env.TD_REAL_DISPATCH_PORT);
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535 && port !== 43120, 'Supply a non-production preview port');
assert.ok(process.env.TD_REAL_DISPATCH_BROWSER_PROFILE, 'Supply a separate signed-in browser profile directory');
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launchPersistentContext(process.env.TD_REAL_DISPATCH_BROWSER_PROFILE, {
  executablePath: process.env.TD_BROWSER || undefined,
  viewport: { width: 1440, height: 1000 },
});
try {
  const page = browser.pages()[0] ?? await browser.newPage();
  await page.goto(`${base}/thoughtdag/`);
  const goal = 'Independently review the clarity and tone of this sentence, then synthesize the findings: “The library opens at nine.”';
  const path = '/thoughtdag/api/native-dispatch';
  const observe = (method, suffix) => page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.origin === base && r.request().method() === method && url.pathname === path + suffix;
  }, { timeout: 60_000 });
  await page.locator('textarea:visible').first().fill(goal);
  await page.getByRole('button', { name: /Prepare dispatch|准备任务分发/ }).click();
  const stagedResponse = observe('POST', '');
  await page.getByRole('button', { name: /Plan tasks|拆成任务/ }).click();
  const stagedHttp = await stagedResponse;
  assert.equal(stagedHttp.status(), 201, 'Check preview authentication, planner route and plugin setup');
  const staged = await stagedHttp.json();
  assert.equal(staged.phase, 'staged');
  assert.ok(staged.tasks.every(task => !task.childId && task.status === 'pending'));
  const branches = staged.tasks.filter(task => !task.dependencies.length);
  assert.ok(branches.length >= 2, 'Plan must contain at least two independent branches for this smoke case');
  const confirmedResponse = observe('POST', `/${staged.id}/confirm`);
  await page.getByRole('button', { name: /Confirm dispatch|确认执行/ }).click();
  assert.equal((await confirmedResponse).status(), 200);
  await page.reload();
  const deadline = Date.now() + 360_000;
  let result;
  while (Date.now() < deadline) {
    const response = await browser.request.get(`${base}${path}/${staged.id}`, { timeout: 10_000 });
    assert.equal(response.status(), 200);
    result = await response.json();
    if (result.phase === 'completed' || result.phase === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  assert.ok(result, 'No run snapshot received');
  assert.equal(result.phase, 'completed', JSON.stringify(result.tasks.map(({ id, status }) => ({ id, status }))));
  const taskIds = result.tasks.map(t => t.childId);
  assert.ok(result.tasks.every(t => t.childId && t.messageId && t.output?.trim()));
  assert.equal(new Set(taskIds).size, result.tasks.length);
  await page.locator('.react-flow__controls-fitview').click();
  await page.getByText(/Tasks complete|任务已完成/).waitFor();
  const cards = page.locator('.react-flow__node');
  for (const task of result.tasks) {
    const card = cards.and(page.locator(`[data-id=${JSON.stringify(`dispatch:${result.id}:${task.id}`)}]`));
    await card.waitFor({ state: 'attached' });
    await card.getByRole('status').filter({ hasText: '已完成' }).waitFor();
    const answer = card.locator('.markdown-body:not(.question-md)').first();
    await answer.waitFor();
    assert.ok((await answer.innerText()).trim(), `Missing rendered result for ${task.id}`);
  }
  console.log(JSON.stringify({ runId: result.id, childIds: taskIds }));
} finally {
  await browser.close();
}
