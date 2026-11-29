import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const tmp = mkdtempSync(join(tmpdir(), 'td-dispatch-graph-'));
const bundle = join(tmp, 'graph.mjs');
let graph;
try {
  await build({ entryPoints: ['src/lib/native-dispatch-graph.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundle, define: { 'import.meta.env': '{}' } });
  graph = await import(pathToFileURL(bundle).href);
} finally { rmSync(tmp, { recursive: true, force: true }); }
const { appendDispatchGraph, applyDispatchSnapshot } = graph;
const root = { id: 'root', type: 'thought', position: { x: 80, y: 40 }, data: { question: 'Goal', response: 'Prior answer', isRoot: true, responses: ['Prior answer'] } };
const tasks = [
  { id: 'summary', prompt: 'Summarize', dependencies: ['a', 'b'] },
  { id: 'a', prompt: 'Analyze A', dependencies: [] },
  { id: 'b', prompt: 'Analyze B', dependencies: [] },
];

test('projects the plan onto native cards and structural edges, preserving the original goal', () => {
  const { nodes, edges } = appendDispatchGraph([root], [], root.id, 'r1', tasks);
  assert.deepEqual(nodes[0], root);
  assert.deepEqual(edges.map(e => [e.source, e.target]), [['root', 'dispatch:r1:a'], ['root', 'dispatch:r1:b'], ['dispatch:r1:a', 'dispatch:r1:summary'], ['dispatch:r1:b', 'dispatch:r1:summary']]);
  assert.ok(edges.every(e => !e.data.isCrossLink));
  assert.ok(nodes.slice(1).every(n => n.type === 'thought' && !n.data.stepKind && !n.data.isLoading));
  assert.ok(nodes[3].position.y > Math.max(nodes[1].position.y, nodes[2].position.y));
  assert.throws(() => appendDispatchGraph(nodes, edges, root.id, 'r1', tasks), /already exists/);
  assert.throws(() => appendDispatchGraph([root], [], root.id, 'r2', [tasks[0]]), /Invalid dispatch dependencies/);
});

test('keeps results in their own run and ignores stale or misaddressed status updates', () => {
  const first = appendDispatchGraph([root], [], root.id, 'r1', tasks);
  const second = appendDispatchGraph(first.nodes, first.edges, root.id, 'r2', tasks);
  const at = (nodes, run) => nodes.find(n => n.id === `dispatch:${run}:a`);
  let nodes = applyDispatchSnapshot(second.nodes, 'r1', [{ id: 'a', status: 'running', childId: 'child1' }]);
  assert.equal(at(nodes, 'r1').data.isLoading, true);
  assert.equal(at(nodes, 'r2'), at(second.nodes, 'r2'));
  for (const stale of [{ id: 'a', status: 'pending' }, { id: 'a', status: 'completed', childId: 'child2', output: 'Wrong session' }]) {
    assert.equal(at(applyDispatchSnapshot(nodes, 'r1', [stale]), 'r1'), at(nodes, 'r1'));
  }
  nodes = applyDispatchSnapshot(nodes, 'r1', [{ id: 'a', status: 'completed', childId: 'child1', output: 'Answer A' }]);
  assert.deepEqual(at(nodes, 'r1').data.responses, ['Answer A']);
  assert.equal(at(nodes, 'r1').data.isLoading, false);
  assert.equal(at(applyDispatchSnapshot(nodes, 'r1', [{ id: 'a', status: 'running', childId: 'child1' }]), 'r1'), at(nodes, 'r1'));
});
