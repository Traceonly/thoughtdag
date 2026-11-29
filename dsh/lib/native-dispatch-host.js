import { randomUUID } from 'node:crypto';
import { createDispatchHttp } from './native-dispatch-http.js';
import { createDispatchPlanner } from './native-dispatch-planner.js';
import { createDispatchRuns } from './native-dispatch-runs.js';
import { createFlashExecutor } from './native-dispatch-agent.js';
import { loadDispatchModels, modelOptions } from './native-dispatch-models.js';

/** Compose the host route without depending on a Team registration. The
 * mounting code must supply an authenticated owner and an operator-managed
 * text-only preset; no request may choose either or point at an existing agent. */
export function createNativeDispatchHost({ ctx, ownerOf, readJson, sendJson, resolveParent, getSubagents, agentPreset }) {
  if (typeof agentPreset !== 'string' || !agentPreset.trim()) throw new Error('Text-only dispatch preset required');
  const makePlan = async goal => {
    const { lead, defaultId, routes } = await loadDispatchModels(ctx);
    const planner = createDispatchPlanner(async ({ system, goal, signal }) => {
      let text = '';
      for await (const chunk of ctx.llm.stream({
        ...lead, system, signal,
        messages: [{ id: `td-plan-${randomUUID()}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: goal }] }],
      })) {
        signal.throwIfAborted();
        if (chunk.type === 'text-delta') text += chunk.text;
        if (text.length > 30_000) throw new Error('Task plan too large');
      }
      signal.throwIfAborted();
      return text;
    }, { defaultId, routes });
    return planner(goal);
  };
  const runs = createDispatchRuns({ async makeExecutor({ onChild, goal }) {
    const subagents = await getSubagents();
    if (typeof subagents?.startActivation !== 'function') throw new Error('Native subagent service unavailable');
    const { routes } = await loadDispatchModels(ctx);
    const { sessionId } = await ctx.sessionController.create({});
    const parent = await resolveParent(sessionId);
    return createFlashExecutor({ subagents, parent, agentPreset, onChild, goal, resolveModel(id) {
      const route = routes.get(id);
      if (!route) throw new Error('The approved worker model is no longer available');
      return modelOptions(route);
    } });
  } });
  return createDispatchHttp({ runs, ownerOf, readJson, sendJson, makePlan });
}
