-- Apply after the RPC-based organizer client is available.
CREATE OR REPLACE FUNCTION public.correct_playoff_series(p_match_id uuid, p_scores jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.matches%rowtype;
  t public.tournaments%rowtype;
  d public.competition_divisions%rowtype;
  b public.playoff_brackets%rowtype;
  link public.playoff_match_links%rowtype;
  next_match public.matches%rowtype;
  old_winner uuid;
  new_winner uuid;
  old_a integer := 0;
  old_b integer := 0;
  old_scores jsonb;
  old_first public.set_scores%rowtype;
  item jsonb;
  i integer;
begin
  if auth.uid() is null then raise exception 'Sign in to correct a playoff score'; end if;
  -- Every scoring and finalization path locks the tournament before a match.
  select parent.* into t from public.tournaments parent
    join public.matches fixture on fixture.tournament_id=parent.id
    where fixture.id=p_match_id and parent.owner_id=auth.uid() for update of parent;
  if not found then raise exception 'Only the tournament owner may correct this result'; end if;
  select * into m from public.matches where id=p_match_id and tournament_id=t.id for update;
  if not found or m.stage <> 'playoff' or m.status <> 'completed' then
    raise exception 'A completed playoff match is required';
  end if;
  select * into d from public.competition_divisions where id=m.division_id;
  if not found or d.status not in ('playoffs','completed') then
    raise exception 'This division is not in playoffs';
  end if;
  select * into b from public.playoff_brackets where id=m.bracket_id;
  if b.format='double' then
    perform private.correct_double_playoff_result(p_match_id,p_scores);
    return;
  end if;
  if b.format <> 'single' then raise exception 'Unsupported playoff format'; end if;
  select jsonb_agg(jsonb_build_object('set_number',s.set_number,'score_a',s.score_a,'score_b',s.score_b)
                   order by s.set_number) into old_scores
    from public.set_scores s where s.match_id=m.id;
  if old_scores is null then raise exception 'Recorded scores were not found'; end if;
  select * into old_first from public.set_scores where match_id=m.id and set_number=1;
  select count(*) filter (where score_a>score_b), count(*) filter (where score_b>score_a)
    into old_a,old_b from public.set_scores where match_id=m.id;
  old_winner := case when old_a>old_b then m.team_a_id else m.team_b_id end;
  new_winner := private.playoff_series_winner(m.id,p_scores);
  if old_winner is distinct from new_winner then
    select * into link from public.playoff_match_links where source_match_id=m.id;
    if found then
      select * into next_match from public.matches where id=link.target_match_id for update;
      if not found or next_match.status <> 'scheduled' or exists (
        select 1 from public.set_scores where match_id=next_match.id
      ) then
        raise exception 'The next playoff match has already started';
      end if;
      if link.target_slot='a' then
        if next_match.team_a_id is distinct from old_winner then
          raise exception 'The next-round slot no longer matches the recorded winner';
        end if;
        update public.matches set team_a_id=new_winner where id=next_match.id;
      else
        if next_match.team_b_id is distinct from old_winner then
          raise exception 'The next-round slot no longer matches the recorded winner';
        end if;
        update public.matches set team_b_id=new_winner where id=next_match.id;
      end if;
    end if;
  end if;
  delete from public.set_scores where match_id=m.id;
  for i in 0..jsonb_array_length(p_scores)-1 loop
    item := p_scores->i;
    insert into public.set_scores(match_id,set_number,score_a,score_b)
      values (m.id,i+1,(item->>'score_a')::integer,(item->>'score_b')::integer);
  end loop;
  insert into private.playoff_score_corrections(
    match_id,actor_id,old_score_a,old_score_b,new_score_a,new_score_b,old_scores,new_scores
  ) values (
    m.id,auth.uid(),old_first.score_a,old_first.score_b,
    (p_scores->0->>'score_a')::integer,(p_scores->0->>'score_b')::integer,
    old_scores,p_scores
  );
end;
$function$
;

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

  select t.* into v_tournament from public.tournaments t
    join public.matches m on m.tournament_id=t.id
    where m.id=p_match_id and m.stage='pool' for update of t;
  if not found then raise exception 'This match is no longer accepting public scores'; end if;
  select * into v_match from public.matches m
    where m.id=p_match_id and m.tournament_id=v_tournament.id for update;

  if not found or v_match.stage <> 'pool' or v_match.status <> 'scheduled'
     or v_match.team_a_id is null or v_match.team_b_id is null then
    raise exception 'This match is no longer accepting public scores';
  end if;

  if v_tournament.status = 'draft' then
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
$function$
;

CREATE OR REPLACE FUNCTION private.record_owner_pool_result(p_match_id uuid, p_scores jsonb)
 RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_match       public.matches%rowtype;
  v_division    public.competition_divisions%rowtype;
  v_pool        public.pools%rowtype;
  v_target      integer;
  v_win_two     boolean;
  v_cap         integer;
  v_tournament  public.tournaments%rowtype;
  v_set         jsonb;
  v_n           integer := 0;
  v_a           integer;
  v_b           integer;
begin
  select t.* into v_tournament from public.tournaments t
    join public.matches m on m.tournament_id=t.id
    where m.id=p_match_id and t.owner_id=auth.uid() for update of t;
  if not found then raise exception 'Not authorized'; end if;
  select * into v_match from public.matches where id=p_match_id and tournament_id=v_tournament.id for update;
  if not found or v_match.stage <> 'pool' then raise exception 'Pool match not found'; end if;

  select * into v_division
    from public.competition_divisions where id = v_match.division_id;
  select * into v_pool from public.pools where id = v_match.pool_id;
  if not found then raise exception 'Pool not found'; end if;
  v_target := case when v_pool.scoring_override then v_pool.target_points else v_division.target_points end;
  v_win_two := case when v_pool.scoring_override then v_pool.win_by_two else v_division.win_by_two end;
  v_cap := case when v_pool.scoring_override then v_pool.point_cap else v_division.point_cap end;

  if v_tournament.status = 'draft' then
    raise exception 'Publish tournament before entering scores';
  end if;
  if v_division.status <> 'pool_play' then
    raise exception 'Pool scores are locked in this division';
  end if;

  if jsonb_typeof(p_scores) is distinct from 'array'
     or jsonb_array_length(p_scores) <> v_division.pool_sets then
    raise exception 'Exactly % sets are required', v_division.pool_sets;
  end if;

  delete from public.set_scores where match_id = p_match_id;

  for v_set in select value from jsonb_array_elements(p_scores)
  loop
    v_n := v_n + 1;
    v_a := (v_set->>'score_a')::integer;
    v_b := (v_set->>'score_b')::integer;

    if (v_set->>'set_number') is distinct from v_n::text
       or v_a is null or v_b is null
       or v_a < 0 or v_b < 0 or v_a > 999 or v_b > 999 or v_a = v_b then
      raise exception 'Invalid score for set %', v_n;
    end if;

    perform private.validate_volleyball_set(v_a,v_b,v_target,v_win_two,v_cap);

    insert into public.set_scores(match_id, set_number, score_a, score_b)
    values(p_match_id, v_n, v_a, v_b);
  end loop;

  update public.matches
     set status = 'completed' where id = p_match_id;

end;
$function$
;

revoke all on function private.record_owner_pool_result(uuid,jsonb) from public,anon;
grant execute on function private.record_owner_pool_result(uuid,jsonb) to authenticated;
create or replace function public.submit_pool_result(p_match_id uuid,p_scores jsonb)
returns void language sql security invoker set search_path='' as $$
  select private.record_owner_pool_result(p_match_id,p_scores);
$$;

-- Creation, phase changes, fixtures and score rows have transactional APIs.
-- The owner can still rename an event, edit settings and delete the tournament.
revoke insert,update on public.tournaments, public.competition_divisions from authenticated;
grant update(name,sport,starts_on) on public.tournaments to authenticated;
grant update(name,sort_order,pool_count,pool_sets,target_points,win_by_two,point_cap,seed_mode)
  on public.competition_divisions to authenticated;
revoke insert,update,delete on public.matches,public.set_scores from authenticated;
revoke update on public.playoff_brackets from authenticated;
grant update(name,sort_order,format,bracket_reset) on public.playoff_brackets to authenticated;
create policy "Insert draft brackets" on public.playoff_brackets as restrictive for insert to authenticated
  with check (status='draft' and champion_team_id is null and exists (
    select 1 from public.tournaments t where t.id=tournament_id and t.status='draft'));
create policy "Edit draft brackets" on public.playoff_brackets as restrictive for update to authenticated
  using (status='draft') with check (status='draft');

-- Deleting a setup row can cascade through fixtures and completed scores.
-- The dedicated delete-tournament action still cascades as a single operation.
do $$
declare relation text;
begin
  foreach relation in array array['competition_divisions','teams','pools','playoff_brackets'] loop
    execute format('create policy "Delete draft setup" on public.%I as restrictive for delete to authenticated
      using (exists(select 1 from public.tournaments t where t.id=tournament_id and t.status=''draft''))',relation);
  end loop;
end $$;
