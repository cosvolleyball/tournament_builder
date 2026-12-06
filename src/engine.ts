import type { NewTournamentInput, TournamentBundle, Team, PoolTeam, Match, SetScore, Pool, ScoringRules } from './types';

export const DEFAULT_DIVISION_NAME = 'Division 1';
const newId = () => crypto.randomUUID();

/** Fair distribution when the user-provided order represents descending seed order. */
export function assignPools(teamIds: string[], poolIds: string[], mode: 'snake' | 'random', random = Math.random): PoolTeam[] {
  if (!poolIds.length) throw new Error('At least one pool is required.');
  const ordered = [...teamIds];
  if (mode === 'random') {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    }
  }
  return ordered.map((team_id, index) => {
    const cycle = Math.floor(index / poolIds.length);
    const column = index % poolIds.length;
    const poolPosition = mode === 'snake' && cycle % 2 === 1 ? poolIds.length - column - 1 : column;
    return { tournament_id: '', pool_id: poolIds[poolPosition], team_id };
  });
}

/** One matchup per unordered pair, including odd-numbered pools. */
export function roundRobin(teamIds: string[], poolId: string, tournamentId: string, firstSequence = 1): Match[] {
  if (teamIds.length < 2) return [];
  const rotation: Array<string | null> = [...teamIds];
  if (rotation.length % 2 !== 0) rotation.push(null);
  const n = rotation.length;
  const matches: Match[] = [];
  let sequence = firstSequence;
  for (let round = 0; round < n - 1; round++) {
    for (let i = 0; i < n / 2; i++) {
      const a = rotation[i], b = rotation[n - 1 - i];
      if (a && b) matches.push({
        id: newId(), tournament_id: tournamentId, pool_id: poolId,
        team_a_id: a, team_b_id: b, round_number: round + 1,
        sequence: sequence++, status: 'scheduled',
      });
    }
    rotation.splice(1, 0, rotation.pop()!);
  }
  return matches;
}

export function createBundle(input: NewTournamentInput): TournamentBundle {
  const distinct = new Set(input.teamNames.map(n => n.trim().toLocaleLowerCase()));
  if (input.teamNames.length < 2 || input.teamNames.length > 64) throw new Error('Enter between 2 and 64 teams.');
  if (distinct.size !== input.teamNames.length || distinct.has('')) throw new Error('Team names must be nonempty and unique.');
  if (!Number.isInteger(input.poolCount)) throw new Error('Enter a whole number of pools.');
  if (input.poolCount < 1 || input.poolCount > Math.floor(input.teamNames.length / 2)) throw new Error('Each pool must contain at least two teams.');
  // The number and names of playoff brackets are organizer-selected.
  // An empty list is valid for a pool-play-only tournament.
  if (input.playoffBrackets.length > 8) throw new Error('A division supports up to eight playoff brackets.');
  const names = input.playoffBrackets.map(bracket => bracket.name.trim().toLocaleLowerCase());
  if (names.some(name => !name) || new Set(names).size !== names.length) {
    throw new Error('Playoff bracket names must be nonempty and unique.');
  }
  const id = newId();
  const tournament = {
    id, owner_id: null, name: input.name.trim(), sport: input.sport.trim() || 'Volleyball',
    starts_on: input.startsOn || null, status: 'draft' as const, pool_count: input.poolCount,
    pool_sets: input.poolSets, target_points: input.targetPoints, win_by_two: input.winByTwo,
    point_cap: input.pointCap ?? null,
    seed_mode: input.seedMode, created_at: new Date().toISOString(),
  };
  if (!tournament.name) throw new Error('Enter a tournament name.');
  const teams = input.teamNames.map((name, index) => ({ id: newId(), tournament_id: id, name: name.trim(), seed: index + 1 }));
  const pools: Pool[] = Array.from({ length: input.poolCount }, (_, index) => {
    const override = input.poolScoring?.[index];
    return {
      id: newId(), tournament_id: id, label: `Pool ${String.fromCharCode(65 + index)}`,
      sort_order: index + 1,
      scoring_override: override?.enabled ?? false,
      target_points: override?.enabled ? override.targetPoints : null,
      win_by_two: override?.enabled ? override.winByTwo : null,
      point_cap: override?.enabled ? override.pointCap : null,
    };
  });
  validateScoringRules({targetPoints: tournament.target_points, winByTwo: tournament.win_by_two, pointCap: tournament.point_cap ?? null});
  for (const pool of pools) if (pool.scoring_override) {
    validateScoringRules(scoringForPool({tournament, pools} as TournamentBundle, pool.id));
  }
  let poolTeams: PoolTeam[];
  const picks = input.poolByTeam;
  if (picks) {
    if (picks.length !== teams.length || !teams.every((_,i) =>
      Number.isInteger(picks[i]) && picks[i] >= 0 && picks[i] < pools.length)) {
      throw new Error('Choose a pool for every team.');
    }
    if (pools.some((_,i) => picks.filter(pool => pool === i).length < 2)) {
      throw new Error('Each pool needs at least two teams. Move a team before continuing.');
    }
    poolTeams = teams.map((team,i) => ({tournament_id:id, team_id:team.id, pool_id:pools[picks[i]].id}));
  } else {
    poolTeams = assignPools(teams.map(t => t.id), pools.map(p => p.id), input.seedMode)
      .map(row => ({ ...row, tournament_id: id }));
  }
  let sequence = 1;
  const matches = pools.flatMap(pool => {
    const assigned = poolTeams.filter(r => r.pool_id === pool.id).map(r => r.team_id);
    const fixtureList = roundRobin(assigned, pool.id, id, sequence);
    sequence += fixtureList.length;
    return fixtureList;
  });
  const divisions = input.playoffBrackets.map((bracket, index) => ({
    id: newId(), tournament_id: id, name: bracket.name.trim(),
    format: bracket.format, bracket_reset: bracket.bracketReset,
    sort_order: index + 1,
  }));
  const competitionDivisionName = (input.divisionName ?? DEFAULT_DIVISION_NAME).trim();
  if (!competitionDivisionName || competitionDivisionName.length > 100) throw new Error('Enter a division name (1–100 characters).');
  return { tournament, teams, pools, poolTeams, matches, scores: [], divisions, competitionDivisionName };
}

