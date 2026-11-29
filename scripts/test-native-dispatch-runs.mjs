import test from 'node:test';
import assert from 'node:assert/strict';
import { createDispatchRuns } from '../dsh/lib/native-dispatch-runs.js';

const plan = [{ id: 'a', prompt: 'Summarize a short paragraph' }];
const tick = () => new Promise(resolve => setImmediate(resolve));

test('stage and refresh are read-only; only the owner can confirm and the run starts once', async () => {
  let starts = 0;
  const result = Promise.withResolvers();
  const runs = createDispatchRuns({ makeExecutor({ onChild }) {
    starts++;
    return ({ id }) => {
      onChild({ id, childId: 'child-a', messageId: 'message-a' });
      return result.promise;
    };
  } });
  const run = runs.stage('owner-a', plan);
  assert.equal(run.phase, 'staged');
  assert.equal(run.tasks[0].prompt, plan[0].prompt);
  assert.deepEqual(runs.get('owner-a', run.id), run);
  run.tasks[0].prompt = 'Changed outside the registry';
  run.tasks[0].dependencies.push('external');
  assert.equal(runs.get('owner-a', run.id).tasks[0].prompt, plan[0].prompt);
  assert.deepEqual(runs.get('owner-a', run.id).tasks[0].dependencies, []);
  assert.equal(runs.get('owner-b', run.id), undefined);
  assert.equal(runs.confirm('owner-b', run.id), undefined);
  await tick();
  assert.equal(starts, 0);
  for (let i = 0; i < 2; i++) assert.equal(runs.confirm('owner-a', run.id).phase, 'running');
  await tick();
  assert.equal(starts, 1);
  assert.equal(runs.get('owner-a', run.id).tasks[0].childId, 'child-a');
  assert.equal(runs.discard('owner-a', run.id), false);
  result.resolve({ output: 'Result A' });
  await tick();
  const snapshot = runs.get('owner-a', run.id);
  assert.equal(snapshot.phase, 'completed');
  assert.equal(snapshot.tasks[0].output, 'Result A');
  assert.deepEqual(runs.confirm('owner-a', run.id), snapshot);
});

test('expired or discarded plans never start and active runs do not expire', async () => {
  let time = 0;
  const result = Promise.withResolvers();
  const runs = createDispatchRuns({ capacity: 1, retentionMs: 100, now: () => time, makeExecutor: () => () => result.promise });
  const a = runs.stage('owner', plan);
  assert.throws(() => runs.stage('owner', plan), /capacity/);
  time = 100;
  assert.equal(runs.confirm('owner', a.id), undefined);
  const b = runs.stage('owner', plan);
  assert.equal(runs.discard('other', b.id), false);
  assert.equal(runs.discard('owner', b.id), true);
  const c = runs.stage('owner', plan);
  runs.confirm('owner', c.id);
  time = 1000;
  assert.equal(runs.get('owner', c.id).phase, 'running');
  result.reject(new Error('Fixture failed'));
  await tick();
  assert.equal(runs.get('owner', c.id).phase, 'failed');
  time = 1100;
  assert.equal(runs.get('owner', c.id), undefined);
});
