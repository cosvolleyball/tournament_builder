import { decidedWinner } from './roundProgression';
import type { Match, PlayoffMatch, TournamentBundle } from './types';

export type TeamFixture = Match | PlayoffMatch;

function phaseOrder(match: TeamFixture) {
  if ('pool_id' in match) return 0;
  return {upper:1, lower:2, grand:3, reset:4}[match.playoff_phase ?? 'upper'];
}

function scheduleOrder(a: TeamFixture, b: TeamFixture) {
  return phaseOrder(a) - phaseOrder(b) || a.round_number - b.round_number || a.sequence - b.sequence;
}

/** Each bundle contains only the selected competition division. Recompute from
 * published fixtures on refresh so organizer corrections replace old outcomes. */
export function teamProgress(bundle: TournamentBundle, teamId: string) {
  const includesTeam = (m: TeamFixture) => m.team_a_id === teamId || m.team_b_id === teamId;
  const playoffs = bundle.playoffMatches ?? [];
  const poolGames = bundle.matches.filter(includesTeam);
  const games = playoffs.filter(includesTeam).sort(scheduleOrder);
  const recent = [...poolGames, ...games].filter(m => m.status === 'completed' || m.status === 'forfeit')
    .sort(scheduleOrder).reverse().slice(0, 5);
  const stage = bundle.tournament.status;
  const finalized = stage === 'playoffs' || stage === 'completed';
  const next = (finalized ? games : poolGames.slice().sort(scheduleOrder)).find(m => m.status === 'scheduled');
  const bracket = bundle.divisions.find(b => b.champion_team_id === teamId || games.some(m => m.bracket_id === b.id));
  const scores = bundle.playoffScores ?? [];

  function status(): string {
    if (bracket?.champion_team_id === teamId) return `${bracket.name} champion`;
    if (next) {
      if ('playoff_phase' in next) {
        if (next.playoff_phase === 'lower') return 'Advanced to the losers’ bracket';
        if (next.playoff_phase === 'reset') return 'Grand-final reset';
        if (next.playoff_phase === 'grand' && bracket?.bracket_reset) return 'A reset follows if the losers’ bracket finalist wins';
      }
      return '';
    }
    if (!finalized) {
      if (stage === 'draft' || stage === 'published') return 'Waiting for pool play to start';
      if (bundle.matches.some(m => m.status === 'scheduled')) return 'Your pool matches are finished. Other pool matches are still in progress.';
      return bundle.divisions.length ? 'Pool play complete. Waiting for organizer approval and playoff seeding.'
        : 'Pool play complete. Waiting for the organizer to finalize standings.';
    }
    if (!bundle.divisions.length) return 'Pool-only competition complete. Final standings are available in Pool Play.';
    if (!bracket) {
      const allDrawsPublished = bundle.divisions.every(b => playoffs.some(m => m.bracket_id === b.id
        && (m.playoff_phase ?? 'upper') === 'upper' && m.round_number === 1));
      return allDrawsPublished ? 'Did not qualify for playoffs' : 'Waiting for finalized bracket assignments';
    }

    const latest = games[games.length - 1];
    if (!latest) return 'Waiting for the next playoff matchup';
    const winner = decidedWinner(latest, scores);
    if (!winner) return latest.status === 'forfeit' ? 'Waiting for the organizer to confirm the forfeit result'
      : 'Waiting for the next playoff matchup';
    const won = winner === teamId;
    if (bracket.format === 'single') {
      if (!won) return `Eliminated from the ${bracket.name} bracket`;
      const finalRound = Math.max(...playoffs.filter(m => m.bracket_id === bracket.id).map(m => m.round_number));
      if (bracket.status === 'completed' && latest.round_number === finalRound) return `${bracket.name} champion`;
    } else {
      if (latest.playoff_phase === 'grand' && bracket.bracket_reset && winner === latest.team_b_id)
        return 'Waiting for the grand-final reset matchup';
      if (!won) return (latest.playoff_phase ?? 'upper') === 'upper'
        ? 'Advanced to the losers’ bracket. Waiting for the next matchup.'
        : `Eliminated from the ${bracket.name} bracket`;
    }
    return 'Waiting for the next playoff matchup';
  }
  return { next, recent, status: status() };
}
