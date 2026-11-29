import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeDispatchHost } from '../dsh/lib/native-dispatch-host.js';

const plan = { tasks: [
  { id: 'a', prompt: 'Review clarity', dependencies: [], modelId: 'deepseek-account/deepseek-pro' },
  { id: 'b', prompt: 'Review coverage', dependencies: [] },
  { id: 'summary', prompt: 'Synthesize', dependencies: ['a', 'b'] },
] };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('host stages a model-generated DAG without launching children, then forecasts no work on refresh', async () => {
  const parent = { id: 'fixture-parent' };
  const calls = [];
  let parentCreates = 0;
  const handle = createNativeDispatchHost({
    ctx: {
      llm: { async listModels() { return [{ id: 'deepseek-flash', inputModalities: ['text'] }, { id: 'deepseek-pro', contextWindow: 65536 }]; }, async *stream(request) {
        assert.equal(request.provider, 'deepseek-account');
        assert.equal(request.model, 'deepseek-flash');
        assert.equal(request.messages[0].content[0].text, 'Review the document');
        assert.equal(request.tools, undefined);
        assert.match(request.system, /65536/);
        yield { type: 'text-delta', text: JSON.stringify(plan) };
      } },
      sessionController: { async modelCatalog() { return { default: { provider: 'deepseek-account', model: 'deepseek-flash' }, routableProviders: ['deepseek-account'], groups: [{ id: 'deepseek-account', models: [{ id: 'deepseek-flash' }, { id: 'deepseek-pro' }] }] }; }, async create() { parentCreates++; return { sessionId: parent.id }; } },
    },
    ownerOf: req => req.fixtureIdentity,
    readJson: async req => req.body,
    sendJson: (res, status, body) => Object.assign(res, { status, body }),
    resolveParent: async id => { assert.equal(id, parent.id); return parent; },
    agentPreset: 'fixture-text-only',
    getSubagents: () => ({ async startActivation(spec) {
      assert.equal(spec.request.parent, parent);
      const payload = JSON.parse(spec.request.prompt[0].text.slice(spec.request.prompt[0].text.indexOf('\n') + 1));
      assert.equal(payload.goal, 'Review the document');
      assert.equal(spec.request.agentPreset, 'fixture-text-only');
      assert.deepEqual(spec.request.agentOptions, { provider: 'deepseek-account', model: calls.length === 0 ? 'deepseek-pro' : 'deepseek-flash' });
      const completion = Promise.withResolvers();
      calls.push({ spec, ...completion });
      return { childId: spec.childId, messageId: `msg-${calls.length}`, result: completion.promise, dispose() {} };
    } }),
  });
  const base = '/native-dispatch';
  async function request(method, path, body) {
    const res = { setHeader() {} };
    assert.equal(await handle({ method, fixtureIdentity: 'owner-a', body }, res, path), true);
    return res;
  }
  const stage = await request('POST', base, { goal: 'Review the document' });
  assert.equal(stage.status, 201);
  const path = `${base}/${stage.body.id}`;
  assert.deepEqual((await request('GET', path)).body, stage.body);
  assert.equal(parentCreates, 0);
  assert.equal(calls.length, 0);
  await request('POST', `${path}/confirm`);
  await tick();
  assert.equal(parentCreates, 1);
  assert.equal(calls.length, 2);
  const finish = (i, text) => calls[i].resolve({ stopReason: 'completed', output: [{ type: 'text', text }] });
  finish(0, 'Clear');
  await tick();
  assert.equal(calls.length, 2);
  finish(1, 'Complete');
  await tick();
  assert.equal(calls.length, 3);
  assert.match(calls[2].spec.request.prompt[0].text, /Clear.*Complete/);
  finish(2, 'Final review');
  await tick();
  const result = (await request('GET', path)).body;
  assert.equal(result.phase, 'completed');
  assert.equal(result.tasks.find(t => t.id === 'summary').output, 'Final review');
  assert.equal(new Set(result.tasks.map(t => t.childId)).size, 3);
});
