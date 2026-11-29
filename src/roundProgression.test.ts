import { describe, expect, it } from 'vitest';
import { finalizedSeeds, firstOpenPoolRound, playoffRoundLock } from './roundProgression';
import type { Match, PlayoffMatch } from './types';

function fixture(phase: PlayoffMatch['playoff_phase'], round: number, sequence: number,
  overrides: Partial<PlayoffMatch> = {}): PlayoffMatch {
  return { id: String(sequence), bracket_id: 'gold', division_id: 'open', tournament_id: 't',
    playoff_phase: phase, round_number: round, sequence, team_a_id: 'a', team_b_id: 'b',
    status: 'scheduled', ...overrides };
}

describe('public score progression', () => {
  it('finds the earliest outstanding pool round regardless of fixture order', () => {
    const rounds = [3, 2, 1, 2].map((round_number, i) => ({
      round_number, status: i === 2 ? 'completed' : 'scheduled',
    } as Match));
    expect(firstOpenPoolRound(rounds)).toBe(2);
    expect(firstOpenPoolRound([])).toBe(Infinity);
  });
  it('recovers organizer-approved seeds from shuffled published fixtures and byes', () => {
    const matches = [
      fixture('upper',1,3,{team_a_id:'C',team_b_id:null,status:'bye'}),
      fixture('upper',1,1,{team_a_id:'F',team_b_id:null,status:'bye'}),
      fixture('upper',2,5), fixture('lower',1,101),
      fixture('upper',1,4,{team_a_id:'E',team_b_id:null,status:'bye'}),
      fixture('upper',1,2,{team_a_id:'B',team_b_id:'A'}),
    ];
    expect(finalizedSeeds(matches).map(x=>x.id)).toEqual(['F','C','E','B','A']);
    expect(finalizedSeeds([])).toEqual([]);
  });
  it('keeps brackets and sides independent and ignores terminal fixtures', () => {
    const game = fixture('upper',2,5);
    const earlier = fixture('upper',1,2);
    expect(playoffRoundLock(game,[earlier])).toMatch(/round 1/);
    for (const status of ['bye','forfeit','completed'] as const) {
      expect(playoffRoundLock(game,[{...earlier,status},fixture('lower',1,101),
        {...earlier,bracket_id:'silver'}])).toBeNull();
    }
  });
  it('uses lower stages even when consecutive stages share scoring rules', () => {
    const game=fixture('lower',2,301);
    expect(playoffRoundLock(game,[fixture('lower',2,201)])).toMatch(/lower bracket round 2/);
    expect(playoffRoundLock(game,[fixture('upper',1,2),fixture('lower',2,302)])).toBeNull();
  });
  it('waits for both sides before the grand final and its decision before a reset', () => {
    const grand=fixture('grand',4,1), reset=fixture('reset',5,1);
    expect(playoffRoundLock(grand,[fixture('lower',3,401)])).toMatch(/lower bracket round 4/);
    expect(playoffRoundLock(reset,[grand])).toMatch(/grand final/);
    expect(playoffRoundLock(reset,[{...grand,status:'completed'}])).toBeNull();
  });
});
