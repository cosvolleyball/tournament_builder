/**
 * Tournament Builder data adapter (public beta).
 *
 * The tournament has independent custom competition divisions.
 * Each division owns its teams, pools, matches and playoff brackets.
 *
 * Local demo mode continues to use the v0.1 browser-storage format.
 * Browser-side credentials are limited to the Supabase publishable/anon key;
 * all writes rely on Supabase Auth + database Row Level Security.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readAllPages } from './queryPages';
import type {
  TournamentBundle, Tournament, SetScore,
  Team, Pool, PoolTeam, Match, Division, BracketAssignments, PlayoffMatch, PlayoffRoundRule, RoundRulesByBracket,
} from './types';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
export const supabase: SupabaseClient | null = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, {
      global: {
        fetch: async (input, init) => {
          if (navigator.onLine === false) throw new TypeError('You’re offline. Reconnect and try again.');
          return fetch(input, { ...init, cache: 'no-store' });
        },
      },
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true },
    })
  : null;
export const demoMode = !supabase;
const STORE = 'tournament-builder-demo-v1';

function demoBundles(): TournamentBundle[] {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '[]') as TournamentBundle[]; }
  catch { return []; }
}
function writeDemo(bundles: TournamentBundle[]): void {
  localStorage.setItem(STORE, JSON.stringify(bundles));
}
function requireDb(): SupabaseClient {
  if (!supabase) throw new Error('Supabase is not configured.');
  return supabase;
}
function check(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

/** Map database tournament + settings of one division to the v0.1 UI model. */
function asUiTournament(row: any, settings: any): Tournament {
  return {
    id: row.id, owner_id: row.owner_id, name: row.name, sport: row.sport,
    starts_on: row.starts_on, status: settings?.status ?? row.status, created_at: row.created_at,
    pool_count: settings?.pool_count ?? 1, pool_sets: settings?.pool_sets ?? 2,
    target_points: settings?.target_points ?? 21,
    win_by_two: settings?.win_by_two ?? true,
    point_cap: settings?.point_cap ?? null,
    seed_mode: settings?.seed_mode ?? 'snake',
  };
}

/** List tournaments owned by this authenticated organizer, without exposing drafts. */
export async function listTournaments(userId: string | null): Promise<Tournament[]> {
  if (demoMode) return demoBundles().map(b => b.tournament)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (!userId) return [];
  const db = requireDb();
  const { data, error } = await db.from('tournaments').select('*')
    .eq('owner_id', userId).order('created_at', { ascending: false });
  check(error);
  const rows = data ?? [];
  if (!rows.length) return [];
  const { data: settings, error: divisionError } = await db
    .from('competition_divisions').select('*')
    .in('tournament_id', rows.map(t => t.id)).order('sort_order');
  check(divisionError);
  const firstDivision = new Map<string, any>();
  for (const division of settings ?? []) {
    if (!firstDivision.has(division.tournament_id)) firstDivision.set(division.tournament_id, division);
  }
  return rows.map(row => ({...asUiTournament(row, firstDivision.get(row.id)), status:row.status}));
}

/**
 * Public directory rows deliberately exclude owner IDs and draft tournaments.
 * Supabase RLS remains the actual access-control boundary; the client filter
 * only defines which publicly readable tournament stages appear in the list.
 */
export type PublishedTournament = Pick<
  Tournament, 'id' | 'name' | 'sport' | 'starts_on' | 'status' | 'created_at'
>;

