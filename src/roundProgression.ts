import { seedPositions } from './playoffs';
import type { Match, PlayoffMatch } from './types';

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
