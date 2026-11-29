// Host adapter supplies a trusted owner and a bounded JSON reader. GET is
// observational; creating, confirming and discarding are explicit mutations.
export function createDispatchHttp({ runs, ownerOf, readJson, sendJson, makePlan }) {
  return async function handle(req, res, path) {
    const match = /^\/native-dispatch(?:\/([0-9a-f-]{36})(\/confirm)?)?$/.exec(path);
    if (!match) return false;
    const send = (status, data) => { sendJson(res, status, data); return true; };
    res.setHeader('Cache-Control', 'no-store');
    const owner = await ownerOf(req);
    if (!owner) return send(401, { error: 'Sign in to use task dispatch' });
    const [, id, confirm] = match;
    if (!id && req.method === 'POST') {
      const body = await readJson(req);
      const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
      if (!goal || goal.length > 6000) return send(400, { error: 'Expected a goal of 1–6000 characters' });
      const plan = await makePlan(goal, owner);
      return send(201, runs.stage(owner, plan, goal));
    }
    if (id && confirm && req.method === 'POST') {
      const run = runs.confirm(owner, id);
      return run ? send(200, run) : send(404, { error: 'Dispatch not found' });
    }
    if (id && !confirm && req.method === 'GET') {
      const run = runs.get(owner, id);
      return run ? send(200, run) : send(404, { error: 'Dispatch not found' });
    }
    if (id && !confirm && req.method === 'DELETE') {
      if (!runs.get(owner, id)) return send(404, { error: 'Dispatch not found' });
      return runs.discard(owner, id) ? send(200, { discarded: true }) : send(409, { error: 'Dispatch already started' });
    }
    res.setHeader('Allow', !id || confirm ? 'POST' : 'GET, DELETE');
    return send(405, { error: 'Method not allowed' });
  };
}
