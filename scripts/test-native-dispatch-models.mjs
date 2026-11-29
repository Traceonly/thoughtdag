import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDispatchModels } from '../dsh/lib/native-dispatch-models.js';
import { createDispatchPlanner } from '../dsh/lib/native-dispatch-planner.js';

function fixture() {
  const defaultSelection = { provider: 'host', model: 'fast', reasoningEffort: 'medium' };
  const groups = [
    { id: 'host', models: [{ id: 'fast', reasoning: { efforts: [{ id: 'medium' }] } }, { id: 'long' }, { id: 'image-only' }, { id: 'removed' }] },
    { id: 'unroutable', models: [{ id: 'ignored' }] },
    { id: 'offline', models: [{ id: 'ignored' }] },
  ];
  const ctx = {
    sessionController: { async modelCatalog() { return { default: defaultSelection, routableProviders: ['host', 'offline'], groups }; } },
    llm: { async listModels(provider) {
      if (provider === 'offline') throw new Error('offline');
      assert.equal(provider, 'host');
      return [
        { id: 'fast', inputModalities: ['text'], maxTokens: 4096 },
        { id: 'long', inputModalities: ['text', 'image'], contextWindow: 131072 },
        { id: 'image-only', inputModalities: ['image'] },
        { id: 'unlisted', inputModalities: ['text'] },
      ];
    } },
  };
  return { ctx, defaultSelection };
}

test('dispatch directory intersects host catalog with currently advertised text models', async () => {
  const { ctx, defaultSelection } = fixture();
  const { lead, defaultId, routes } = await loadDispatchModels(ctx);
  assert.deepEqual(lead, defaultSelection);
  assert.equal(defaultId, 'host/fast');
  assert.deepEqual([...routes.keys()], ['host/fast', 'host/long']);
  assert.equal(routes.get('host/fast').maxTokens, 4096);
  assert.equal(routes.get('host/long').contextWindow, 131072);
  defaultSelection.model = 'removed';
  await assert.rejects(loadDispatchModels(ctx), /default model is not available/);
});

test('planner widens a task to the smallest model that can hold it', async () => {
  const { ctx } = fixture();
  const models = await loadDispatchModels(ctx);
  // host/fast advertises no window; host/long advertises a large one. A
  // windowless model makes no capacity claim, so it is left alone.
  const small = new Map([...models.routes].map(([id, route]) => [id, { ...route, contextWindow: id === 'host/fast' ? 4096 : route.contextWindow }]));
  const tiny = new Map([...small].map(([id, route]) => [id, { ...route, contextWindow: id === 'host/long' ? 8192 : route.contextWindow }]));
  const planner = (routeMap, prompt) => createDispatchPlanner(async () => JSON.stringify({ tasks: [
    { id: 'review', prompt, modelId: 'host/fast' },
    { id: 'summary', prompt: 'Summarize the review', dependencies: ['review'] },
  ] }), { defaultId: 'host/fast', routes: routeMap });
  // 6000 chars + answer budget exceeds 4096, so the narrow window is refused
  const wide = await planner(small, 'x'.repeat(6000))('Review this text');
  assert.deepEqual(wide.map(t => t.modelId), ['host/long', 'host/fast']);
  // short prompts keep the planned model
  assert.deepEqual((await planner(small, 'short')('Review this text')).map(t => t.modelId), ['host/fast', 'host/fast']);
  // a task no route can hold fails before anything is dispatched
  await assert.rejects(planner(tiny, 'x'.repeat(9000))('Review this text'), /No available model can hold/);
});

test('planner defaults omitted models and accepts only routes present in the host directory', async () => {
  const { ctx } = fixture();
  const models = await loadDispatchModels(ctx);
  const makePlanner = modelId => createDispatchPlanner(async ({ system }) => {
    assert.match(system, /131072/);
    return JSON.stringify({ tasks: [
      { id: 'review', prompt: 'Review the provided text', modelId },
      { id: 'summary', prompt: 'Summarize the review', dependencies: ['review'] },
    ] });
  }, models);
  assert.deepEqual((await makePlanner('host/long')('Review this text')).map(t => t.modelId), ['host/long', 'host/fast']);
  for (const route of ['host/removed', 'host/image-only', 'host/unlisted', 'unroutable/ignored']) {
    await assert.rejects(makePlanner(route)('Review this text'), /outside the Harness catalog/);
  }
});
