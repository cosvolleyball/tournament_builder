import { firstOpenPoolRound, playoffScoreLock, poolScoreLock } from './roundProgression';
import { teamProgress, type TeamFixture as Fixture } from './teamProgress';
import type { TournamentBundle } from './types';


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

export function TeamView({bundle, teamId, onSelect, isOwner, busy, onScore, onView}: {
  bundle: TournamentBundle; teamId: string; onSelect: (id:string)=>void;
  isOwner: boolean; busy: boolean; onScore: (match:Fixture)=>void; onView: (match:Fixture)=>void;
}) {
  const team = bundle.teams.find(t=>t.id===teamId);
  const {next, recent, status} = teamProgress(bundle, teamId);
  const opponent = (m:Fixture) => bundle.teams.find(t=>t.id===(m.team_a_id===teamId ? m.team_b_id : m.team_a_id))?.name;
  const lock = next && ('pool_id' in next
    ? poolScoreLock(bundle.tournament.status, next, isOwner, firstOpenPoolRound(bundle.matches.filter(m=>m.pool_id===next.pool_id)))
    : playoffScoreLock(bundle, next, isOwner));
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
    {team && <><section className="team-next" aria-label="Next match">
      <h2>{next ? 'Next match' : 'Team status'}</h2>
      {next ? <>
        <strong>{opponent(next) ? 'vs '+opponent(next) : 'Opponent to be determined'}</strong>
        <p>{fixtureLabel(bundle,next)}</p>
        {status && <p>{status}</p>}
        {lock && <p id="team-score-lock">{lock}</p>}
        <div className="team-match-actions">
          <button className="button button-primary" disabled={busy || !!lock}
            aria-describedby={lock ? 'team-score-lock' : undefined} onClick={()=>onScore(next)}>Enter score</button>
          <button className="button button-outline" onClick={()=>onView(next)}>
            {'pool_id' in next ? 'View in pool schedule' : 'View in bracket'}</button>
        </div>
      </> : <strong>{status}</strong>}
    </section>
    <h2>Recent results</h2>
    {recent.length ? <ul>{recent.map(m=><li key={m.id}><div><strong>{opponent(m) ? 'vs '+opponent(m) : 'Opponent unassigned'}</strong>
      <small>{fixtureLabel(bundle,m)}</small></div><span>{result(m)}</span></li>)}</ul> : <p>No results recorded yet.</p>}</>}
  </section>;
}
