// Only models advertised by the current Harness host can be used for dispatch.
const positive = n => Number.isSafeInteger(n) && n > 0 ? n : undefined;

export async function loadDispatchModels(ctx) {
  const catalog = await ctx.sessionController.modelCatalog();
  const routes = new Map();
  for (const group of catalog.groups ?? []) {
    if (!catalog.routableProviders?.includes(group.id)) continue;
    let advertised;
    try { advertised = await ctx.llm.listModels(group.id); } catch { continue; }
    const byId = new Map(advertised.map(model => [model.id, model]));
    for (const model of group.models ?? []) {
      const info = byId.get(model.id);
      if (!info || (info.inputModalities?.length && !info.inputModalities.includes('text'))) continue;
      const id = `${group.id}/${model.id}`;
      routes.set(id, {
        id, provider: group.id, model: model.id, name: model.name ?? model.id,
        description: model.description?.slice(0, 240),
        contextWindow: positive(info.contextWindow), maxTokens: positive(info.maxTokens),
        inputModalities: info.inputModalities,
        reasoningEfforts: model.reasoning?.efforts?.map(e => e.id) ?? [],
      });
    }
  }
  const preferred = catalog.default;
  const selected = routes.get(`${preferred?.provider}/${preferred?.model}`);
  if (!selected) throw new Error('The Harness default model is not available for text dispatch');
  const lead = modelOptions(selected, preferred.reasoningEffort);
  return { lead, defaultId: selected.id, routes };
}

export function modelOptions(route, reasoningEffort) {
  return { provider: route.provider, model: route.model,
    ...(route.reasoningEfforts.includes(reasoningEffort) ? { reasoningEffort } : {}),
  };
}
