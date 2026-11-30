import { describe, expect, it } from 'vitest';
import { createBundle } from './engine';
import { playoffScoreLock, poolScoreLock } from './roundProgression';
import { teamProgress } from './teamProgress';
import type { DivisionFormat, PlayoffMatch, TournamentBundle } from './types';

function tournament(format: DivisionFormat = 'double'): TournamentBundle {
  const bundle = createBundle({ name:'Cup', sport:'Volleyball', startsOn:'', divisionName:'Open',
    teamNames:['A','B','C','D'], poolCount:1, poolSets:1, targetPoints:21, winByTwo:true, seedMode:'snake',
    playoffBrackets:[{name:'Summit',format,bracketReset:true}] });
  bundle.tournament.status = 'playoffs';
  bundle.divisions[0].status = 'active';
  bundle.playoffMatches = [];
  bundle.playoffScores = [];
  return bundle;
}
function game(b: TournamentBundle, phase: PlayoffMatch['playoff_phase'], round: number, patch: Partial<PlayoffMatch> = {}) {
  const m: PlayoffMatch = {id:'m'+b.playoffMatches!.length,tournament_id:b.tournament.id,
    division_id:'open',bracket_id:b.divisions[0].id,round_number:round,sequence:round,
    team_a_id:'a',team_b_id:'b',status:'scheduled',playoff_phase:phase,...patch};
  b.playoffMatches!.push(m);
  return m;
}
function decide(b: TournamentBundle, m: PlayoffMatch, winsA: boolean) {
  m.status = 'completed';
  b.playoffScores = [...b.playoffScores!.filter(s=>s.match_id!==m.id),
    {match_id:m.id,set_number:1,score_a:winsA?21:15,score_b:winsA?15:21}];
}

describe('Find My Team progression', () => {
  it('separates team pool completion, approval, finalized exclusion and pool-only completion', () => {
    const b=tournament(), id=b.teams[0].id;
    b.tournament.status='pool_play';
    for (const m of b.matches.filter(m=>[m.team_a_id,m.team_b_id].includes(id))) m.status='completed';
    expect(teamProgress(b,id).status).toMatch(/Other pool matches/);
    for (const m of b.matches) m.status='completed';
    expect(teamProgress(b,id).status).toMatch(/approval and playoff seeding/);
    b.tournament.status='playoffs';
    expect(teamProgress(b,id).status).toMatch(/Waiting for finalized/);
    game(b,'upper',1);
    expect(teamProgress(b,id).status).toMatch(/Did not qualify/);
    b.divisions=[]; b.tournament.status='completed';
    const progress=teamProgress(b,id);
    expect(progress.status).toMatch(/Pool-only competition complete/);
    expect(progress.recent).toHaveLength(3);
  });
  it('waits through a bye and an undecided forfeit, then respects a recorded forfeit winner', () => {
    const b=tournament('single'), m=game(b,'upper',1,{status:'bye',team_b_id:null});
    expect(teamProgress(b,'a').status).toMatch(/Waiting/);
    m.team_b_id='b'; m.status='forfeit';
    expect(teamProgress(b,'a').status).toMatch(/confirm the forfeit/);
    decide(b,m,false);m.status='forfeit';
    expect(teamProgress(b,'a').status).toMatch(/Eliminated from the Summit/);
    expect(teamProgress(b,'a').recent).toEqual([m]);
  });
  it('recognizes a single-elimination champion from the final and follows corrections', () => {
    const b=tournament('single'), m=game(b,'upper',2);
    b.divisions[0].status='completed';decide(b,m,true);
    expect(teamProgress(b,'a').status).toBe('Summit champion');
    decide(b,m,false);
    expect(teamProgress(b,'b').status).toBe('Summit champion');
    expect(teamProgress(b,'a').status).toMatch(/Eliminated/);
  });
  it('tracks a first loss, a pending opponent, and a deciding lower-bracket loss', () => {
    const b=tournament();decide(b,game(b,'upper',1),false);
    expect(teamProgress(b,'a').status).toMatch(/Advanced to the losers/);
    const lower=game(b,'lower',1,{team_b_id:null,sequence:101});
    expect(teamProgress(b,'a').next?.id).toBe(lower.id);
    expect(playoffScoreLock(b,lower,true)).toMatch(/opponent/);
    lower.team_b_id='c';decide(b,lower,false);
    expect(teamProgress(b,'a').status).toMatch(/Eliminated/);
  });
  it('keeps both finalists alive when a reset is owed, then honors the reset result', () => {
    const b=tournament(), grand=game(b,'grand',3);
    expect(teamProgress(b,'a').status).toMatch(/reset follows/);
    decide(b,grand,false);
    for (const id of ['a','b']) expect(teamProgress(b,id).status).toMatch(/Waiting for the grand-final reset/);
    const reset=game(b,'reset',4);
    expect(playoffScoreLock(b,reset,false)).toBeNull();
    expect(teamProgress(b,'b').next).toEqual(reset);
    decide(b,reset,true);b.divisions[0].champion_team_id='a';
    expect(teamProgress(b,'a').status).toBe('Summit champion');
    expect(teamProgress(b,'b').status).toMatch(/Eliminated/);
  });
  it('ends a no-reset final even when the undefeated team takes its first loss', () => {
    const b=tournament();b.divisions[0].bracket_reset=false;
    decide(b,game(b,'grand',3),false);b.divisions[0].champion_team_id='b';
    expect(teamProgress(b,'a').status).toMatch(/Eliminated/);
    expect(teamProgress(b,'b').status).toBe('Summit champion');
  });
});

describe('shared score access', () => {
  it('keeps public round order and overwrites locked while preserving owner corrections', () => {
    const b=tournament(), m={...b.matches[0],round_number:3};
    expect(poolScoreLock('pool_play',m,false,1)).toMatch(/round 1/);
    expect(poolScoreLock('pool_play',m,true,1)).toBeNull();
    expect(poolScoreLock('draft',m,true,1)).toBeTruthy();
    m.status='completed';
    expect(poolScoreLock('pool_play',m,false,3)).toMatch(/already/);
    expect(poolScoreLock('pool_play',m,true,3)).toBeNull();
    expect(poolScoreLock('completed',m,true,3)).toMatch(/closed/);
  });
  it('gates a ready playoff match by its own bracket and phase only', () => {
    const b=tournament(), first=game(b,'upper',1), late=game(b,'upper',2);
    game(b,'upper',1,{bracket_id:'silver'});game(b,'lower',1,{sequence:101});
    expect(playoffScoreLock(b,late,false)).toMatch(/round 1/);
    expect(playoffScoreLock(b,late,true)).toBeNull();
    decide(b,first,true);
    expect(playoffScoreLock(b,late,false)).toBeNull();
    b.divisions[0].status='completed';
    expect(playoffScoreLock(b,late,true)).toMatch(/not open/);
  });
  it('requires a decided, correctly routed grand final even for the owner', () => {
    const b=tournament(), grand=game(b,'grand',3), reset=game(b,'reset',4);
    for (const owner of [true,false]) expect(playoffScoreLock(b,reset,owner)).toMatch(/reset/);
    decide(b,grand,true);expect(playoffScoreLock(b,reset,true)).toMatch(/reset/);
    decide(b,grand,false);reset.team_b_id='c';expect(playoffScoreLock(b,reset,true)).toMatch(/reset/);
  });
});