export async function listPublishedTournaments(): Promise<PublishedTournament[]> {
  if (demoMode) {
    return demoBundles().map(({ tournament: t }) => ({
      id: t.id, name: t.name, sport: t.sport, starts_on: t.starts_on,
      status: t.status, created_at: t.created_at,
    })).filter(t => t.status !== 'draft')
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  // The public read policy on `tournaments` exposes only non-draft records.
  // Select only metadata appropriate for an anonymous visitor.
  // Supabase may cap each REST response at 1,000 rows. Fetch successive
  // pages so the directory includes all published tournaments as it grows.
  const published: PublishedTournament[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await requireDb().from('tournaments')
      .select('id,name,sport,starts_on,status,created_at')
      .neq('status', 'draft')
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    check(error);
    const page = (data ?? []) as PublishedTournament[];
    published.push(...page);
    if (page.length < pageSize) break;
  }
  return published;
}

/** Load the requested custom division, or the first one if unspecified. */
export async function getTournament(id: string, divisionId?: string | null): Promise<TournamentBundle> {
  if (demoMode) {
    const result = demoBundles().find(b => b.tournament.id === id);
    if (!result) throw new Error('Tournament not found in this browser.');
    return result;
  }

  const db = requireDb();
  // Fetch tournament metadata and its division list concurrently. They are
  // independent reads, so this saves one network round-trip on detail load.
  const [tournamentResult, divisionResult] = await Promise.all([
    db.from('tournaments').select('*').eq('id', id).single(),
    db.from('competition_divisions').select('*').eq('tournament_id', id)
      .order('sort_order'),
  ]);
  check(tournamentResult.error);
  check(divisionResult.error);
  const tournament = tournamentResult.data;
  const compDivisions = divisionResult.data;
  const chosen = divisionId
    ? compDivisions?.find(division => division.id === divisionId)
    : compDivisions?.[0];
  if (!chosen) throw new Error('Competition division not found in this tournament.');

  // Independent division records (including both pool and playoff fixtures)
  // load in the same batch instead of fetching playoff fixtures afterward.
  // Page by match. Each match embeds at most five set scores, including an
  // empty array for unplayed matches. Both reads use the caller’s RLS policies.
  const matchFields = 'id,tournament_id,division_id,pool_id,bracket_id,team_a_id,team_b_id,round_number,sequence,status,playoff_phase,set_scores(match_id,set_number,score_a,score_b)';
  const [teamsResult, poolsResult, poolTeamsResult, rawMatches, bracketsResult, rulesResult, rawPlayoffs] = await Promise.all([
    db.from('teams').select('*').eq('division_id', chosen.id).order('seed'),
    db.from('pools').select('*').eq('division_id', chosen.id).order('sort_order'),
    db.from('pool_teams').select('*').eq('division_id', chosen.id),
    readAllPages((start, end) => db.from('matches').select(matchFields)
      .eq('division_id', chosen.id).eq('stage', 'pool')
      .order('sequence').order('id').order('set_number', {referencedTable: 'set_scores'}).range(start, end)),
    db.from('playoff_brackets').select('*').eq('division_id', chosen.id).order('sort_order'),
    db.from('playoff_round_rules').select('*').eq('division_id', chosen.id).order('round_number'),
    readAllPages((start, end) => db.from('matches').select(matchFields)
      .eq('division_id', chosen.id).eq('stage', 'playoff')
      .order('round_number').order('sequence').order('id').order('set_number', {referencedTable: 'set_scores'}).range(start, end)),
  ]);
  for (const result of [teamsResult, poolsResult, poolTeamsResult, bracketsResult, rulesResult]) check(result.error);

  const scoreRows = rawMatches.flatMap(match => match.set_scores);
  const playoffScoreRows = rawPlayoffs.flatMap(match => match.set_scores);

  const teams: Team[] = (teamsResult.data ?? []).map(row => ({
    id: row.id, tournament_id: row.tournament_id, name: row.name, seed: row.seed,
  }));
  const pools: Pool[] = (poolsResult.data ?? []).map(row => ({
    id: row.id, tournament_id: row.tournament_id, label: row.label, sort_order: row.sort_order,
    scoring_override: row.scoring_override ?? false,
    target_points: row.target_points ?? null,
    win_by_two: row.win_by_two ?? null,
    point_cap: row.point_cap ?? null,
  }));
  const poolTeams: PoolTeam[] = (poolTeamsResult.data ?? []).map(row => ({
    tournament_id: row.tournament_id, pool_id: row.pool_id, team_id: row.team_id,
  }));
  const matches: Match[] = rawMatches.map(row => ({
    id: row.id, tournament_id: row.tournament_id, pool_id: row.pool_id,
    team_a_id: row.team_a_id, team_b_id: row.team_b_id,
    round_number: row.round_number, sequence: row.sequence, status: row.status,
  }));
  const divisions: Division[] = (bracketsResult.data ?? []).map(row => ({
    id: row.id, tournament_id: row.tournament_id, name: row.name,
    format: row.format, bracket_reset: row.bracket_reset, sort_order: row.sort_order, status: row.status, champion_team_id: row.champion_team_id ?? null,
  }));
  const scores: SetScore[] = scoreRows.map(row => ({
    match_id: row.match_id, set_number: row.set_number, score_a: row.score_a, score_b: row.score_b,
  }));
  const playoffMatches: PlayoffMatch[] = rawPlayoffs.map(row => ({
    id: row.id, tournament_id: row.tournament_id, division_id: row.division_id,
    bracket_id: row.bracket_id, team_a_id: row.team_a_id, team_b_id: row.team_b_id,
    round_number: row.round_number, sequence: row.sequence, status: row.status,
    playoff_phase: row.playoff_phase ?? 'upper',
  }));
  const playoffScores: SetScore[] = playoffScoreRows.map(row => ({
    match_id: row.match_id, set_number: row.set_number,
    score_a: row.score_a, score_b: row.score_b,
  }));
  const roundRules: PlayoffRoundRule[] = (rulesResult.data ?? []).map(row => ({
    bracket_id:row.bracket_id, round_number:row.round_number,
    best_of:row.best_of as 1|3|5,
    target_points:row.target_points, win_by_two:row.win_by_two,point_cap:row.point_cap,
    decider_target_points:row.decider_target_points,
    decider_win_by_two:row.decider_win_by_two, decider_point_cap:row.decider_point_cap,
  }));
  return {
    tournament: asUiTournament(tournament, chosen), teams, pools,
    poolTeams, matches, scores, divisions, playoffMatches, playoffScores,roundRules,
    selectedCompetitionDivisionId: chosen.id,
    competitionDivisionName: chosen.name,
    competitionDivisions: (compDivisions ?? []).map(division => ({
      id: division.id, tournament_id: id, name: division.name,
      sort_order: division.sort_order, status: division.status,
    })),
  };
}

/**
 * Persist a new tournament with its first organizer-named competition division.
 * Insertion order follows foreign key dependencies. If anything fails,
 * removing the parent tournament cascades all child records.
 *
 * Known limitation: these inserts are not a single server-side transaction.
 * The cleanup path removes the parent tournament if a child insert fails.
 */
export async function createTournament(bundle: TournamentBundle, userId: string | null): Promise<void> {
  if (demoMode) { writeDemo([bundle, ...demoBundles()]); return; }
  if (!userId) throw new Error('Sign in before creating a tournament.');
  const db = requireDb();
  const t = bundle.tournament;
  const newDivisionId = crypto.randomUUID();
  const { error: tError } = await db.from('tournaments').insert({
    id: t.id, owner_id: userId, name: t.name, sport: t.sport,
    starts_on: t.starts_on, status: t.status, created_at: t.created_at,
  });
  check(tError);

  try {
    const { error: dError } = await db.from('competition_divisions').insert({
      id: newDivisionId, tournament_id: t.id, name: bundle.competitionDivisionName ?? 'Open', sort_order: 0,
      status: 'draft', pool_count: t.pool_count, pool_sets: t.pool_sets,
      target_points: t.target_points, win_by_two: t.win_by_two,
      point_cap: t.point_cap ?? null, seed_mode: t.seed_mode,
    });
    check(dError);

    // Insert one table at a time, in foreign-key order. Using explicit table
    // names also lets Supabase's TypeScript API check each row's shape, rather
    // than combining incompatible row types into a union in a generic loop.
    const teams = bundle.teams.map(row => ({ ...row, division_id: newDivisionId }));
    if (teams.length) {
      const { error } = await db.from('teams').insert(teams);
      check(error);
    }

    const pools = bundle.pools.map(row => ({ ...row, division_id: newDivisionId }));
    if (pools.length) {
      const { error } = await db.from('pools').insert(pools);
      check(error);
    }

    const assignments = bundle.poolTeams.map(row => ({
      ...row, division_id: newDivisionId,
    }));
    if (assignments.length) {
      const { error } = await db.from('pool_teams').insert(assignments);
      check(error);
    }

    const brackets = bundle.divisions.map(row => ({
      ...row, division_id: newDivisionId, status: 'draft',
    }));
    if (brackets.length) {
      const { error } = await db.from('playoff_brackets').insert(brackets);
      check(error);
    }

    const matches = bundle.matches.map(row => ({
      ...row, division_id: newDivisionId, stage: 'pool', bracket_id: null,
    }));
    if (matches.length) {
      const { error } = await db.from('matches').insert(matches);
      check(error);
    }
  } catch (cause) {
    const { error: cleanupError } = await db.from('tournaments').delete().eq('id', t.id);
    if (cleanupError) throw new Error(
      `Setup failed and cleanup also failed: ${cleanupError.message}; original error: ${String(cause)}`
    );
    throw cause;
  }
}

/** Add a fully independent custom division to a DRAFT tournament.
 * Existing tournament data and divisions are untouched on failure.
 */
export async function addCompetitionDivision(
  tournamentId: string, bundle: TournamentBundle, userId: string | null,
): Promise<string> {
  if (demoMode) throw new Error('Adding divisions requires Supabase.');
  if (!userId) throw new Error('Sign in before adding a division.');
  const db = requireDb();
  const { data: parent, error: parentError } = await db.from('tournaments')
    .select('id,owner_id,status').eq('id', tournamentId).single();
  check(parentError);
  if (!parent || parent.owner_id !== userId || parent.status !== 'draft') {
    throw new Error('Only the owner can add divisions before the tournament is published.');
  }
  const { data: existing, error: listError } = await db.from('competition_divisions')
    .select('name,sort_order').eq('tournament_id', tournamentId).order('sort_order');
  check(listError);
  const name = (bundle.competitionDivisionName ?? '').trim();
  if (!name || name.length > 100) throw new Error('Enter a division name (1–100 characters).');
  if ((existing ?? []).some(row => row.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error('Division names must be unique within a tournament.');
  }
  const nextOrder = Math.max(-1,...(existing ?? []).map(row => row.sort_order)) + 1;
  const divisionId = crypto.randomUUID();
  const { error: insertError } = await db.from('competition_divisions').insert({
    id: divisionId, tournament_id: tournamentId, name, sort_order: nextOrder,
    status: 'draft', pool_count: bundle.tournament.pool_count,
    pool_sets: bundle.tournament.pool_sets, target_points: bundle.tournament.target_points,
    win_by_two: bundle.tournament.win_by_two,
    point_cap: bundle.tournament.point_cap ?? null,
    seed_mode: bundle.tournament.seed_mode,
  });
  check(insertError);

  try {
    const teams = bundle.teams.map(row => ({...row,tournament_id:tournamentId,division_id:divisionId}));
    const pools = bundle.pools.map(row => ({...row,tournament_id:tournamentId,division_id:divisionId}));
    const poolTeams = bundle.poolTeams.map(row => ({...row,tournament_id:tournamentId,division_id:divisionId}));
    const brackets = bundle.divisions.map(row => ({...row,tournament_id:tournamentId,division_id:divisionId,status:'draft'}));
    const matches = bundle.matches.map(row => ({...row,tournament_id:tournamentId,division_id:divisionId,stage:'pool',bracket_id:null}));
    // Insert each row type into its specific table. Keeping the table name
    // literal prevents TypeScript from mixing the different row shapes.
    if (teams.length) check((await db.from('teams').insert(teams)).error);
    if (pools.length) check((await db.from('pools').insert(pools)).error);
    if (poolTeams.length) check((await db.from('pool_teams').insert(poolTeams)).error);
    if (brackets.length) check((await db.from('playoff_brackets').insert(brackets)).error);
    if (matches.length) check((await db.from('matches').insert(matches)).error);
    return divisionId;
  } catch (cause) {
    const {error: cleanupError} = await db.from('competition_divisions').delete().eq('id',divisionId);
    if (cleanupError) throw new Error(`Division creation failed; cleanup failed too: ${cleanupError.message}; original: ${String(cause)}`);
    throw cause;
  }
}

/** Transition the tournament lifecycle. Alpha UI controls allowed transitions. */
export async function changeStatus(id: string, status: 'published' | 'pool_play', divisionId?: string): Promise<void> {
  if (demoMode) {
    const data = demoBundles();
    const result = data.find(b => b.tournament.id === id);
    if (!result) throw new Error('Tournament not found.');
    result.tournament.status = status; writeDemo(data);
    return;
  }
  const db = requireDb();
  if (status === 'pool_play' && !divisionId) throw new Error('Select a division before starting pool play.');
  const previous = status === 'published' ? 'draft' : 'published';
  // The parent status controls visibility. Advance only from the expected
  // status so a late click cannot reset an already active tournament.
  const { error } = await db.from('tournaments').update({status}).eq('id',id).eq('status',previous);
  check(error);
  // Publish schedules together; start pool play only in the selected division.
  const query = db.from('competition_divisions').update({status}).eq('tournament_id',id).eq('status',previous);
  const { error: divisionError } = await (status === 'pool_play' ? query.eq('id',divisionId!) : query);
  check(divisionError);
}

/** Persist full pool results atomically via the SQL function from database v0.2. */
export async function submitScore(
  id: string,
  matchId: string,
  scores: SetScore[],
  publicEntry = false,
): Promise<void> {
  if (demoMode) {
    const data = demoBundles();
    const bundle = data.find(b => b.tournament.id === id);
    if (!bundle) throw new Error('Tournament not found.');
    const match = bundle.matches.find(m => m.id === matchId);
    if (!match) throw new Error('Match not found.');
    bundle.scores = [...bundle.scores.filter(s => s.match_id !== matchId), ...scores];
    match.status = 'completed';
    if (bundle.tournament.status === 'published') bundle.tournament.status = 'pool_play';
    writeDemo(data);
    return;
  }
  // Public visitors may submit only a FIRST score. Organizers use the existing
  // authenticated RPC, which can correct a recorded score. Server-side SQL
  // validates the match state; hiding a button is not a security boundary.
  const rpcName = publicEntry ? 'submit_public_pool_result' : 'submit_pool_result';
  const { error } = await requireDb().rpc(rpcName, {
    p_match_id: matchId,
    p_scores: scores.map(s => ({
      set_number: s.set_number, score_a: s.score_a, score_b: s.score_b,
    })),
  });
  check(error);
}

/** Removes one tournament and all children via database foreign-key cascades. */
export async function deleteTournament(id: string): Promise<void> {
  if (demoMode) { writeDemo(demoBundles().filter(b => b.tournament.id !== id)); return; }
  const { error } = await requireDb().from('tournaments').delete().eq('id', id);
  check(error);
}


/**
 * Organizer-only, transactional pool finalization and bracket generation.
 * The server validates the owner, all completed pool scores, all team IDs,
 * and every bracket configuration. The client preview is NOT authoritative.
 */
export async function finalizePoolAndCreatePlayoffs(
  bundle: TournamentBundle,
  assignments: BracketAssignments,
  roundRules: RoundRulesByBracket,
  requireNoByes = false,
): Promise<void> {
  if (demoMode) {
    // Local demo supports preview only, not a fake persisted playoff engine.
    throw new Error('Bracket finalization requires the connected Supabase project.');
  }
  if (!bundle.selectedCompetitionDivisionId) throw new Error('No competition division selected.');
  const { error } = await requireDb().rpc('finalize_one_competition_division', {
    p_tournament_id: bundle.tournament.id,
    p_division_id: bundle.selectedCompetitionDivisionId,
    p_require_no_byes: requireNoByes,
    p_assignments: assignments,
    p_round_rules: roundRules,
  });
  check(error);
}

/**
 * Score an entire playoff series atomically. Public visitors can submit only
 * an unfinished match. Supabase validates per-round rules and advances winner.
 */
export async function submitPlayoffScore(matchId:string,scores:SetScore[]):Promise<void> {
  if (demoMode) throw new Error('Playoff scoring requires Supabase.');
  const {error}=await requireDb().rpc('submit_public_playoff_series',{
    p_match_id:matchId,
    p_scores:scores.map(s=>({set_number:s.set_number,score_a:s.score_a,score_b:s.score_b})),
  });
  check(error);
}

/** Only an authenticated tournament owner can correct completed playoff sets. */
export async function correctPlayoffScore(matchId:string,scores:SetScore[]):Promise<void> {
  if (demoMode) throw new Error('Playoff corrections require Supabase.');
  const {error}=await requireDb().rpc('correct_playoff_series',{
    p_match_id:matchId,
    p_scores:scores.map(s=>({set_number:s.set_number,score_a:s.score_a,score_b:s.score_b})),
  });
  check(error);
}
