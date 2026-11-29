import test from 'node:test';
import assert from 'node:assert/strict';
import { createDispatchHttp } from '../dsh/lib/native-dispatch-http.js';
import { createDispatchRuns } from '../dsh/lib/native-dispatch-runs.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('HTTP stage, refresh and confirmation keep run ownership and do not double-dispatch', async () => {
  let launches = 0;
  let plans = 0;
  const pending = Promise.withResolvers();
  const runs = createDispatchRuns({ makeExecutor: () => () => { launches++; return pending.promise; } });
  const handle = createDispatchHttp({
    runs, ownerOf: req => req.identity,
    readJson: async req => req.fixtureBody,
    sendJson: (res, status, body) => Object.assign(res, { status, body }),
    makePlan: async goal => { plans++; return [{ id: 'a', prompt: goal }]; },
  });
  async function request(method, path, identity, fixtureBody) {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } };
    assert.equal(await handle({ method, identity, fixtureBody }, res, path), true);
    return res;
  }
  const base = '/native-dispatch';
  assert.equal((await request('POST', base, null, { goal: 'Analyze', owner: 'a' })).status, 401);
  assert.equal((await request('POST', base, 'a', { goal: ' ' })).status, 400);
  assert.equal(plans, 0);
  const staged = await request('POST', base, 'a', { goal: ' Analyze ', owner: 'b' });
  assert.equal(staged.status, 201);
  assert.equal(staged.body.tasks[0].prompt, 'Analyze');
  const path = `${base}/${staged.body.id}`;
  const confirm = `${path}/confirm`;
  assert.equal((await request('GET', path, 'a')).headers['Cache-Control'], 'no-store');
  assert.equal((await request('GET', confirm, 'a')).status, 405);
  assert.equal((await request('GET', path, 'b')).status, 404);
  assert.equal((await request('POST', confirm, 'b')).status, 404);
  await tick();
  assert.equal(launches, 0);
  const requests = await Promise.all([request('POST', confirm, 'a'), request('POST', confirm, 'a')]);
  assert.ok(requests.every(r => r.body.phase === 'running'));
  await tick();
  assert.equal(launches, 1);
  assert.equal((await request('DELETE', path, 'a')).status, 409);
  pending.resolve({ output: 'Complete' });
  await tick();
  assert.equal((await request('GET', path, 'a')).body.tasks[0].output, 'Complete');
});