export function groupScoresByMatch(scores: SetScore[]): Map<string, SetScore[]> {
  const grouped = new Map<string, SetScore[]>();
  for (const score of scores) {
    const existing = grouped.get(score.match_id);
    if (existing) existing.push(score);
    else grouped.set(score.match_id, [score]);
  }
  for (const sets of grouped.values()) sets.sort((a,b) => a.set_number - b.set_number);
  return grouped;
}

export interface Standing {
  team: Team; wins: number; losses: number; played: number; pointsFor: number;
  pointsAgainst: number; winPct: number; pointRatio: number; avgDiff: number; rank: number;
}
export function standingsForPool(bundle: TournamentBundle, poolId: string, scoresByMatch = groupScoresByMatch(bundle.scores)): Standing[] {
  const completedSets = (id: string) => {
    const sets = scoresByMatch.get(id);
    return sets?.length === bundle.tournament.pool_sets ? sets : [];
  };
  const members = bundle.poolTeams.filter(x => x.pool_id === poolId);
  const byId = new Map(bundle.teams.map(team => [team.id, team]));
  const records = members.map(row => ({
    team: byId.get(row.team_id)!, wins: 0, losses: 0, played: 0,
    pointsFor: 0, pointsAgainst: 0, winPct: 0, pointRatio: 0, avgDiff: 0, rank: 0,
  }));
  const map = new Map(records.map(s => [s.team.id, s]));
  const matches = bundle.matches.filter(m => m.pool_id === poolId && m.status === 'completed');
  for (const match of matches) {
    const a = map.get(match.team_a_id), b = map.get(match.team_b_id);
    if (!a || !b) continue;
    for (const set of completedSets(match.id)) {
      a.played++; b.played++;
      a.pointsFor += set.score_a; a.pointsAgainst += set.score_b;
      b.pointsFor += set.score_b; b.pointsAgainst += set.score_a;
      if (set.score_a > set.score_b) { a.wins++; b.losses++; }
      else { b.wins++; a.losses++; }
    }
  }
  for (const r of records) {
    r.winPct = r.played ? r.wins / r.played : 0;
    r.pointRatio = r.pointsAgainst ? r.pointsFor / r.pointsAgainst : (r.pointsFor ? Infinity : 0);
    r.avgDiff = r.played ? (r.pointsFor - r.pointsAgainst) / r.played : 0;
  }
  // For tied set records involving exactly two teams, head-to-head set record breaks the tie.
  const h2h = (a: Standing, b: Standing): number => {
    let awins = 0, bwins = 0;
    for (const match of matches) {
      if (![match.team_a_id, match.team_b_id].includes(a.team.id) || ![match.team_a_id, match.team_b_id].includes(b.team.id)) continue;
      for (const s of completedSets(match.id)) {
        const winner = s.score_a > s.score_b ? match.team_a_id : match.team_b_id;
        if (winner === a.team.id) awins++; else bwins++;
      }
    }
    return awins === bwins ? 0 : bwins - awins;
  };
  records.sort((a, b) => b.winPct - a.winPct || b.pointRatio - a.pointRatio || b.avgDiff - a.avgDiff || a.team.seed - b.team.seed);
  // Apply head-to-head only when an exact two-team set-win-percentage tie group exists.
  for (let i = 0; i < records.length - 1; i++) {
    if (records[i].winPct !== records[i + 1].winPct) continue;
    const first = i === 0 || records[i - 1].winPct !== records[i].winPct;
    const last = i + 2 === records.length || records[i + 2].winPct !== records[i].winPct;
    if (first && last && h2h(records[i], records[i + 1]) > 0) [records[i], records[i + 1]] = [records[i + 1], records[i]];
  }
  records.forEach((r, i) => { r.rank = i + 1; });
  return records;
}

