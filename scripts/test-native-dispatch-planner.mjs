import assert from 'node:assert/strict';
import test from 'node:test';
import { createDispatchPlanner, parseDispatchPlan } from '../dsh/lib/native-dispatch-planner.js';

const task = (id, dependencies = []) => ({ id, prompt: `Analyze ${id}`, dependencies });
const plan = tasks => JSON.stringify({ tasks });

test('accepts plain and fenced JSON and strips planner-supplied execution metadata', () => {
  const expected = [task('a'), task('b'), task('summary', ['a', 'b'])];
  const raw = plan(expected.map(t => ({ ...t, provider: 'untrusted', childId: 'another-run', status: 'completed' })));
  assert.deepEqual(parseDispatchPlan(raw), expected);
  assert.deepEqual(parseDispatchPlan(`\n\`\`\`json\n${raw}\n\`\`\`\n`), expected);
});

test('rejects malformed or disconnected plans before staging', () => {
  assert.throws(() => parseDispatchPlan('Analysis: ' + plan([task('a'), task('b', ['a'])])), SyntaxError);
  assert.throws(() => parseDispatchPlan(plan([task('a'), task('b')])), /one final synthesis/);
  assert.throws(() => parseDispatchPlan(plan([task('a', ['b']), task('b', ['a'])])), /Cyclic/);
  assert.throws(() => parseDispatchPlan(plan([task('a'), task('b', ['missing'])])), /Unknown dependency/);
  assert.throws(() => parseDispatchPlan(plan([task('a')])), /Expected 2–5/);
});

test('planner separates goal text from system instructions and provides a deadline', async () => {
  const goal = 'Review this paragraph for clarity';
  const expected = [task('review'), task('summary', ['review'])];
  const generate = createDispatchPlanner(async request => {
    assert.equal(request.goal, goal);
    assert.ok(!request.system.includes(goal));
    assert.ok(request.signal instanceof AbortSignal);
    assert.equal(request.signal.aborted, false);
    return plan(expected);
  });
  assert.deepEqual(await generate(goal), expected);
});
