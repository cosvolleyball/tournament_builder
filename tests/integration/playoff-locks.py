"""Force queued submissions and corrections on a disposable local PostgreSQL database."""
import os
import subprocess
from time import monotonic, sleep
from uuid import uuid4

if os.environ.get("PGHOST") not in ("localhost", "127.0.0.1"):
    raise SystemExit("Set PGHOST to the disposable local database.")
psql = ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"]
owner, tournament, division, bracket, feeder, final, a, b, c = [str(uuid4()) for _ in range(9)]
auth = f"set role authenticated; set request.jwt.claim.sub='{owner}';"
forward = """'[{"set_number":1,"score_a":21,"score_b":10}]'"""
reverse = """'[{"set_number":1,"score_a":10,"score_b":21}]'"""


def sql(statement):
    return subprocess.check_output(psql + ["-c",statement], text=True, timeout=12).strip()


def queue(first, second, expected):
    # Hold the root lock while the other transaction enters its public RPC.
    # Execute a real write in the holder, then inspect the queued transaction.
    holder = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True)
    waiter = None
    tag = "phase2-" + str(uuid4())
    try:
        holder.stdin.write(f"begin; select id from public.tournaments where id='{tournament}' for update;\n\\echo LOCKED\n")
        holder.stdin.flush()
        for line in holder.stdout:
            if line.strip() == "LOCKED":
                break
        else:
            raise RuntimeError(holder.stderr.read())
        waiter = subprocess.Popen(psql + ["-c",second], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, env={**os.environ, "PGAPPNAME":tag})
        deadline = monotonic()+8
        while sql(f"select count(*) from pg_stat_activity where application_name='{tag}' and wait_event_type='Lock'") != "1":
            if monotonic()>deadline or waiter.poll() is not None:
                raise RuntimeError("RPC did not queue on the tournament")
        # A queued correction must leave its match free for the holder.
        holder.stdin.write(f"select id from public.matches where id='{feeder}' for update nowait;\n{first};\ncommit;\n")
        _, errors = holder.communicate(timeout=10)
        assert holder.returncode==0, errors
        _, errors = waiter.communicate(timeout=10)
        assert waiter.returncode and expected in errors, errors
    finally:
        for process in (holder,waiter):
            if process and process.poll() is None:
                process.kill()
                process.wait()


try:
    sql(f"""insert into auth.users(id) values('{owner}');
      insert into public.tournaments(id,owner_id,name,status) values('{tournament}','{owner}','Race fixture','playoffs');
      insert into public.competition_divisions(id,tournament_id,name,sort_order,pool_count,status)
        values('{division}','{tournament}','Open',0,1,'playoffs');
      insert into public.teams(id,tournament_id,division_id,name,seed)
        values('{a}','{tournament}','{division}','A',1),('{b}','{tournament}','{division}','B',2),
              ('{c}','{tournament}','{division}','C',3);
      insert into public.playoff_brackets(id,tournament_id,division_id,name,format,sort_order,status)
        values('{bracket}','{tournament}','{division}','Gold','single',0,'active');
      insert into public.matches(id,tournament_id,division_id,stage,bracket_id,team_a_id,team_b_id,round_number,sequence,status)
        values('{feeder}','{tournament}','{division}','playoff','{bracket}','{a}','{b}',1,1,'completed'),
              ('{final}','{tournament}','{division}','playoff','{bracket}','{a}','{c}',2,2,'scheduled');
      insert into public.playoff_match_links values('{tournament}','{division}','{bracket}','{feeder}','{final}','a');
      insert into public.set_scores values('{feeder}',1,21,10);""")
    submit = f"set role anon; select public.submit_public_playoff_series('{final}',{forward})"
    correction = f"{auth} select public.correct_playoff_series('{feeder}',{reverse})"
    queue(correction, submit, 'Refresh the bracket')
    assert sql(f"select team_a_id from public.matches where id='{final}'")==b
    queue(submit, f"{auth} select public.correct_playoff_series('{feeder}',{forward})", 'already started')
    assert sql(f"select count(*) from public.set_scores where match_id='{final}'")=="1"
    assert sql(f"select status from public.tournaments where id='{tournament}'")=="completed"
    print("PASS both lock orders: stale participants rejected and played downstream result protected")
finally:
    sql(f"delete from public.tournaments where id='{tournament}'; delete from auth.users where id='{owner}';")