/** Pool overrides take precedence; the division setting is the fallback. */
export function scoringForPool(bundle: TournamentBundle, poolId: string): ScoringRules {
  const pool = bundle.pools.find(p => p.id === poolId);
  if (pool?.scoring_override) {
    return {
      targetPoints: pool.target_points ?? bundle.tournament.target_points,
      winByTwo: pool.win_by_two ?? bundle.tournament.win_by_two,
      pointCap: pool.point_cap ?? null,
    };
  }
  return {
    targetPoints: bundle.tournament.target_points,
    winByTwo: bundle.tournament.win_by_two,
    pointCap: bundle.tournament.point_cap ?? null,
  };
}

/** These validation rules must agree with the SQL validation function. */
export function validateScoringRules({targetPoints, winByTwo, pointCap}: ScoringRules): void {
  if (!Number.isInteger(targetPoints) || targetPoints < 1 || targetPoints > 100) {
    throw new Error('Points to win must be a whole number between 1 and 100.');
  }
  if (pointCap !== null && (!Number.isInteger(pointCap) || pointCap <= targetPoints || pointCap > 999)) {
    throw new Error('Point cap must be a whole number greater than the target (maximum 999).');
  }
  if (pointCap !== null && !winByTwo) {
    throw new Error('Point cap only applies when win-by-two is enabled.');
  }
}

/** A cap allows a one-point victory ONLY when the winner reaches the cap. */
export function scoreError(
  scores: Array<[number, number]>, sets: 1 | 2, points: number, winByTwo: boolean,
  pointCap: number | null = null,
): string | null {
  try { validateScoringRules({targetPoints: points, winByTwo, pointCap}); }
  catch (error) { return error instanceof Error ? error.message : String(error); }
  if (scores.length !== sets) return `Enter all ${sets} set scores.`;
  for (const [a, b] of scores) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 999 || b > 999) return 'Scores must be whole numbers between 0 and 999.';
    if (a === b) return 'Individual volleyball sets cannot end tied.';
    if (Math.max(a, b) < points) return `Winning score must be at least ${points}.`;
    if (pointCap !== null && Math.max(a,b) > pointCap) return `Scores cannot exceed the ${pointCap}-point cap.`;
    const atCap = pointCap !== null && Math.max(a,b) === pointCap;
    if (atCap && Math.abs(a-b) > 2) return 'At the cap, the winning margin must be one or two points.';
    if (winByTwo && !atCap && Math.abs(a - b) < 2) return 'The winning team must lead by at least two points.';
    if (winByTwo && !atCap && Math.max(a, b) > points && Math.abs(a - b) !== 2) return 'An extended set must finish when a two-point lead is reached.';
    if (!winByTwo && Math.max(a, b) !== points) return `Without win-by-two, the winning score must equal ${points}.`;
  }
  return null;
}
