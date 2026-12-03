-- Keep roster generation in the existing engine. The database persists the
-- reviewed bundle as a unit and derives ownership, parent IDs and score states.
create function private.create_tournament_division(p_bundle jsonb, p_existing_tournament_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  settings jsonb := p_bundle->'tournament';
  parent_id uuid := coalesce(p_existing_tournament_id,(settings->>'id')::uuid);
  new_division_id uuid := gen_random_uuid();
  division_name text := btrim(coalesce(p_bundle->>'competitionDivisionName','Open'));
  next_order integer;
  section text;
begin
  if auth.uid() is null then raise exception 'Sign in before creating a division'; end if;
  if p_existing_tournament_id is null then
    insert into public.tournaments(id, owner_id, name, sport, starts_on)
    values(parent_id, auth.uid(), settings->>'name', settings->>'sport', (settings->>'starts_on')::date);
  else
    perform 1 from public.tournaments where id=parent_id and owner_id=auth.uid() and status='draft' for update;
    if not found then raise exception 'Only the owner can add divisions before the tournament is published.'; end if;
  end if;
  if length(division_name) not between 1 and 100 then raise exception 'Enter a division name (1–100 characters).'; end if;
  if exists(select 1 from public.competition_divisions where tournament_id=parent_id and lower(name)=lower(division_name)) then
    raise exception 'Division names must be unique within a tournament.';
  end if;
  foreach section in array array['teams','pools','poolTeams','divisions','matches'] loop
    if jsonb_typeof(p_bundle->section) is distinct from 'array' then raise exception 'Missing setup list: %',section; end if;
  end loop;
  if jsonb_array_length(p_bundle->'teams') not between 2 and 64
    or jsonb_array_length(p_bundle->'poolTeams') <> jsonb_array_length(p_bundle->'teams')
    or jsonb_array_length(p_bundle->'pools') <> (settings->>'pool_count')::int then
    raise exception 'Incomplete team or pool setup';
  end if;
  select coalesce(max(sort_order),-1)+1 into next_order from public.competition_divisions where tournament_id=parent_id;
  insert into public.competition_divisions(id,tournament_id,name,sort_order,pool_count,pool_sets,
    target_points,win_by_two,point_cap,seed_mode)
  values(new_division_id,parent_id,division_name,next_order,(settings->>'pool_count')::int,(settings->>'pool_sets')::int,
    (settings->>'target_points')::int,(settings->>'win_by_two')::boolean,(settings->>'point_cap')::int,settings->>'seed_mode');

  insert into public.teams(id,tournament_id,division_id,name,seed)
    select x.id,parent_id,new_division_id,x.name,x.seed
    from jsonb_to_recordset(p_bundle->'teams') x(id uuid,name text,seed int);
  insert into public.pools(id,tournament_id,division_id,label,sort_order,scoring_override,target_points,win_by_two,point_cap)
    select x.id,parent_id,new_division_id,x.label,x.sort_order,coalesce(x.scoring_override,false),x.target_points,x.win_by_two,x.point_cap
    from jsonb_to_recordset(p_bundle->'pools') x(id uuid,label text,sort_order int,scoring_override boolean,target_points int,win_by_two boolean,point_cap int);
  insert into public.pool_teams(tournament_id,division_id,pool_id,team_id)
    select parent_id,new_division_id,x.pool_id,x.team_id from jsonb_to_recordset(p_bundle->'poolTeams') x(pool_id uuid,team_id uuid);
  insert into public.playoff_brackets(id,tournament_id,division_id,name,format,bracket_reset,sort_order)
    select x.id,parent_id,new_division_id,x.name,x.format,x.bracket_reset,x.sort_order
    from jsonb_to_recordset(p_bundle->'divisions') x(id uuid,name text,format text,bracket_reset boolean,sort_order int);
  insert into public.matches(id,tournament_id,division_id,pool_id,team_a_id,team_b_id,round_number,sequence)
    select x.id,parent_id,new_division_id,x.pool_id,x.team_a_id,x.team_b_id,x.round_number,x.sequence
    from jsonb_to_recordset(p_bundle->'matches') x(id uuid,pool_id uuid,team_a_id uuid,team_b_id uuid,round_number int,sequence int);

  -- Compare multisets so omissions, duplicates and cross-pool fixtures fail.
  if exists (
    with expected as (
      select a.pool_id,a.team_id,b.team_id as opponent from public.pool_teams a join public.pool_teams b
        on b.pool_id=a.pool_id and b.team_id>a.team_id where a.division_id=new_division_id
    ), submitted as (
      select m.pool_id,least(m.team_a_id,m.team_b_id),greatest(m.team_a_id,m.team_b_id)
      from public.matches m where m.division_id=new_division_id
    )
    (select * from expected except all select * from submitted) union all
    (select * from submitted except all select * from expected)
  ) or exists (
    select p.id from public.pools p left join public.pool_teams a on a.pool_id=p.id
    where p.division_id=new_division_id group by p.id having count(a.team_id)<2
  ) then raise exception 'Pool assignments and round-robin schedule do not match'; end if;
  return new_division_id;
end $$;

create function public.create_tournament_division(p_bundle jsonb, p_existing_tournament_id uuid default null)
returns uuid language sql security invoker set search_path='' as $$
  select private.create_tournament_division(p_bundle,p_existing_tournament_id);
$$;

create function private.advance_tournament_phase(p_tournament_id uuid,p_status text)
returns void language plpgsql security definer set search_path='' as $$
declare
  parent_status text;
  source_status text;
begin
  select status into parent_status from public.tournaments where id=p_tournament_id and owner_id=auth.uid() for update;
  if not found then raise exception 'Only the owner can change the tournament phase'; end if;
  case p_status
    when 'published' then source_status := 'draft';
    when 'pool_play' then
      if parent_status='draft' then raise exception 'Publish the tournament before starting pool play'; end if;
      source_status := 'published';
    else raise exception 'Unsupported tournament transition';
  end case;
  update public.competition_divisions set status=p_status
    where tournament_id=p_tournament_id and status=source_status;
  if found then perform private.refresh_competition_tournament_status(p_tournament_id); end if;
end $$;
create function public.advance_tournament_phase(p_tournament_id uuid,p_status text)
returns void language sql security invoker set search_path='' as $$
  select private.advance_tournament_phase(p_tournament_id,p_status);
$$;
revoke execute on function private.create_tournament_division(jsonb,uuid), public.create_tournament_division(jsonb,uuid),
  private.advance_tournament_phase(uuid,text), public.advance_tournament_phase(uuid,text) from public,anon;
grant execute on function private.create_tournament_division(jsonb,uuid), public.create_tournament_division(jsonb,uuid),
  private.advance_tournament_phase(uuid,text), public.advance_tournament_phase(uuid,text) to authenticated;
