-- A forfeit is terminal for round order. Routing still requires a recorded
-- winning side. A bare status never supplies a team to either downstream slot.
CREATE OR REPLACE FUNCTION private.forfeit_winning_side(p_match_id uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path TO '' AS $$
  SELECT sign(sum(sign(score_a - score_b)))::integer
  FROM public.set_scores WHERE match_id = p_match_id;
$$;
REVOKE ALL ON FUNCTION private.forfeit_winning_side(uuid) FROM PUBLIC, anon, authenticated;

-- Retain the deployed signatures, grants, scoring rules and routing.
CREATE OR REPLACE FUNCTION private.accept_public_pool_result(p_match_id uuid, p_scores jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_match        public.matches%rowtype;
  v_tournament   public.tournaments%rowtype;
  v_division     public.competition_divisions%rowtype;
  v_pool         public.pools%rowtype;
  v_target       integer;
  v_win_two      boolean;
  v_cap          integer;
  v_set          jsonb;
  v_number       integer := 0;
  v_a            integer;
  v_b            integer;
begin
  if p_match_id is null then
    raise exception 'A match is required';
  end if;

  -- Match first, then tournament. This follows the same lock order as the
  -- existing organizer score-correction RPC and avoids deadlocks with it.
  select * into v_match from public.matches m
    where m.id = p_match_id for update;

  if not found or v_match.stage <> 'pool' or v_match.status <> 'scheduled'
     or v_match.team_a_id is null or v_match.team_b_id is null then
    raise exception 'This match is no longer accepting public scores';
  end if;

  select * into v_tournament from public.tournaments t
    where t.id = v_match.tournament_id for update;

  if not found or v_tournament.status = 'draft' then
    raise exception 'Publish this tournament before entering scores';
  end if;

  select * into v_division from public.competition_divisions d
    where d.id = v_match.division_id;

  if not found or v_division.status <> 'pool_play' then
    raise exception 'Pool play for this division is not open';
  end if;

  -- Check after the tournament lock so concurrent accepted results are visible.
  if v_tournament.owner_id is distinct from auth.uid() and exists (
    select 1 from public.matches earlier
    where earlier.pool_id = v_match.pool_id and earlier.division_id = v_match.division_id
      and earlier.stage = 'pool' and earlier.round_number < v_match.round_number
      and earlier.status = 'scheduled'
  ) then
    raise exception 'Complete the earlier rounds in this pool before submitting this score';
  end if;

  select * into v_pool from public.pools where id = v_match.pool_id;
  if not found then raise exception 'Pool not found'; end if;
  v_target := case when v_pool.scoring_override then v_pool.target_points else v_division.target_points end;
  v_win_two := case when v_pool.scoring_override then v_pool.win_by_two else v_division.win_by_two end;
  v_cap := case when v_pool.scoring_override then v_pool.point_cap else v_division.point_cap end;

  if p_scores is null or jsonb_typeof(p_scores) <> 'array'
     or jsonb_array_length(p_scores) <> v_division.pool_sets then
    raise exception 'Exactly % set score(s) are required', v_division.pool_sets;
  end if;

  for v_set in select value from jsonb_array_elements(p_scores) loop
    v_number := v_number + 1;

    if jsonb_typeof(v_set) <> 'object'
       or jsonb_typeof(v_set->'set_number') <> 'number'
       or jsonb_typeof(v_set->'score_a') <> 'number'
       or jsonb_typeof(v_set->'score_b') <> 'number' then
      raise exception 'Invalid score format';
    end if;

    -- Strict integer parsing: reject floats, negatives, non-integer strings,
    -- missing fields, tied scores and unrealistic scores.
    if (v_set->>'set_number') !~ '^[1-5]$'
       or (v_set->>'score_a') !~ '^[0-9]{1,3}$'
       or (v_set->>'score_b') !~ '^[0-9]{1,3}$' then
      raise exception 'Scores must be whole numbers';
    end if;

    v_a := (v_set->>'score_a')::integer;
    v_b := (v_set->>'score_b')::integer;

    if (v_set->>'set_number')::integer <> v_number or v_a = v_b then
      raise exception 'Invalid set number or tied score';
    end if;

    perform private.validate_volleyball_set(v_a,v_b,v_target,v_win_two,v_cap);

    insert into public.set_scores (match_id, set_number, score_a, score_b)
      values (p_match_id, v_number, v_a, v_b);
  end loop;

  update public.matches set status = 'completed'
    where id = p_match_id;

  update public.competition_divisions set status = 'pool_play'
    where id = v_division.id and status in ('draft', 'published');

  insert into private.public_pool_score_audit(match_id, set_scores)
    values (p_match_id, p_scores);
end;
$function$;

CREATE OR REPLACE FUNCTION public.submit_public_playoff_series(p_match_id uuid, p_scores jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  initial public.matches%ROWTYPE;
  m public.matches%ROWTYPE;
  t public.tournaments%ROWTYPE;
  d public.competition_divisions%ROWTYPE;
  b public.playoff_brackets%ROWTYPE;
  link public.playoff_match_links%ROWTYPE;
  winner uuid;
  item jsonb;
  i integer;
BEGIN
  -- Rebuilding a double bracket can touch another ready match. Lock the
  -- parent before either score request holds a fixture lock, then recheck
  -- the originally observed participants after any concurrent advancement.
  SELECT * INTO initial FROM public.matches WHERE id = p_match_id;
  IF NOT FOUND OR initial.stage <> 'playoff' OR initial.status <> 'scheduled'
    OR initial.team_a_id IS NULL OR initial.team_b_id IS NULL THEN
    RAISE EXCEPTION 'This playoff match is not accepting scores';
  END IF;

  SELECT * INTO t FROM public.tournaments WHERE id = initial.tournament_id FOR UPDATE;
  -- SECURITY DEFINER bypasses normal table RLS, so verify visibility explicitly.
  IF NOT FOUND OR t.status IS NULL OR t.status = 'draft' THEN
    RAISE EXCEPTION 'This tournament is not published';
  END IF;

  SELECT * INTO m FROM public.matches WHERE id = initial.id FOR UPDATE;
  IF NOT FOUND OR m.status <> 'scheduled' OR m.bracket_id IS DISTINCT FROM initial.bracket_id
    OR m.team_a_id IS DISTINCT FROM initial.team_a_id OR m.team_b_id IS DISTINCT FROM initial.team_b_id THEN
    RAISE EXCEPTION 'This playoff match is not accepting scores. Refresh the bracket.';
  END IF;

  SELECT * INTO d FROM public.competition_divisions WHERE id = m.division_id;
  IF NOT FOUND OR d.status <> 'playoffs' THEN
    RAISE EXCEPTION 'Playoff score entry is closed for this division';
  END IF;

  SELECT * INTO b FROM public.playoff_brackets WHERE id = m.bracket_id;
  IF NOT FOUND OR b.status <> 'active' OR b.format NOT IN ('single', 'double') THEN
    RAISE EXCEPTION 'This bracket is not currently accepting results';
  END IF;

  IF EXISTS (SELECT 1 FROM public.set_scores WHERE match_id = m.id) THEN
    RAISE EXCEPTION 'A match result already exists; ask the organizer to correct it';
  END IF;

  -- A populated slot must have a resolved source, including for the owner.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT source_match_id FROM public.playoff_match_links WHERE target_match_id = m.id
      UNION ALL
      SELECT source_match_id FROM public.playoff_loser_links WHERE target_match_id = m.id
    ) feed JOIN public.matches source ON source.id = feed.source_match_id
    WHERE source.status = 'scheduled' OR (source.status = 'forfeit'
      AND coalesce(private.forfeit_winning_side(source.id), 0) = 0)
  ) THEN
    RAISE EXCEPTION 'Wait for the matches that supply both participants';
  END IF;
  IF m.playoff_phase = 'reset' AND NOT EXISTS (
    SELECT 1 FROM public.matches grand WHERE grand.bracket_id = m.bracket_id
      AND grand.playoff_phase = 'grand' AND grand.status IN ('completed', 'forfeit')
      AND b.bracket_reset AND grand.team_a_id = m.team_a_id AND grand.team_b_id = m.team_b_id
      AND (SELECT sum(sign(score_b - score_a)) FROM public.set_scores WHERE match_id = grand.id) > 0
  ) THEN
    RAISE EXCEPTION 'The grand final must be decided before a reset';
  END IF;

  -- Lower sequence encodes the logical stage. Its scoring round can span
  -- two stages. Upper and lower advance independently until the grand final.
  IF t.owner_id IS DISTINCT FROM auth.uid() AND EXISTS (
    SELECT 1 FROM public.matches earlier
    WHERE earlier.bracket_id = m.bracket_id AND earlier.status = 'scheduled'
      AND CASE m.playoff_phase
        WHEN 'upper' THEN earlier.playoff_phase = 'upper' AND earlier.round_number < m.round_number
        WHEN 'lower' THEN earlier.playoff_phase = 'lower' AND earlier.sequence / 100 < m.sequence / 100
        WHEN 'grand' THEN earlier.playoff_phase IN ('upper', 'lower')
        ELSE false
      END
  ) THEN
    RAISE EXCEPTION 'Complete the earlier rounds on this side of the bracket before submitting this score';
  END IF;

  winner := private.playoff_series_winner(m.id, p_scores);

  FOR i IN 0..jsonb_array_length(p_scores)-1 LOOP
    item := p_scores->i;
    INSERT INTO public.set_scores(match_id, set_number, score_a, score_b)
    VALUES (m.id, i+1, (item->>'score_a')::integer, (item->>'score_b')::integer);
  END LOOP;

  UPDATE public.matches SET status = 'completed' WHERE id = m.id;
  IF b.format = 'double' THEN
    PERFORM private.advance_double_playoff_result(m.id, winner);
  ELSE
    SELECT * INTO link FROM public.playoff_match_links WHERE source_match_id = m.id;
    IF FOUND THEN
      IF link.target_slot = 'a' THEN
        UPDATE public.matches SET team_a_id = winner
          WHERE id = link.target_match_id AND status = 'scheduled' AND team_a_id IS NULL;
      ELSE
        UPDATE public.matches SET team_b_id = winner
          WHERE id = link.target_match_id AND status = 'scheduled' AND team_b_id IS NULL;
      END IF;
      IF NOT FOUND THEN RAISE EXCEPTION 'Next-round slot is unavailable'; END IF;
    ELSE
      UPDATE public.playoff_brackets SET status = 'completed' WHERE id = b.id;
      IF NOT EXISTS (
        SELECT 1 FROM public.playoff_brackets
        WHERE division_id = m.division_id AND status <> 'completed'
      ) THEN
        UPDATE public.competition_divisions SET status = 'completed' WHERE id = m.division_id;
        PERFORM private.refresh_competition_tournament_status(t.id);
      END IF;
    END IF;
  END IF;

  INSERT INTO private.public_playoff_score_audit(match_id, submitted_scores)
  VALUES (m.id, p_scores);
END;
$function$;

CREATE OR REPLACE FUNCTION private.refresh_double_bracket(p_bracket_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  b public.playoff_brackets%rowtype;
  src public.matches%rowtype;
  dest public.matches%rowtype;
  winlink public.playoff_match_links%rowtype;
  loselink public.playoff_loser_links%rowtype;
  v_winner uuid;
  v_loser uuid;
  v_wins_a integer;
  v_wins_b integer;
  v_changes integer;
  v_rows integer;
  v_pass integer;
  v_grand public.matches%rowtype;
  v_reset public.matches%rowtype;
  v_champion uuid;
  v_need_reset boolean;
begin
  select * into strict b from public.playoff_brackets where id=p_bracket_id;
  if b.format <> 'double' then raise exception 'Expected double-elimination bracket'; end if;

  -- Retain the original upper first-round seeds and every played result.
  -- Everything else (including automatically passed byes) is derived again.
  update public.matches set team_a_id=null, team_b_id=null, status='scheduled'
   where bracket_id=b.id and stage='playoff'
     and status in ('scheduled','bye')
     and playoff_phase <> 'reset'
     and not (playoff_phase='upper' and round_number=1);

  for v_pass in 1..32 loop
    v_changes:=0;
    for src in select * from public.matches
      where bracket_id=b.id and stage='playoff' and status in ('completed','bye','forfeit')
    loop
      if src.status='bye' then
        v_winner := coalesce(src.team_a_id,src.team_b_id);
        v_loser := null;
      else
        select count(*) filter (where score_a>score_b),
          count(*) filter (where score_b>score_a)
          into v_wins_a,v_wins_b from public.set_scores where match_id=src.id;
        if src.status='forfeit' and v_wins_a = v_wins_b then continue; end if;
        if v_wins_a = v_wins_b then
          raise exception 'Completed playoff match % has no clear winning team', src.id;
        end if;
        v_winner := case when v_wins_a>v_wins_b then src.team_a_id else src.team_b_id end;
        v_loser := case when v_wins_a>v_wins_b then src.team_b_id else src.team_a_id end;
      end if;
      select * into winlink from public.playoff_match_links where source_match_id=src.id;
      if found and v_winner is not null then
        if winlink.target_slot='a' then
          update public.matches set team_a_id=v_winner where id=winlink.target_match_id
            and status='scheduled' and team_a_id is distinct from v_winner;
        else
          update public.matches set team_b_id=v_winner where id=winlink.target_match_id
            and status='scheduled' and team_b_id is distinct from v_winner;
        end if;
        get diagnostics v_rows=row_count; v_changes:=v_changes+v_rows;
      end if;
      select * into loselink from public.playoff_loser_links where source_match_id=src.id;
      if found and v_loser is not null then
        if loselink.target_slot='a' then
          update public.matches set team_a_id=v_loser where id=loselink.target_match_id
            and status='scheduled' and team_a_id is distinct from v_loser;
        else
          update public.matches set team_b_id=v_loser where id=loselink.target_match_id
            and status='scheduled' and team_b_id is distinct from v_loser;
        end if;
        get diagnostics v_rows=row_count; v_changes:=v_changes+v_rows;
      end if;
    end loop;

    -- Every incoming source has finished or received a structural bye,
    -- so an empty slot will never be filled later. Advance the lone team.
    -- Two empty slots also resolve as an empty bye (no phantom loser).
    for dest in select * from public.matches m
      where m.bracket_id=b.id and m.stage='playoff' and m.status='scheduled'
        and m.playoff_phase in ('upper','lower')
        and (m.team_a_id is null or m.team_b_id is null)
        and (exists(select 1 from public.playoff_match_links w where w.target_match_id=m.id)
          or exists(select 1 from public.playoff_loser_links l where l.target_match_id=m.id))
        and not exists (
          select 1 from public.playoff_match_links w
          join public.matches s on s.id=w.source_match_id
          where w.target_match_id=m.id and (s.status not in ('completed','bye','forfeit')
            or (s.status='forfeit' and coalesce(private.forfeit_winning_side(s.id),0)=0))
        )
        and not exists (
          select 1 from public.playoff_loser_links l
          join public.matches s on s.id=l.source_match_id
          where l.target_match_id=m.id and (s.status not in ('completed','bye','forfeit')
            or (s.status='forfeit' and coalesce(private.forfeit_winning_side(s.id),0)=0))
        )
    loop
      update public.matches set status='bye' where id=dest.id;
      v_changes:=v_changes+1;
    end loop;
    exit when v_changes=0;
  end loop;
  if v_changes <> 0 then raise exception 'Could not settle double-elimination byes'; end if;

  select * into strict v_grand from public.matches
   where bracket_id=b.id and playoff_phase='grand' and stage='playoff';
  v_need_reset:=false;
  v_champion:=null;
  if v_grand.status='completed' or (v_grand.status='forfeit' and private.forfeit_winning_side(v_grand.id) <> 0) then
    select count(*) filter(where score_a>score_b),
      count(*) filter(where score_b>score_a)
      into v_wins_a,v_wins_b from public.set_scores where match_id=v_grand.id;
    if v_wins_a=v_wins_b then raise exception 'Grand final lacks a winning team'; end if;
    v_winner:=case when v_wins_a>v_wins_b then v_grand.team_a_id else v_grand.team_b_id end;
    v_need_reset:=b.bracket_reset and v_winner=v_grand.team_b_id;
    if not v_need_reset then v_champion:=v_winner; end if;
  end if;

  select * into v_reset from public.matches
    where bracket_id=b.id and playoff_phase='reset' and stage='playoff';
  if v_need_reset then
    if v_reset.id is null then
      insert into public.matches(tournament_id,division_id,bracket_id,stage,
        team_a_id,team_b_id,round_number,sequence,status,playoff_phase)
      values (b.tournament_id,b.division_id,b.id,'playoff',v_grand.team_a_id,v_grand.team_b_id,
        v_grand.round_number+1,1,'scheduled','reset');
    elsif v_reset.status='completed' or (v_reset.status='forfeit' and private.forfeit_winning_side(v_reset.id) <> 0) then
      select count(*) filter(where score_a>score_b),
        count(*) filter(where score_b>score_a)
        into v_wins_a,v_wins_b from public.set_scores where match_id=v_reset.id;
      if v_wins_a=v_wins_b then raise exception 'Reset final lacks a winning team'; end if;
      v_champion:=case when v_wins_a>v_wins_b then v_reset.team_a_id else v_reset.team_b_id end;
    end if;
  elsif v_reset.id is not null then
    if v_reset.status in ('completed','forfeit') or exists(select 1 from public.set_scores where match_id=v_reset.id) then
      raise exception 'The reset final has already been played';
    end if;
    delete from public.matches where id=v_reset.id;
  end if;

  update public.playoff_brackets
    set champion_team_id=v_champion,
        status=case when v_champion is null then 'active' else 'completed' end
    where id=b.id;
  if not exists(select 1 from public.playoff_brackets
    where division_id=b.division_id and status<>'completed') then
    update public.competition_divisions set status='completed' where id=b.division_id;
  else
    update public.competition_divisions set status='playoffs' where id=b.division_id;
  end if;
  perform private.refresh_competition_tournament_status(b.tournament_id);
end;
$function$;

CREATE OR REPLACE FUNCTION private.correct_double_playoff_result(p_match_id uuid, p_scores jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.matches%rowtype;
  old_scores jsonb;
  old_first public.set_scores%rowtype;
  v_old_wins_a integer;
  v_old_wins_b integer;
  v_old_winner uuid;
  v_new_winner uuid;
  v_item jsonb;
  v_index integer;
  v_has_played_downstream boolean;
begin
  select * into strict m from public.matches where id=p_match_id and status='completed';
  if not exists (select 1 from public.playoff_brackets where id=m.bracket_id and format='double') then
    raise exception 'This correction routine requires double elimination';
  end if;
  select jsonb_agg(jsonb_build_object('set_number',s.set_number,
    'score_a',s.score_a,'score_b',s.score_b) order by s.set_number)
    into old_scores from public.set_scores s where match_id=m.id;
  if old_scores is null then raise exception 'Recorded scores were not found'; end if;
  select * into old_first from public.set_scores where match_id=m.id and set_number=1;
  select count(*) filter(where score_a>score_b),count(*) filter(where score_b>score_a)
    into v_old_wins_a,v_old_wins_b from public.set_scores where match_id=m.id;
  v_old_winner:=case when v_old_wins_a>v_old_wins_b then m.team_a_id else m.team_b_id end;
  v_new_winner:=private.playoff_series_winner(m.id,p_scores);
  if v_old_winner is distinct from v_new_winner then
    -- One graph walk handles immediate next matches and any bye advancement.
    -- If any affected descendant has a completed score, don't rewrite history.
    with recursive edges(source_id,target_id) as (
      select source_match_id,target_match_id from public.playoff_match_links
      where bracket_id=m.bracket_id
      union all
      select source_match_id,target_match_id from public.playoff_loser_links
      where bracket_id=m.bracket_id
    ), successors(id) as (
      select target_id from edges where source_id=m.id
      union
      select e.target_id from edges e join successors s on e.source_id=s.id
    )
    select exists(select 1 from public.matches next_match
      where next_match.id in (select id from successors)
        and (next_match.status in ('completed','forfeit') or exists (
          select 1 from public.set_scores where match_id=next_match.id
        ))) into v_has_played_downstream;
    if v_has_played_downstream then
      raise exception 'A later playoff match has already been played';
    end if;
    if m.playoff_phase='grand' and exists(select 1 from public.matches
      where bracket_id=m.bracket_id and playoff_phase='reset' and status in ('completed','forfeit')) then
      raise exception 'The reset final has already been played';
    end if;
  end if;

  delete from public.set_scores where match_id=m.id;
  for v_index in 0..jsonb_array_length(p_scores)-1 loop
    v_item:=p_scores->v_index;
    insert into public.set_scores(match_id,set_number,score_a,score_b)
    values(m.id,v_index+1,(v_item->>'score_a')::integer,(v_item->>'score_b')::integer);
  end loop;
  insert into private.playoff_score_corrections
    (match_id,actor_id,old_score_a,old_score_b,new_score_a,new_score_b,old_scores,new_scores)
  values(m.id,auth.uid(),old_first.score_a,old_first.score_b,
    (p_scores->0->>'score_a')::integer,(p_scores->0->>'score_b')::integer,old_scores,p_scores);
  perform private.refresh_double_bracket(m.bracket_id);
end;
$function$;
