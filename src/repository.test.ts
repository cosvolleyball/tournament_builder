import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('loads paginated matches with their scores and keeps unplayed matches and playoff scores separate', async () => {
  vi.stubEnv('VITE_SUPABASE_URL','https://fixture.supabase.co');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY','fixture-key');
  const tables: string[] = [];
  const match = (id: string, scored: boolean) => ({
    id, set_scores: scored ? [{match_id:id,set_number:1,score_a:25,score_b:18}] : [],
  });
  const fixtures = Array.from({length:501}, (_,i)=>match('pool-'+i,i!==0));
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const table = url.pathname.split('/').pop()!;
    tables.push(table);
    let data: unknown = [];
    if (table === 'tournaments') data = {id:'event'};
    if (table === 'competition_divisions') data = [{id:'division'}];
    if (table === 'matches') {
      expect(url.searchParams.get('select')).toContain('set_scores(match_id,set_number,score_a,score_b)');
      const offset = Number(url.searchParams.get('offset'));
      data = url.searchParams.get('stage') === 'eq.pool'
        ? fixtures.slice(offset,offset+500) : [match('playoff',true)];
    }
    return new Response(JSON.stringify(data), {headers:{'Content-Type':'application/json'}});
  });
  const { getTournament } = await import('./repository');
  const result = await getTournament('event');
  expect(result.matches).toHaveLength(501);
  expect(result.scores).toHaveLength(500);
  expect(result.playoffScores?.map(s=>s.match_id)).toEqual(['playoff']);
  expect(tables.filter(t=>t==='matches')).toHaveLength(3);
  expect(tables).not.toContain('set_scores');
});
