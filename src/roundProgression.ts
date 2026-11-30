import { seedPositions } from './playoffs';
import type { Division, Match, PlayoffMatch, SetScore, TournamentBundle, TournamentStatus } from './types';

/** The caller supplies just the matches in the selected pool. */
export function firstOpenPoolRound(matches: Match[]): number {
  return matches.reduce((first, match) =>
    match.status === 'scheduled' ? Math.min(first, match.round_number) : first, Infinity);
}

/** The lower-round number in the schedule is encoded in sequence. Its
 * round_number column selects the scoring rules and can span two lower rounds. */
export function playoffRoundLock(match: PlayoffMatch, bracket: PlayoffMatch[]): string | null {
  const phase = match.playoff_phase ?? 'upper';
  const pending = bracket.filter(other => other.bracket_id === match.bracket_id && other.status === 'scheduled');
  if (phase === 'reset') {
    return bracket.some(other => other.bracket_id === match.bracket_id && other.playoff_phase === 'grand'
      && (other.status === 'completed' || other.status === 'forfeit')) ? null : 'Waiting for the grand final';
  }
  for (const side of ['upper', 'lower'] as const) {
    if (phase !== 'grand' && phase !== side) continue;
    const stage = (m: PlayoffMatch) => side === 'upper' ? m.round_number : Math.floor(m.sequence / 100);
    const earlier = pending.filter(other => (other.playoff_phase ?? 'upper') === side
      && (phase === 'grand' || stage(other) < stage(match)));
    if (earlier.length) return `Waiting for ${side === 'upper' ? 'bracket' : 'lower bracket'} round ${Math.min(...earlier.map(stage))} to finish`;
  }
  return null;
}

/** The generator places approved seeds into fixed slots in upper round one.
 * Those slots survive later scoring and corrections, including structural byes. */
export function finalizedSeeds(matches: PlayoffMatch[]) {
  const opening = matches.filter(m => (m.playoff_phase ?? 'upper') === 'upper' && m.round_number === 1)
    .sort((a, b) => a.sequence - b.sequence);
  if (!opening.length) return [];
  const slots = seedPositions(opening.length * 2);
  return opening.flatMap(m => [m.team_a_id, m.team_b_id])
    .flatMap((id, index) => id ? [{ seed: slots[index], id }] : [])
    .sort((a, b) => a.seed - b.seed);
}

/** PoolPanel calculates openRound once for the entire schedule. */
export function poolScoreLock(status: TournamentStatus, match: Match, owner: boolean, openRound: number): string | null {
  if (status !== 'pool_play' && !(owner && status === 'published')) {
    return status === 'draft' || status === 'published' ? 'Waiting for the organizer to start pool play' : 'Pool score entry is closed';
  }
  if (match.status === 'completed') return owner ? null : 'This result has already been submitted';
  if (match.status !== 'scheduled') return 'This match is already decided';
  if (!owner && match.round_number > openRound) return `Waiting for pool round ${openRound} to finish`;
  return null;
}

/** New results only. Corrections keep their existing organizer-only flow. */
export function playoffScoreLock(bundle: TournamentBundle, match: PlayoffMatch, owner: boolean): string | null {
  if (match.status !== 'scheduled') return 'This match is already decided';
  if (bundle.tournament.status !== 'playoffs') return 'Playoff score entry is closed';
  const bracket = bundle.divisions.find(b => b.id === match.bracket_id);
  if (!bracket || (bracket.status && bracket.status !== 'active')) return 'This bracket is not open for scores';
  if (!match.team_a_id || !match.team_b_id) return 'Waiting for the next opponent to be determined';
  if (match.playoff_phase === 'reset') {
    const grand = bundle.playoffMatches?.find(m => m.bracket_id === bracket.id && m.playoff_phase === 'grand');
    if (!bracket.bracket_reset || !grand || grand.team_a_id !== match.team_a_id || grand.team_b_id !== match.team_b_id
      || decidedWinner(grand, bundle.playoffScores ?? []) !== grand.team_b_id) return 'Waiting for the grand-final reset to be confirmed';
  }
  return owner ? null : playoffRoundLock(match, bundle.playoffMatches ?? []);
}

/** A bare forfeit does not record which side won. Byes are never losses. */
export function decidedWinner(match: PlayoffMatch, scores: SetScore[]): string | null {
  if (match.status !== 'completed' && match.status !== 'forfeit') return null;
  let margin = 0;
  for (const set of scores) if (set.match_id === match.id) margin += Math.sign(set.score_a - set.score_b);
  if (margin === 0) return null;
  return margin > 0 ? match.team_a_id : match.team_b_id;
}

export function bracketChampion(bracket: Division, matches: PlayoffMatch[], scores: SetScore[]): string | null {
  if (bracket.champion_team_id) return bracket.champion_team_id;
  if (bracket.format !== 'single' || (bracket.status && bracket.status !== 'completed')) return null;
  // Single elimination stores the final result and can leave champion_team_id empty.
  const field = matches.filter(m => m.bracket_id === bracket.id);
  const finalRound = Math.max(0, ...field.map(m => m.round_number));
  const final = field.find(m => m.round_number === finalRound);
  return final ? decidedWinner(final, scores) : null;
}
