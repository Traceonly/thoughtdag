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
