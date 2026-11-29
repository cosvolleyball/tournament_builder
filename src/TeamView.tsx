import type { Match, PlayoffMatch, TournamentBundle } from './types';

type Fixture = Match | PlayoffMatch;

function fixtureLabel(bundle: TournamentBundle, match: Fixture) {
  if ('pool_id' in match) {
    const pool = bundle.pools.find(p => p.id === match.pool_id);
    return `${pool?.label ?? 'Pool play'} · Round ${match.round_number}`;
  }
  const bracket = bundle.divisions.find(b => b.id === match.bracket_id);
  let round = `Round ${match.round_number}`;
  if (match.playoff_phase === 'grand') round = 'Grand final';
  else if (match.playoff_phase === 'reset') round = 'Grand final reset';
  else if (match.playoff_phase === 'lower') round = `Lower bracket · Round ${Math.floor(match.sequence / 100)}`;
  else if (bracket?.format === 'double') round = `Upper bracket · Round ${match.round_number}`;
  return `${bracket?.name ?? 'Playoffs'} · ${round}`;
}

// A team's path runs from pool play through its upper/lower bracket and finals.
// The order is the competition schedule; a score may be entered out of order.
function phaseOrder(match: Fixture) {
  if ('pool_id' in match) return 0;
  return {upper:1, lower:2, grand:3, reset:4}[match.playoff_phase ?? 'upper'];
}

export function TeamView({bundle, teamId, onSelect}: {
  bundle: TournamentBundle; teamId: string; onSelect: (id:string)=>void;
}) {
  const team = bundle.teams.find(t=>t.id===teamId);
  const fixtures: Fixture[] = team ? [...bundle.matches,...(bundle.playoffMatches ?? [])]
    .filter(m=>m.team_a_id===team.id || m.team_b_id===team.id)
    .sort((a,b)=>phaseOrder(a)-phaseOrder(b) || a.round_number-b.round_number || a.sequence-b.sequence) : [];
  const opponent = (m:Fixture) => bundle.teams.find(t=>t.id===(m.team_a_id===teamId ? m.team_b_id : m.team_a_id))?.name;
  const next = fixtures.find(m=>m.status==='scheduled');
  const recent = fixtures.filter(m=>m.status==='completed' || m.status==='forfeit').reverse().slice(0,5);
  const champion = team && bundle.divisions.find(b=>b.champion_team_id===team.id);
  function result(m: Fixture) {
    if (m.status==='forfeit') return 'Forfeit';
    const sets = ('pool_id' in m ? bundle.scores : bundle.playoffScores ?? [])
      .filter(s=>s.match_id===m.id).sort((a,b)=>a.set_number-b.set_number);
    if (!sets.length) return 'Final score unavailable';
    const pairs = sets.map(s=>m.team_a_id===teamId ? [s.score_a,s.score_b] : [s.score_b,s.score_a]);
    const won = pairs.filter(([a,b])=>a>b).length;
    const lost = pairs.length-won;
    return (won===lost ? 'Split' : won>lost ? 'Win' : 'Loss') + ' · ' + pairs.map(([a,b])=>a+'–'+b).join(', ');
  }
  return <section className="white-card team-finder">
    <div className="field"><label htmlFor="find-team">Choose your team in {bundle.competitionDivisionName || 'this division'}</label>
      <select id="find-team" value={team?.id ?? ''} onChange={e=>onSelect(e.target.value)}>
        <option value="">Select a team…</option>
        {[...bundle.teams].sort((a,b)=>a.name.localeCompare(b.name)).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
      </select></div>
    {team && <><section className="team-next" aria-label="Next match"><h2>Next match</h2>
      {next ? <><strong>{opponent(next) ? 'vs '+opponent(next) : 'Opponent to be determined'}</strong>
        <p>{fixtureLabel(bundle,next)}</p></> : <p>{champion ? `${champion.name} champion` :
          'No upcoming match assigned.'}</p>}
      {!next && !champion && bundle.divisions.length>0 && !fixtures.some(m=>'bracket_id' in m) &&
        ['draft','published','pool_play','pool_finalized'].includes(bundle.tournament.status) &&
        <p>Playoff matchups appear here once assigned.</p>}
    </section>
    <h2>Recent results</h2>
    {recent.length ? <ul>{recent.map(m=><li key={m.id}><div><strong>{opponent(m) ? 'vs '+opponent(m) : 'Opponent unassigned'}</strong>
      <small>{fixtureLabel(bundle,m)}</small></div><span>{result(m)}</span></li>)}</ul> : <p>No results recorded yet.</p>}</>}
  </section>;
}
