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

it('loads five siblings in eight requests, including metadata, and keeps rows with their division', async () => {
  vi.stubEnv('VITE_SUPABASE_URL','https://fixture.supabase.co');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY','fixture-key');
  const divisions = Array.from({length:6}, (_,i)=>({id:'div-'+i,name:'Division '+i,sort_order:i,status:'pool_play'}));
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const table = url.pathname.split('/').pop()!;
    requests.push(table);
    let data: unknown = [];
    if (table === 'competition_divisions') data = divisions;
    if (table === 'tournaments') data = {id:'cup',name:'Test Cup',owner_id:'owner'};
    if (table === 'teams') {
      const ids = url.searchParams.get('division_id') ?? '';
      data = divisions.filter(d=>ids.includes(d.id)).map(d=>({id:'team-'+d.id,division_id:d.id}));
    }
    return new Response(JSON.stringify(data), {headers:{'Content-Type':'application/json'}});
  });
  const {getTournament,getSiblingTournaments} = await import('./repository');
  const active = await getTournament('cup','div-0');
  expect(requests).toHaveLength(9);
  requests.length = 0;
  // Reproduce the previous Control Center request pattern with the same rows.
  await Promise.all(divisions.slice(1).map(d=>getTournament('cup',d.id)));
  expect(requests).toHaveLength(45);
  requests.length = 0;
  const siblings = await getSiblingTournaments(active);
  expect(requests).toHaveLength(8);
  expect(requests).not.toContain('tournaments');
  expect(siblings.map(b=>b.teams.map(t=>t.id))).toEqual(divisions.slice(1).map(d=>['team-'+d.id]));
});

it('paginates organizer tournaments beyond 1000 while including the first division settings', async () => {
  vi.stubEnv('VITE_SUPABASE_URL','https://fixture.supabase.co');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY','fixture-key');
  const rows = Array.from({length:1001}, (_,i)=>({id:'cup-'+i,status:'draft',competition_divisions:[{pool_count:3,pool_sets:1}]}));
  const tables: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    tables.push(url.pathname.split('/').pop()!);
    expect(url.searchParams.get('competition_divisions.limit')).toBe('1');
    const offset = Number(url.searchParams.get('offset'));
    return new Response(JSON.stringify(rows.slice(offset,offset+500)), {headers:{'Content-Type':'application/json'}});
  });
  const {listTournaments} = await import('./repository');
  const all = await listTournaments('owner');
  expect(all).toHaveLength(1001);
  expect(all[1000]).toMatchObject({id:'cup-1000',pool_count:3,pool_sets:1});
  expect(tables).toEqual(['tournaments','tournaments','tournaments']);
});
