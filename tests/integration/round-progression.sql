-- Isolated effective-schema fixture. Every accepted probe rolls back, allowing
-- the same ready match to be checked under several roles and predecessor states.
BEGIN;
CREATE FUNCTION pg_temp.probe(statement text, expected_error text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE statement;
    RAISE EXCEPTION USING ERRCODE = 'ZX001', MESSAGE = 'accepted';
  EXCEPTION
    WHEN SQLSTATE 'ZX001' THEN
      IF expected_error IS NOT NULL THEN RAISE EXCEPTION 'Expected rejection: %', expected_error; END IF;
    WHEN raise_exception THEN
      IF expected_error IS NULL OR position(expected_error in SQLERRM) = 0 THEN RAISE; END IF;
  END;
END;
$$;

DO $$
DECLARE
  organizer uuid := gen_random_uuid(); visitor uuid := gen_random_uuid();
  t uuid := gen_random_uuid(); d uuid := gen_random_uuid();
  pool_a uuid := gen_random_uuid(); pool_b uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  early uuid := gen_random_uuid(); late uuid := gen_random_uuid(); independent uuid := gen_random_uuid();
  single_id uuid := gen_random_uuid(); double_id uuid := gen_random_uuid();
  upper_one uuid := gen_random_uuid(); upper_two uuid := gen_random_uuid();
  lower_one uuid := gen_random_uuid(); lower_two uuid := gen_random_uuid();
  grand uuid := gen_random_uuid(); reset_match uuid := gen_random_uuid();
  single_early uuid := gen_random_uuid(); single_late uuid := gen_random_uuid();
  split jsonb := '[{"set_number":1,"score_a":21,"score_b":12},{"set_number":2,"score_a":11,"score_b":21}]';
  score jsonb := '[{"set_number":1,"score_a":21,"score_b":12}]';
  pool_call text := 'select public.submit_public_pool_result(%L,%L)';
  series_call text := 'select public.submit_public_playoff_series(%L,%L)';
  acting uuid;
BEGIN
  INSERT INTO auth.users(id,aud,role) VALUES (organizer,'authenticated','authenticated'),(visitor,'authenticated','authenticated');
  INSERT INTO public.tournaments(id,owner_id,name,status) VALUES(t,organizer,'Round order fixture','pool_play');
  INSERT INTO public.competition_divisions(id,tournament_id,name,sort_order,pool_count,pool_sets,status)
    VALUES(d,t,'Open',0,2,2,'pool_play');
  INSERT INTO public.teams(id,tournament_id,division_id,name,seed) VALUES(a,t,d,'A',1),(b,t,d,'B',2);
  INSERT INTO public.pools(id,tournament_id,division_id,label,sort_order) VALUES(pool_a,t,d,'A',0),(pool_b,t,d,'B',1);
  INSERT INTO public.matches(id,tournament_id,division_id,pool_id,team_a_id,team_b_id,round_number,sequence)
    VALUES(early,t,d,pool_a,a,b,1,1),(late,t,d,pool_a,a,b,3,2),(independent,t,d,pool_b,a,b,2,1);

  -- The parent can be active because another division has started.
  UPDATE public.competition_divisions SET status='published' WHERE id=d;
  FOREACH acting IN ARRAY ARRAY[NULL::uuid,organizer] LOOP
    IF acting IS NULL THEN EXECUTE 'SET LOCAL ROLE anon'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',acting)::text,true);
    PERFORM pg_temp.probe(format(pool_call,early,split),'Pool play for this division is not open');
    IF acting = organizer THEN
      PERFORM pg_temp.probe(format('select public.submit_pool_result(%L,%L)',early,split),'Pool scores are locked');
    END IF;
    EXECUTE 'RESET ROLE';
  END LOOP;
  UPDATE public.competition_divisions SET status='pool_play' WHERE id=d;

  FOREACH acting IN ARRAY ARRAY[NULL::uuid,visitor,organizer] LOOP
    IF acting IS NULL THEN EXECUTE 'SET LOCAL ROLE anon'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',acting)::text,true);
    PERFORM pg_temp.probe(format(pool_call,independent,split));
    PERFORM pg_temp.probe(format(pool_call,late,split),CASE WHEN acting IS DISTINCT FROM organizer THEN 'earlier rounds' END);
    IF acting = organizer THEN
      PERFORM pg_temp.probe(format(pool_call,late,score),'set score(s) are required');
    END IF;
    EXECUTE 'RESET ROLE';
  END LOOP;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims','{}',true);
  PERFORM public.submit_public_pool_result(early,split);
  PERFORM pg_temp.probe(format(pool_call,late,split));
  EXECUTE 'RESET ROLE';

  UPDATE public.competition_divisions SET status='playoffs' WHERE id=d;
  INSERT INTO public.playoff_brackets(id,tournament_id,division_id,name,format,sort_order,status)
    VALUES(single_id,t,d,'Silver','single',0,'active'),(double_id,t,d,'Gold','double',1,'active');
  INSERT INTO public.matches(id,tournament_id,division_id,stage,bracket_id,playoff_phase,team_a_id,team_b_id,round_number,sequence)
    SELECT x.id,t,d,'playoff',x.bracket,x.phase,a,b,x.round,x.seq FROM (VALUES
      (single_early,single_id,'upper',1,1),(single_late,single_id,'upper',2,2),
      (upper_one,double_id,'upper',1,1),(upper_two,double_id,'upper',2,2),
      (lower_one,double_id,'lower',1,101),(lower_two,double_id,'lower',1,201),
      (grand,double_id,'grand',3,1),(reset_match,double_id,'reset',4,1)
    ) AS x(id,bracket,phase,round,seq);
  UPDATE public.competition_divisions SET status='pool_play' WHERE id=d;
  FOREACH acting IN ARRAY ARRAY[NULL::uuid,organizer] LOOP
    IF acting IS NULL THEN EXECUTE 'SET LOCAL ROLE anon'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',acting)::text,true);
    PERFORM pg_temp.probe(format(series_call,single_early,score),'Playoff score entry is closed');
    EXECUTE 'RESET ROLE';
  END LOOP;
  UPDATE public.competition_divisions SET status='playoffs' WHERE id=d;

  -- Test the public series and legacy single-set entry points. Double probes
  -- that would advance use real brackets in live-rollback.sql.
  FOREACH acting IN ARRAY ARRAY[NULL::uuid,visitor,organizer] LOOP
    IF acting IS NULL THEN EXECUTE 'SET LOCAL ROLE anon'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',acting)::text,true);
    PERFORM pg_temp.probe(format('select public.submit_public_playoff_result(%L,21,12)',single_late),
      CASE WHEN acting IS DISTINCT FROM organizer THEN 'earlier rounds' END);
    PERFORM pg_temp.probe(format(series_call,reset_match,score),'grand final must be decided');
    IF acting IS DISTINCT FROM organizer THEN
      PERFORM pg_temp.probe(format(series_call,upper_two,score),'earlier rounds');
      PERFORM pg_temp.probe(format(series_call,lower_two,score),'earlier rounds');
      PERFORM pg_temp.probe(format(series_call,grand,score),'earlier rounds');
    END IF;
    EXECUTE 'RESET ROLE';
  END LOOP;
  -- Existing decided matches and byes unlock Silver independently of Gold.
  UPDATE public.matches SET status='forfeit' WHERE id=single_early;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims','{}',true);
  PERFORM pg_temp.probe(format(series_call,single_late,score));
  EXECUTE 'RESET ROLE';
  UPDATE public.matches SET status='bye' WHERE id=single_early;
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM pg_temp.probe(format(series_call,single_late,score));
  EXECUTE 'RESET ROLE';
  -- Even an owner cannot submit a match whose source is pending, missing
  -- a participant, or forfeited without a recorded winning side.
  INSERT INTO public.playoff_match_links VALUES(t,d,single_id,single_early,single_late,'a');
  UPDATE public.matches SET status='scheduled' WHERE id=single_early;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',organizer)::text,true);
  PERFORM pg_temp.probe(format(series_call,single_late,score),'supply both participants');
  EXECUTE 'RESET ROLE';
  UPDATE public.matches SET status='forfeit' WHERE id=single_early;
  PERFORM pg_temp.probe(format(series_call,single_late,score),'supply both participants');
  INSERT INTO public.set_scores VALUES(single_early,1,21,12);
  PERFORM pg_temp.probe(format(series_call,single_late,score));
  UPDATE public.matches SET team_b_id=NULL WHERE id=single_late;
  PERFORM pg_temp.probe(format(series_call,single_late,score),'not accepting scores');
END;
$$;
ROLLBACK;
