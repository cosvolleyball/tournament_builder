import { describe, expect, it } from 'vitest';
import { readAllPages } from './queryPages';

/** Supabase's default API maximum is 1,000 rows per response. */
const CAP = 1000;

describe('paginated tournament queries', () => {
  it('reads all 2,016 pool matches rather than stopping at the first 1,000', async () => {
    const source = Array.from({length: 2016}, (_, id) => ({id}));
    const calls: number[] = [];
    const rows = await readAllPages(async (start, end) => {
      calls.push(start);
      return {data: source.slice(start, Math.min(end+1, start+CAP)), error: null};
    });
    expect(rows).toEqual(source);
    expect(calls).toEqual([0,500,1000,1500,2000]);
  });

  it.each([[528, 1056], [2016, 4032]])('preserves embedded scores across %i fixtures', async (matches, scores) => {
    const source = Array.from({length: matches}, (_, id) => ({
      id, set_scores: [1,2].map(set_number => ({match_id: id,set_number})),
    }));
    const result = await readAllPages(async (start,end) => ({
      data: source.slice(start, Math.min(end+1,start+CAP)), error: null,
    }));
    expect(result).toEqual(source);
    expect(result.flatMap(m => m.set_scores)).toHaveLength(scores);
  });

  it('propagates a real database error instead of returning partial results', async () => {
    await expect(readAllPages(async () => ({data:null,error:{message:'permission denied'}})))
      .rejects.toThrow('permission denied');
  });
});
