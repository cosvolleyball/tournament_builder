import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { groupScoresByMatch } from './engine';
import { getTournament } from './repository';
import { divisionProgress, type CenterTarget, type FixtureAction } from './controlCenter';
import type { TeamFixture } from './teamProgress';
import type { TournamentBundle } from './types';

interface Props {
  active: TournamentBundle;
  busy: boolean;
  onOpen: (divisionId: string, target: CenterTarget) => void;
  renderEditor: (bundle: TournamentBundle, match: TeamFixture, close: () => void) => ReactNode;
}

function MatchList({actions, names, scores, busy, edit}: {
  actions: FixtureAction[]; names: Map<string, string>; scores: ReturnType<typeof groupScoresByMatch>; busy: boolean; edit: (match: TeamFixture) => void;
}) {
  const pending = actions.filter(a => a.match.status === 'scheduled');
  const results = actions.filter(a => a.match.status !== 'scheduled');
  return <>{([[pending, 'Outstanding matches'], [results, 'Results']] as const).map(([rows, label]) => {
    return rows.length > 0 && <details className="center-fixtures" key={label}>
      <summary>{label} ({rows.length})</summary>
      <ul>{rows.map(({match, stage, lock, override}) => <li key={match.id}>
        <div><small>{stage}{override ? ' · Earlier round unfinished' : ''}</small>
          <strong>{names.get(match.team_a_id ?? '') ?? 'Opponent pending'} vs {names.get(match.team_b_id ?? '') ?? 'Opponent pending'}</strong>
          {match.status === 'completed' && <small>{scores.get(match.id)?.map(set => set.score_a + '–' + set.score_b).join(' / ')}</small>}
          {lock && <small>{match.status === 'forfeit' ? 'Forfeit' : lock}</small>}
        </div>
        {!lock && <button className="score-action" disabled={busy} onClick={() => edit(match)}>
          {match.status === 'completed' ? 'Edit score' : override ? 'Enter with override' : 'Enter score'}
        </button>}
      </li>)}</ul>
    </details>;
  })}</>;
}

function DivisionCard({bundle, progress, busy, open, edit}: {
  bundle: TournamentBundle; progress: ReturnType<typeof divisionProgress>; busy: boolean;
  open: (target: CenterTarget) => void; edit: (match: TeamFixture) => void;
}) {
  const names = new Map(bundle.teams.map(t => [t.id,t.name]));
  const status = bundle.tournament.status;
  const label = progress.finished ? 'Completed' : progress.review ? 'Ready for review'
    : ({draft:'Draft',published:'Published',pool_play:'Pool play',pool_finalized:'Pools finalized',playoffs:'Playoffs',completed:'Completed'})[status];
  const shared = {names, busy, edit, scores: groupScoresByMatch([...bundle.scores, ...bundle.playoffScores ?? []])};
  return <article className="white-card center-division">
    <div className="card-heading"><h3>{bundle.competitionDivisionName}</h3><span className={progress.review ? 'status-tag live' : 'subtle-tag'}>{label}</span></div>
    <p className="section-desc">{progress.completed} of {progress.total} matches complete · <button className="text-link" onClick={() => open({tab:'overview'})}>View division</button></p>
    {progress.review && <button className="button button-primary" onClick={() => open({tab:'playoffs'})}>{bundle.divisions.length ? 'Review pools & finalize playoffs' : 'Review final standings'}</button>}
    {progress.pools.map(({pool, actions, open: round, blocksLater, remaining}) => <section key={pool.id}>
      <div className="center-group"><h4>{pool.label}</h4><button className="text-link" onClick={() => open({tab:'pools',poolId:pool.id})}>Pool schedule</button></div>
      <p>{!actions.length ? 'No matches scheduled' : remaining === 0 ? 'All results entered'
        : 'Round ' + round + ' · ' + remaining + (remaining === 1 ? ' match' : ' matches') + (blocksLater ? ' before the next round opens' : ' outstanding')}</p>
      <MatchList actions={actions} {...shared}/>
    </section>)}
    {progress.brackets.map(({bracket,champion,finished,actions,stages}) => <section key={bracket.id}>
      <div className="center-group"><h4>{bracket.name}</h4><button className="text-link" onClick={() => open({tab:'playoffs',bracketId:bracket.id})}>View bracket</button></div>
      <p>{champion ? 'Champion · ' + (names.get(champion) ?? 'Team unavailable') : finished ? 'Bracket complete'
        : stages.length ? stages.join(' · ') : 'Awaiting bracket generation'}</p>
      <MatchList actions={actions} {...shared}/>
    </section>)}
  </article>;
}

export function ControlCenter({active, busy, onOpen, renderEditor}: Props) {
  const [others, setOthers] = useState<TournamentBundle[]>([]);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<{divisionId: string; match: TeamFixture} | null>(null);
  const divisions = active.competitionDivisions ?? [];
  // The active bundle already refreshes on save and on the visible-page poll.
  // Sibling reads run only while the organizer has this tab open.
  useEffect(() => {
    let cancelled = false;
    const siblings = (active.competitionDivisions ?? []).filter(d => d.id !== active.selectedCompetitionDivisionId);
    Promise.all(siblings.map(d => getTournament(active.tournament.id, d.id))).then(values => {
      if (!cancelled) { setOthers(values); setFailed(false); }
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [active, retry]);
  const cards = useMemo(() => {
    const bundles = [active,...others];
    return divisions.flatMap(d => {
      const bundle = bundles.find(b => b.selectedCompetitionDivisionId === d.id);
      return bundle ? [{id:d.id,bundle,progress:divisionProgress(bundle)}] : [];
    });
  }, [active, others, divisions]);
  const ready = cards.length === divisions.length;
  const finished = cards.filter(c => c.progress.finished).length;
  const review = cards.filter(c => c.progress.review).length;
  const count = (value: (c: typeof cards[number]) => number) => cards.reduce((sum,c) => sum + value(c),0);
  const editingBundle = cards.find(c => c.id === editing?.divisionId)?.bundle;
  return <section className="control-center" aria-label="Organizer Control Center">
    <header className="white-card center-overview"><div className="card-heading"><h2>Organizer Control Center</h2>
      {ready && <span className="subtle-tag">{finished === divisions.length ? 'Completed' : divisions.every(d => d.status === 'draft') ? 'Draft'
        : divisions.every(d => ['draft','published'].includes(d.status)) ? 'Upcoming' : 'In progress'}</span>}</div>
      {ready ? <><dl>{Object.entries({'Teams':count(c => c.bundle.teams.length),'Divisions':divisions.length,'Pools':count(c => c.bundle.pools.length),
        'Matches complete':count(c => c.progress.completed) + ' / ' + count(c => c.progress.total)}).map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <p>{review > 0 && <strong>{review} ready for review · </strong>}{finished} of {divisions.length} divisions complete</p></> : !failed && <p role="status">Loading tournament progress…</p>}
      {failed && <p role="alert">Some divisions could not refresh. Displayed results may be out of date. <button className="text-link" onClick={() => setRetry(n => n+1)}>Retry</button></p>}
    </header>
    <div className="center-divisions">{cards.map(({id,bundle,progress}) => <DivisionCard key={id} bundle={bundle} progress={progress} busy={busy}
      open={target => onOpen(id,target)} edit={match => setEditing({divisionId:id,match})}/>)}</div>
    {editing && editingBundle && renderEditor(editingBundle, editing.match, () => setEditing(null))}
  </section>;
}
