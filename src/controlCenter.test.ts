import { expect, it } from 'vitest';
import { createBundle } from './engine';
import { divisionProgress } from './controlCenter';
import type { PlayoffMatch } from './types';

function tournament() {
  return createBundle({name:'City Cup',sport:'Volleyball',startsOn:'',teamNames:['A','B','C','D','E','F','G','H'],
    poolCount:2, poolSets:1, targetPoints:21, winByTwo:true, seedMode:'snake',
    playoffBrackets:[{name:'Gold',format:'double',bracketReset:true},{name:'Silver',format:'single',bracketReset:false}]});
}

it('tracks independent pool rounds, organizer overrides and readiness for review', () => {
  const bundle = tournament();
  bundle.tournament.status = 'pool_play';
  const first = bundle.pools[0];
  for (const m of bundle.matches) if (m.pool_id === first.id && m.round_number === 1) m.status = 'completed';
  let p = divisionProgress(bundle);
  expect(p.pools.map(pool => pool.open)).toEqual([2,1]);
  expect(p.pools[0].blocksLater).toBe(true);
  expect(p.pools[0].actions.find(a => a.match.round_number === 3)).toMatchObject({lock:null,override:true});
  expect(p.review).toBe(false);
  bundle.matches.forEach(m => { m.status = 'completed'; });
  expect(divisionProgress(bundle)).toMatchObject({review:true,finished:false,completed:bundle.matches.length});
  bundle.tournament.status = 'completed';
  p = divisionProgress(bundle);
  expect(p.finished).toBe(true);
  expect(p.pools[0].actions[0].lock).toBeTruthy();
});

it('counts playable fixtures, tracks separate bracket stages and reports champions', () => {
  const b = tournament();
  b.tournament.status = 'playoffs';
  const [gold,silver] = b.divisions;
  gold.status = 'active'; silver.status = 'completed';
  const game: PlayoffMatch = {id:'one',bracket_id:gold.id,tournament_id:b.tournament.id,division_id:'open',
    status:'scheduled',playoff_phase:'lower',sequence:201,round_number:1,team_a_id:'A',team_b_id:'B'};
  b.playoffMatches = [game, {...game,id:'bye',status:'bye'}, {...game,id:'reset',playoff_phase:'reset',team_b_id:null},
    {...game,id:'silver',bracket_id:silver.id,status:'completed',playoff_phase:'upper'}];
  b.playoffScores = [{match_id:'silver',set_number:1,score_a:21,score_b:12}];
  let p = divisionProgress(b);
  expect(p.total).toBe(b.matches.length+2);
  expect(p.completed).toBe(1);
  expect(p.brackets[0].stages).toEqual(['Lower round 2']);
  expect(p.brackets[1].champion).toBe('A');
  expect(p.finished).toBe(false);
  game.status='forfeit'; gold.status='completed'; gold.champion_team_id='B';
  p=divisionProgress(b);
  expect(p.finished).toBe(true);
  expect(p.completed).toBe(2);
});
