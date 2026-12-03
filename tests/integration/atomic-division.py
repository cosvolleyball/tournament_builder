"""Exercise the effective migrated schema with synthetic data on local PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
from uuid import uuid4


def uid():
    return str(uuid4())


if os.environ.get('PGHOST') not in ('127.0.0.1', 'localhost'):
    raise SystemExit('Set PGHOST to the disposable local database.')
owner, visitor, event = uid(), uid(), uid()
as_owner = f"set role authenticated; set request.jwt.claim.sub='{owner}'; "
as_visitor = f"set role authenticated; set request.jwt.claim.sub='{visitor}'; "


def sql(query, error=None):
    r = subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1'],input=query,text=True,capture_output=True,timeout=15)
    if error:
        assert r.returncode and error in r.stderr, r.stderr
    elif r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout.strip()


def setup(name):
    a,b,pool = uid(),uid(),uid()
    return dict(competitionDivisionName=name,
                tournament=dict(id=event,name='Fixture',sport='Volleyball',pool_count=1,pool_sets=1,
                                target_points=21,win_by_two=True,seed_mode='snake'),
                teams=[dict(id=a,name='A',seed=1),dict(id=b,name='B',seed=2)],
                pools=[dict(id=pool,label='Pool A',sort_order=0)],
                poolTeams=[dict(team_id=k,pool_id=pool) for k in (a,b)],
                divisions=[],matches=[dict(id=uid(),pool_id=pool,team_a_id=a,team_b_id=b,round_number=1,sequence=1)])


def save(bundle, create=False):
    parent = 'null' if create else f"'{event}'"
    return f"select public.create_tournament_division($json${json.dumps(bundle)}$json$,{parent})"


def phase(status):
    return f"select public.advance_tournament_phase('{event}','{status}')"


try:
    sql(f"insert into auth.users(id) values('{owner}'),('{visitor}')")
    broken=setup('Incomplete')
    broken['matches']=[]
    sql(as_owner+save(broken,True),'round-robin schedule')
    assert sql(f"select count(*) from public.tournaments where id='{event}'")=='0'
    first=setup('Open')
    division=sql(as_owner+save(first,True))
    sql(as_owner+save(broken),'round-robin schedule')
    sql(as_visitor+save(setup('Visitor')),'Only the owner')
    assert sql(f"select count(*) from public.competition_divisions where tournament_id='{event}'")=='1'
    with ThreadPoolExecutor(2) as workers:
        juniors, gold = workers.map(sql,[as_owner+save(setup(n)) for n in ('Juniors','Gold')])
    assert sql(f"select count(distinct sort_order) from public.competition_divisions where tournament_id='{event}'")=='3'
    sql(as_owner+save(setup('oPEN')),'unique')
    sql(as_visitor+phase('published'),'Only the owner')
    sql(as_owner+phase('pool_play'),'Publish')
    # Reject the last division update after earlier rows were eligible, then
    # prove the rejected RPC exposed neither a published parent nor children.
    sql(f"""create function pg_temp.fail_phase() returns trigger language plpgsql as $$
        begin raise exception 'fixture fault'; end $$;
        begin; create trigger fixture_failure before update on public.competition_divisions for each row
        when (old.id='{gold}') execute function pg_temp.fail_phase();
        {as_owner}{phase('published')}; commit;""",'fixture fault')
    assert sql(f"select status from public.tournaments where id='{event}'")=='draft'
    assert sql(f"select count(*) from public.competition_divisions where tournament_id='{event}' and status='draft'")=='3'
    sql(as_owner+phase('published'))
    sql(as_owner+save(setup('Late')),'before the tournament')
    sql(f"update public.competition_divisions set status='completed' where id='{gold}'")
    sql(as_owner+phase('pool_play')+';'+phase('published')+';'+phase('pool_play'))
    assert sql(f"select string_agg(status,',' order by status) from public.competition_divisions where tournament_id='{event}'")=='completed,pool_play,pool_play'
    match=first['matches'][0]['id']
    sql(as_owner+f"update public.matches set status='completed' where id='{match}'",'permission denied')
    sql(as_owner+f"insert into public.set_scores values('{match}',1,1,0)",'permission denied')
    sql(as_owner+f"update public.competition_divisions set status='completed' where id='{division}'",'permission denied')
    score='[{"set_number":1,"score_a":21,"score_b":10}]'
    sql(f"set role anon; select public.submit_public_pool_result('{match}','{score}')")
    sql(as_owner+f"select public.finalize_one_competition_division('{event}','{division}','{{}}','{{}}',false)")
    assert sql(f"select status from public.competition_divisions where id='{juniors}'")=='pool_play'
    assert sql(f"select status from public.tournaments where id='{event}'")=='pool_play'
    sql(as_owner+f"select public.submit_pool_result('{match}','{score}')",'locked')
    sql(as_owner+f"delete from public.tournaments where id='{event}'")
    assert sql(f"select count(*) from public.matches where tournament_id='{event}'")=='0'
    print('PASS setup rollback, concurrent divisions, ownership, atomic publish/start, independent finish and score permissions')
finally:
    sql(f"delete from public.tournaments where id='{event}'; delete from auth.users where id in ('{owner}','{visitor}')")
