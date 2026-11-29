import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareDispatch, stageDispatch } from '../dsh/lib/native-dispatch.js';

const plan = [
  { id: 'summary', prompt: 'Synthesize', dependencies: ['a', 'b'] },
  { id: 'a', prompt: 'Analyze A' },
  { id: 'b', prompt: 'Analyze B' },
];

test('starts only after one confirmation; executes siblings in parallel and passes both results downstream', async () => {
  const calls = [];
  const waiting = new Map();
  const dispatch = stageDispatch(plan, task => {
    calls.push(task);
    if (task.id === 'summary') return { output: 'Summary' };
    const pending = Promise.withResolvers();
    waiting.set(task.id, pending);
    return pending.promise;
  });
  assert.deepEqual(dispatch.snapshot().map(s => s.status), ['pending', 'pending', 'pending']);
  assert.equal(calls.length, 0);
  const done = dispatch.confirm();
  assert.equal(dispatch.confirm(), done);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...waiting.keys()], ['a', 'b']);
  waiting.get('b').resolve({ output: 'B' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  waiting.get('a').resolve({ output: 'A' });
  assert.deepEqual((await done).map(s => s.status), ['completed', 'completed', 'completed']);
  assert.deepEqual(calls[2].inputs, [{ id: 'a', output: 'A' }, { id: 'b', output: 'B' }]);
});

test('propagates failure without stopping independent branches', async () => {
  const extra = { id: 'end', prompt: 'Report', dependencies: ['summary'] };
  const calls = [];
  const dispatch = stageDispatch([extra, ...plan], ({ id }) => {
    calls.push(id);
    if (id === 'a') throw new Error('No result');
    return { output: 'B' };
  });
  assert.deepEqual((await dispatch.confirm()).map(s => s.status), ['blocked', 'blocked', 'failed', 'completed']);
  assert.deepEqual(calls, ['a', 'b']);
});

test('rejects cyclic, missing, or duplicate task identities before dispatch', () => {
  assert.throws(() => prepareDispatch([{ ...plan[1], dependencies: ['a'] }]), /Cyclic/);
  assert.throws(() => prepareDispatch([plan[0]]), /Unknown dependency/);
  assert.throws(() => prepareDispatch([plan[1], plan[1]]), /duplicate/);
});
