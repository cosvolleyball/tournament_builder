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
  const rows = await readAllPages((start, end) => db.from('tournaments')
    .select('*,competition_divisions(pool_count,pool_sets)')
    .eq('owner_id', userId).order('created_at', { ascending: false }).order('id')
    .order('sort_order', {referencedTable:'competition_divisions'})
    .limit(1, {referencedTable:'competition_divisions'}).range(start, end));
  return rows.map(row => ({...asUiTournament(row, row.competition_divisions?.[0]), status:row.status}));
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
  const [tournamentResult, compDivisions] = await Promise.all([
    db.from('tournaments').select('*').eq('id', id).single(),
    readCompetitionDivisions(id),
  ]);
  check(tournamentResult.error);
  const chosen = divisionId
    ? compDivisions.find(division => division.id === divisionId)
    : compDivisions[0];
  if (!chosen) throw new Error('Competition division not found in this tournament.');
  const [bundle] = await loadDivisionBundles(tournamentResult.data, compDivisions, [chosen]);
  return bundle;
}

function readCompetitionDivisions(id: string) {
  return readAllPages((start, end) => requireDb().from('competition_divisions').select('*')
    .eq('tournament_id', id).order('sort_order').order('id').range(start, end));
}

/** Read siblings together while preserving the same server-side RLS as a division detail load. */
export async function getSiblingTournaments(active: TournamentBundle): Promise<TournamentBundle[]> {
  if ((active.competitionDivisions?.length ?? 0) <= 1) return [];
  const divisions = await readCompetitionDivisions(active.tournament.id);
  const siblings = divisions.filter(row => row.id !== active.selectedCompetitionDivisionId);
  const bundles: TournamentBundle[] = [];
  // Bound the size of the PostgREST division_id filter in large tournaments.
  for (let offset = 0; offset < siblings.length; offset += 25) {
    bundles.push(...await loadDivisionBundles(active.tournament, divisions, siblings.slice(offset, offset+25)));
  }
  return bundles;
}

async function loadDivisionBundles(tournament: Tournament, compDivisions: any[], selected: any[]): Promise<TournamentBundle[]> {
  const db = requireDb();
  const ids = selected.map(row => row.id);
  const byDivision = (table: string, fields = '*') => {
    const query = db.from(table).select(fields);
    return ids.length === 1 ? query.eq('division_id', ids[0]) : query.in('division_id', ids);
  };
  const matchFields = 'id,tournament_id,division_id,pool_id,bracket_id,team_a_id,team_b_id,round_number,sequence,status,playoff_phase,set_scores(match_id,set_number,score_a,score_b)';
  const [teams, pools, memberships, matches, brackets, rules, playoffs] = await Promise.all([
    readAllPages((start,end) => byDivision('teams').order('seed').order('id').range(start,end)),
    readAllPages((start,end) => byDivision('pools').order('sort_order').order('id').range(start,end)),
    readAllPages((start,end) => byDivision('pool_teams').order('pool_id').order('team_id').range(start,end)),
    readAllPages((start,end) => byDivision('matches', matchFields).eq('stage','pool')
      .order('sequence').order('id').order('set_number', {referencedTable:'set_scores'}).range(start,end)),
    readAllPages((start,end) => byDivision('playoff_brackets').order('sort_order').order('id').range(start,end)),
    readAllPages((start,end) => byDivision('playoff_round_rules').order('round_number').order('bracket_id').range(start,end)),
    readAllPages((start,end) => byDivision('matches', matchFields).eq('stage','playoff')
      .order('round_number').order('sequence').order('id').order('set_number', {referencedTable:'set_scores'}).range(start,end)),
  ]);
  return selected.map(chosen => {
    const rows = (all: any[]) => ids.length === 1 ? all : all.filter(row => row.division_id === chosen.id);
    return makeDivisionBundle(tournament, compDivisions, chosen, rows(teams), rows(pools),
      rows(memberships), rows(matches), rows(brackets), rows(rules), rows(playoffs));
  });
}

function makeDivisionBundle(tournament: Tournament, compDivisions: any[], chosen: any,
  teamRows: any[], poolRows: any[], poolTeamRows: any[], rawMatches: any[],
  bracketRows: any[], ruleRows: any[], rawPlayoffs: any[]): TournamentBundle {
  const scoreRows = rawMatches.flatMap(match => match.set_scores);
  const playoffScoreRows = rawPlayoffs.flatMap(match => match.set_scores);

  const teams: Team[] = teamRows.map(row => ({
    id: row.id, tournament_id: row.tournament_id, name: row.name, seed: row.seed,
  }));
  const pools: Pool[] = poolRows.map(row => ({
    id: row.id, tournament_id: row.tournament_id, label: row.label, sort_order: row.sort_order,
    scoring_override: row.scoring_override ?? false,
    target_points: row.target_points ?? null,
    win_by_two: row.win_by_two ?? null,
    point_cap: row.point_cap ?? null,
  }));
  const poolTeams: PoolTeam[] = poolTeamRows.map(row => ({
    tournament_id: row.tournament_id, pool_id: row.pool_id, team_id: row.team_id,
  }));
  const matches: Match[] = rawMatches.map(row => ({
    id: row.id, tournament_id: row.tournament_id, pool_id: row.pool_id,
    team_a_id: row.team_a_id, team_b_id: row.team_b_id,
    round_number: row.round_number, sequence: row.sequence, status: row.status,
  }));
  const divisions: Division[] = bracketRows.map(row => ({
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
  const roundRules: PlayoffRoundRule[] = ruleRows.map(row => ({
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
      id: division.id, tournament_id: tournament.id, name: division.name,
      sort_order: division.sort_order, status: division.status,
    })),
  };
}

/** The reviewed division, including its complete schedule, commits in one RPC. */
async function saveDivision(bundle: TournamentBundle, existingTournamentId: string | null): Promise<string> {
  const { data, error } = await requireDb().rpc('create_tournament_division', {
    p_bundle: bundle, p_existing_tournament_id: existingTournamentId,
  });
  check(error);
  return data;
}

export async function createTournament(bundle: TournamentBundle, userId: string | null): Promise<void> {
  if (demoMode) { writeDemo([bundle, ...demoBundles()]); return; }
  if (!userId) throw new Error('Sign in before creating a tournament.');
  await saveDivision(bundle, null);
}

export async function addCompetitionDivision(
  tournamentId: string, bundle: TournamentBundle, userId: string | null,
): Promise<string> {
  if (demoMode) throw new Error('Adding divisions requires Supabase.');
  if (!userId) throw new Error('Sign in before adding a division.');
  return saveDivision(bundle, tournamentId);
}

/** Transition the tournament lifecycle. Alpha UI controls allowed transitions. */
export async function changeStatus(id: string, status: 'published' | 'pool_play'): Promise<void> {
  if (demoMode) {
    const data = demoBundles();
    const result = data.find(b => b.tournament.id === id);
    if (!result) throw new Error('Tournament not found.');
    result.tournament.status = status; writeDemo(data);
    return;
  }
  const { error } = await requireDb().rpc('advance_tournament_phase', {
    p_tournament_id: id, p_status: status,
  });
  check(error);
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
