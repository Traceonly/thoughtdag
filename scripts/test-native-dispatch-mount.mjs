import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { apply } from '../dsh/lib/index.js';

async function fixture(config) {
  let plans = 0;
  const routes = new Map();
  const guards = [];
  const ctx = {
    webServer: { register(route) { routes.set(route.path, route.handler); } },
    effect(build) { build(); },
    inject(services, callback) { if (services.every(id => id in this)) callback(this); },
    logger: { info() {}, error() {} },
    on() {},
    connection: { admit(req) { return req.fixturePeer ? { peer: req.fixturePeer } : { rejection: 401 }; } },
    tools: config.fixtureNoGuard ? {} : { guard(fn) { guards.push(fn); return () => {}; } },
    subagents: {}, agentPresets: {}, sessionController: { async modelCatalog() { return { default: { provider: 'deepseek-account', model: 'deepseek-flash' }, routableProviders: ['deepseek-account'], groups: [{ id: 'deepseek-account', models: [{ id: 'deepseek-flash' }] }] }; },  },
    llm: { async listModels() { return [{ id: 'deepseek-flash', inputModalities: ['text'] }]; }, async *stream() {
      plans++;
      yield { type: 'text-delta', text: '{"tasks":[{"id":"a","prompt":"Review","dependencies":[]},{"id":"b","prompt":"Summarize","dependencies":["a"]}]}' };
    } },
  };
  await apply(ctx, { whyTools: false, whyPrompt: false, ...config });
  return { guards, get plans() { return plans; }, async request(method, suffix = '', opts = {}) {
    const req = Object.assign(Readable.from([Buffer.from(opts.body ?? '{"goal":"Review text"}')]), {
      method, url: `/thoughtdag/api/native-dispatch${suffix}`,
      headers: { host: opts.host ?? 'localhost', 'content-type': opts.type ?? 'application/json' },
      fixturePeer: opts.peer,
    });
    const res = { setHeader() {}, writeHead(code) { this.code = code; }, end(raw) { this.body = JSON.parse(raw); } };
    await routes.get('/thoughtdag/api')(req, res);
    return res;
  } };
}

test('the actual plugin route is opt-in and requires an admitted owner', async () => {
  const owner = { id: 'owner-a', principal: { kind: 'owner' } };
  assert.equal((await (await fixture({})).request('POST', '', { peer: owner })).code, 503);
  const f = await fixture({ nativeDispatchPreset: 'fixture-text-only' });
  const unguarded = await fixture({ nativeDispatchPreset: 'fixture-text-only', fixtureNoGuard: true });
  assert.equal((await unguarded.request('POST', '', { peer: owner })).code, 503);
  assert.equal(f.guards.length, 1);
  const guard = (origin, agentPreset) => f.guards[0]({ agent: { session: { header: { origin, agentPreset } } } });
  assert.equal(guard('subagent', 'fixture-text-only'), 'ThoughtDAG dispatch is text-only');
  assert.equal(guard(undefined, 'fixture-text-only'), undefined);
  assert.equal(guard('subagent', 'other-preset'), undefined);
  assert.equal((await f.request('POST')).code, 401);
  assert.equal((await f.request('POST', '', { peer: { id: 'guest', principal: { kind: 'guest' } } })).code, 401);
  assert.equal((await f.request('POST', '', { peer: owner, host: 'unknown.test' })).code, 403);
  assert.equal((await f.request('POST', '', { peer: owner, type: 'text/plain' })).code, 415);
  assert.equal(f.plans, 0);
  const run = await f.request('POST', '', { peer: owner });
  assert.equal(run.code, 201);
  assert.equal(f.plans, 1);
  const path = `/${run.body.id}`;
  assert.equal((await f.request('GET', path, { peer: { ...owner, id: 'owner-b' } })).code, 404);
  assert.equal((await f.request('POST', `${path}/confirm`, { peer: { ...owner, id: 'owner-b' } })).code, 404);
  assert.equal((await f.request('GET', path, { peer: owner })).body.phase, 'staged');
});
