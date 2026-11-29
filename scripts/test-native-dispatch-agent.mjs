import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlashExecutor } from '../dsh/lib/native-dispatch-agent.js';
import { stageDispatch } from '../dsh/lib/native-dispatch.js';

const parent = { id: 'live-parent' };
const plan = [
  { id: 'a', prompt: 'Analyze A' },
  { id: 'b', prompt: 'Analyze B' },
  { id: 'summary', prompt: 'Synthesize', dependencies: ['a', 'b'] },
];
const turn = () => new Promise(resolve => setImmediate(resolve));

test('confirmed DAG dispatches distinct Flash activations and forwards upstream answers', async () => {
  const calls = [];
  const bindings = [];
  const disposed = [];
  const execute = createFlashExecutor({ parent, agentPreset: 'fixture-read-only', onChild: e => bindings.push(e), subagents: {
    async startActivation(spec) {
      const pending = Promise.withResolvers();
      calls.push({ ...spec, ...pending });
      return { childId: spec.childId, messageId: `message-${calls.length}`, result: pending.promise, dispose: () => disposed.push(spec.childId) };
    },
  } });
  const run = stageDispatch(plan, execute);
  assert.equal(calls.length, 0);
  const done = run.confirm();
  await turn();
  assert.equal(calls.length, 2);
  const finish = text => ({ stopReason: 'completed', output: [{ type: 'text', text }] });
  calls[1].resolve(finish('B result'));
  await turn();
  assert.equal(calls.length, 2);
  calls[0].resolve(finish('A result'));
  await turn();
  assert.equal(calls.length, 3);
  assert.match(calls[2].request.prompt[0].text, /A result.*B result/);
  calls[2].resolve(finish('Final result'));
  assert.equal((await done)[2].output, 'Final result');
  assert.equal(new Set(calls.map(x => x.childId)).size, 3);
  assert.deepEqual(bindings.map(x => x.childId), calls.map(x => x.childId));
  assert.equal(disposed.length, 3);
  for (const call of calls) {
    assert.equal(call.provider, 'spawn');
    assert.equal(call.delivery, 'caller');
    assert.equal(call.request.parent, parent);
    assert.equal(call.request.agentPreset, 'fixture-read-only');
    assert.deepEqual(call.request.agentOptions, { provider: 'deepseek-account', model: 'deepseek-flash' });
  }
});

test('failed or misaddressed receipts are disposed and never publish partial output', async () => {
  for (const wrongId of [false, true]) {
    let disposed = false;
    const bindings = [];
    const execute = createFlashExecutor({ parent, agentPreset: 'fixture-read-only', onChild: e => bindings.push(e), subagents: {
      async startActivation(spec) {
        return { childId: wrongId ? 'some-other-child' : spec.childId, messageId: 'message', result: Promise.resolve({ stopReason: 'aborted', output: [{ type: 'text', text: 'partial' }] }), dispose: () => { disposed = true; } };
      },
    } });
    await assert.rejects(execute({ ...plan[0], inputs: [] }), wrongId ? /identity mismatch/ : /did not complete/);
    assert.equal(disposed, true);
    assert.equal(bindings.length, wrongId ? 0 : 1);
  }
});

test('requires configured preset and does not start a canceled run', async () => {
  const subagents = { startActivation() { assert.fail('must not launch'); } };
  assert.throws(() => createFlashExecutor({ subagents, parent }), /preset required/);
  const execute = createFlashExecutor({ subagents, parent, agentPreset: 'fixture-read-only', signal: AbortSignal.abort() });
  await assert.rejects(execute({ ...plan[0], inputs: [] }), { name: 'AbortError' });
});
