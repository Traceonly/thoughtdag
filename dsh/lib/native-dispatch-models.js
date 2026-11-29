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

// A task has to fit in the window it was promised, so the plan is checked
// against the advertised capacity rather than trusted. Characters are counted
// pessimistically (CJK is close to one token per character) and an answer
// budget is reserved on top, because the child must also write its result.
const ANSWER_BUDGET = 4_000;
const TOKENS_PER_CHAR = 1;

export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length * TOKENS_PER_CHAR) + ANSWER_BUDGET;
}

/** The planned model, unless its advertised window cannot hold this task:
 * then the smallest route that can, so a capability mismatch widens the
 * window instead of failing mid-run. No advertised window means no claim. */
export function fitRoute(routes, modelId, neededTokens) {
  const chosen = routes.get(modelId);
  if (!chosen) return undefined;
  if (!chosen.contextWindow || chosen.contextWindow >= neededTokens) return chosen;
  const fits = [...routes.values()]
    .filter(route => route.contextWindow && route.contextWindow >= neededTokens)
    .sort((a, b) => a.contextWindow - b.contextWindow);
  return fits[0];
}
