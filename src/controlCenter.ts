import { bracketChampion, firstOpenPoolRound, playoffRoundLock, playoffScoreLock, poolScoreLock } from './roundProgression';
import type { TeamFixture } from './teamProgress';
import type { PlayoffMatch, TournamentBundle } from './types';

export interface CenterTarget {
  tab: 'overview' | 'pools' | 'playoffs';
  poolId?: string;
  bracketId?: string;
}

export interface FixtureAction {
  match: TeamFixture;
  stage: string;
  lock: string | null;
  override: boolean;
}

function stageName(match: PlayoffMatch) {
  switch (match.playoff_phase) {
    case 'grand': return 'Grand final';
    case 'reset': return 'Grand-final reset';
    case 'lower': return 'Lower round ' + Math.floor(match.sequence / 100);
    default: return 'Round ' + match.round_number;
  }
}

export function divisionProgress(bundle: TournamentBundle) {
  const status = bundle.tournament.status;
  const pools = bundle.pools.map(pool => {
    const matches = bundle.matches.filter(m => m.pool_id === pool.id);
    const open = firstOpenPoolRound(matches);
    const remaining = matches.filter(m => m.status === 'scheduled' && m.round_number === open).length;
    const blocksLater = matches.some(m => m.status === 'scheduled' && m.round_number > open);
    const actions: FixtureAction[] = matches.map(match => ({
      match, stage: 'Round ' + match.round_number, lock: poolScoreLock(status, match, true, open),
      override: match.status === 'scheduled' && status === 'pool_play' && match.round_number > open,
    }));
    return {pool, open, remaining, blocksLater, actions};
  });
  const brackets = bundle.divisions.map(bracket => {
    const matches = (bundle.playoffMatches ?? []).filter(m => m.bracket_id === bracket.id);
    const champion = bracketChampion(bracket, matches, bundle.playoffScores ?? []);
    const finished = !!champion || bracket.status === 'completed';
    // A conditional reset is a fixture only once the lower finalist forces it.
    const fixtures = matches.filter(m => m.status !== 'bye' && (m.status !== 'scheduled'
      || (!finished && (m.playoff_phase !== 'reset' || !playoffScoreLock(bundle, m, true)))));
    const actions: FixtureAction[] = fixtures.map(match => ({
      match, stage: stageName(match),
      lock: match.status === 'completed' ? null : playoffScoreLock(bundle, match, true),
      override: match.status === 'scheduled' && !!playoffRoundLock(match, matches),
    }));
    const stages = [...new Set(actions.filter(a => a.match.status === 'scheduled' && !a.override).map(a => a.stage))];
    return {bracket, champion, finished, actions, stages};
  });
  const fixtures = [...pools.flatMap(p => p.actions), ...brackets.flatMap(b => b.actions)];
  const completed = fixtures.filter(a => ['completed','forfeit'].includes(a.match.status)).length;
  const review = status === 'pool_play' && bundle.matches.every(m => m.status === 'completed');
  const finished = status === 'completed' || (status === 'playoffs' && brackets.length > 0 && brackets.every(b => b.finished));
  return {pools, brackets, completed, total: fixtures.length, review, finished};
}
