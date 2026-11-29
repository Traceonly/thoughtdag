import type { TeamViewTask } from './dsh-team-tasks';

export interface TeamViewMember {
  id?: string;
  name: string;
  activity: 'working' | 'idle' | 'unknown';
  status?: string;
}

export interface TeamViewSnapshot {
  teamId: string;
  captainSessionId: string;
  phase: 'staged' | 'running';
  members: readonly TeamViewMember[];
  tasks?: readonly TeamViewTask[];
}

export interface DirectChildAddress {
  parentSessionId: string;
  childSessionId: string;
}

/** Project read-only edges from the intersection of team state and the host child catalog. */
export function projectTeamRelationships(
  selectedSessionId: string,
  teams: readonly TeamViewSnapshot[],
  directChildren: readonly DirectChildAddress[],
) {
  const children = new Set(directChildren.filter(({ parentSessionId }) => parentSessionId === selectedSessionId)
    .map(({ childSessionId }) => childSessionId));
  return teams.filter(({ captainSessionId }) => captainSessionId === selectedSessionId).map((team) => {
    const seen = new Set<string>();
    const edges = team.phase === 'staged' ? [] : team.members.flatMap((member) => {
      const id = member.id;
      if (!id || id === selectedSessionId || !children.has(id) || seen.has(id)) return [];
      seen.add(id);
      return [{ parentSessionId: selectedSessionId, childSessionId: id, name: member.name, activity: member.activity, status: member.status }];
    });
    return { ...team, edges };
  });
}
