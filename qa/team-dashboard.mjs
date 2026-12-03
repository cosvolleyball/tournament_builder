// Run against a built app. API traffic is intercepted, including every write.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webkit} from 'playwright';
import { verifyControlCenter } from './control-center.mjs';

const lifecycle = process.argv.includes('--lifecycle');
const center = process.argv.includes('--control-center');
const root = process.argv[2] || 'dist';
const project = process.argv[3] || 'fixture';
const browser = await webkit.launch();
const tab = (page, name) => page.getByRole('tab',{name,exact:true});
function match(id, round_number, sequence, team_a_id, team_b_id, fields) {
  return {id,round_number,sequence,team_a_id,team_b_id,status:'scheduled',set_scores:[],...fields};
}
async function scenario(width, role, phase, stale = false) {
  const page = await browser.newPage({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500});
  const errors=[], writes=[];
  page.on('pageerror',error=>errors.push(error.message));
  const pool = phase==='pool';
  const status = pool?'pool_play':'playoffs';
  const format = phase==='single'?'single':'double';
  const division={id:'div',tournament_id:'tour',name:'Open',sort_order:0,status:lifecycle?'published':status,pool_sets:1};
  const junior={...division,id:'junior',name:'Junior',sort_order:1,status:lifecycle?'completed':status};
  const competitionDivisions = [division, junior];
  if (lifecycle) competitionDivisions.push(
    {...division,id:'recreation',name:'Recreation',sort_order:2},
    {...division,id:'playoffs',name:'Advanced',status:'playoffs',sort_order:3},
    {...division,id:'active',name:'Intermediate',status:'pool_play',sort_order:4},
  );
  let divisionUpdates = 0;
  let simulateFailedRead = lifecycle;
  const teams=['Aspen','Bears','Canyon','Dunes'].map((name,seed)=>({id:name,seed:seed+1,name}));
  const targetFields=pool?{pool_id:'p2'}:{bracket_id:'silver',playoff_phase:phase==='single'?'upper':phase};
  const target=match('target',2,phase==='lower'?202:3,'Bears','Aspen',targetFields);
  const earlier=match('earlier',1,phase==='lower'?101:1,'Canyon','Dunes',targetFields);
  const history=match('played',1,2,'Bears','Aspen',{...targetFields,status:'completed',
    set_scores:[{match_id:'played',set_number:1,score_a:10,score_b:21}]});
  if(phase==='lower') {history.playoff_phase='upper';history.set_scores[0].score_a=21;history.set_scores[0].score_b=10;}
  const ignore=match('other',1,1,'Canyon','Dunes',pool?{pool_id:'p1'}:{bracket_id:'gold',playoff_phase:'upper'});
  const matches=[ignore,earlier,history,target];
  if(pool) matches.push(match('next-round',3,4,'Aspen','Canyon',targetFields));
  const brackets=['gold','silver'].map((id,i)=>({id,name:i?'Summit':'Valley',format,sort_order:i,status:'active',bracket_reset:true}));
  if(phase==='grand'||phase==='reset') {
    earlier.playoff_phase='lower';earlier.sequence=401;target.round_number=phase==='grand'?4:5;
    history.playoff_phase='upper';
    if(phase==='reset') {
      matches.push(match('grand',4,1,'Bears','Aspen',{...targetFields,playoff_phase:'grand',status:'completed',
        set_scores:[{match_id:'grand',set_number:1,score_a:10,score_b:21}]}));
      earlier.status='completed';
    }
  }
  if(role!=='public') await page.addInitScript(({key,role})=>{
    localStorage.setItem(key,JSON.stringify({access_token:'fixture',refresh_token:'refresh',expires_at:Date.now()/1000+3600,
      user:{id:role,email:role+'@example.invalid'}}));
  },{key:'sb-'+project+'-auth-token',role});
  await page.clock.install();
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.hostname.endsWith('.supabase.co')){
      const table=url.pathname.split('/').pop();
      if(req.method()==='POST' && lifecycle && table==='advance_tournament_phase'){
        assert.deepEqual(req.postDataJSON(), {p_tournament_id:'tour',p_status:'pool_play'});
        divisionUpdates++;
        for (const item of competitionDivisions) {
          if (item.status === 'published') item.status = 'pool_play';
        }
        return route.fulfill({status:204});
      }
      if(req.method()==='POST'){
        const body=req.postDataJSON();
        writes.push({table,body});
        target.status='completed';target.set_scores=body.p_scores.map(s=>({...s,match_id:target.id}));
        if(!pool && phase!=='single' && phase!=='lower') {
          brackets[1].status='completed';brackets[1].champion_team_id='Bears';
        }
        return route.fulfill({status:204,headers:{'access-control-allow-origin':'*'}});
      }
      if (table === 'tournaments' && url.searchParams.has('id') && simulateFailedRead) {
        simulateFailedRead = false;
        return route.fulfill({status:400,json:{message:'Fixture disconnected'}});
      }
      const filter = url.searchParams.get('division_id') ?? 'eq.div';
      const wanted = filter.startsWith('in.') ? filter.slice(4,-1).split(',') : [filter.slice(3)];
      const parent={id:'tour',name:'Cup',owner_id:'owner',sport:'Volleyball',status};
      const forDivision = id => ({
        teams:id === 'junior' ? [{id:'j',name:'Junior team',seed:1}] : teams,
        pools:id === 'junior' ? [] : [{id:'p1',label:'Pool A'},{id:'p2',label:'Pool B'}],
        pool_teams:id === 'junior' ? [] : teams.map(t=>({pool_id:'p2',team_id:t.id})),
        matches:id !== 'junior' && ((url.searchParams.get('stage')==='eq.pool')===pool) ? matches : [],
        playoff_brackets:id === 'junior' ? [] : brackets
      })[table] ?? [];
      const data = table === 'tournaments' ? (url.searchParams.has('id') ? parent : [])
        : table === 'competition_divisions' ? competitionDivisions
        : wanted.flatMap(id => forDivision(id).map(row => ({...row,division_id:id})));
      return route.fulfill({json:data,headers:{'access-control-allow-origin':'*'}});
    }
    assert.equal(url.hostname,'qa.local');
    const file=url.pathname.replace('/tournament_builder/','')||'index.html';
    return route.fulfill({contentType:({html:'text/html',js:'text/javascript',css:'text/css',woff2:'font/woff2',svg:'image/svg+xml'})[file.split('.').pop()],
      body:await readFile(root+'/'+file)});
  });
  try {
    await page.goto('https://qa.local/tournament_builder/?t=tour&d=' + (center ? 'junior' : 'div'));
    if (center) {
      await verifyControlCenter({page, role, pool, matches, writes, width});
      assert.deepEqual(errors,[]);
      return;
    }
    if (lifecycle) {
      await page.getByText('Fixture disconnected',{exact:true}).waitFor();
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await tab(page,'Overview').waitFor();
      assert.equal(await page.getByText('Fixture disconnected',{exact:true}).count(),0);
      const finder=tab(page,'Find my team');
      await finder.click();
      await page.locator('#find-team').selectOption('Aspen');
      assert(await page.getByRole('button',{name:'Enter score',exact:true}).isDisabled());
      await tab(page,'Pool play & scores').click();
      assert.equal(await page.locator('.match-row .score-action').count(),0);
      await tab(page,'Playoffs').click();
      assert.equal(await page.getByRole('button',{name:'Enter score',exact:true}).count(),0);
      await page.getByRole('button',{name:'Junior',exact:true}).click();
      await tab(page,'Overview').waitFor();
      assert.match(await page.locator('.title-overline').innerText(),/Completed/);

      const startPools = page.getByRole('button',{name:'Start pool play'});
      await startPools.waitFor();
      await tab(page,'Control Center').click();
      const card = name => page.locator('.center-division')
        .filter({has:page.getByRole('heading',{name,exact:true})});
      const statusOf = (name, phase) => card(name).getByText(phase,{exact:true}).waitFor();
      await statusOf('Open','Published');
      await statusOf('Recreation','Published');
      await card('Open').locator('summary').filter({hasText:'Outstanding matches'}).last().click();
      assert.equal(await card('Open').locator('.center-fixtures .score-action').count(),0);
      await startPools.click();
      await statusOf('Open','Pool play');
      await statusOf('Recreation','Pool play');
      await statusOf('Intermediate','Pool play');
      await statusOf('Advanced','Playoffs');
      await statusOf('Junior','Completed');
      await startPools.waitFor({state:'hidden'});

      await tab(page,'Overview').click();
      await page.getByRole('button',{name:'Recreation',exact:true}).click();
      await tab(page,'Overview').waitFor();
      assert.match(await page.locator('.title-overline').innerText(),/Pool play active/);
      await tab(page,'Pool play & scores').click();
      await page.getByRole('button',{name:'Enter score',exact:true}).first().waitFor();
      assert.equal(divisionUpdates,1);
      assert.equal(writes.length,0);
      assert.deepEqual(errors,[]);
      console.log('PASS tournament-wide start, preserved advanced phases, and consistent Overview and Control Center');
      return;
    }
    const finder=tab(page,'Find my team');
    await finder.click();
    await page.locator('#find-team').selectOption('Aspen');
    const action=page.getByRole('button',{name:'Enter score',exact:true});
    const initiallyLocked=role!=='owner' && phase!=='reset';
    assert.equal(await action.isDisabled(),initiallyLocked);
    if(initiallyLocked) assert.match(await page.locator('#team-score-lock').innerText(),/round/);
    await page.getByRole('button',{name:pool?'View in pool schedule':'View in bracket'}).click();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'fixture-target');
    assert.equal(await tab(page,pool?'Pool play & scores':'Playoffs').getAttribute('aria-selected'),'true');
    await finder.click();
    assert.equal(await page.locator('#find-team').inputValue(),'Aspen');
    if(initiallyLocked){
      earlier.status='completed';
      await page.clock.fastForward(16000);
      await page.waitForFunction(()=>!document.querySelector('.team-match-actions button')?.disabled);
    }
    await action.click();
    const dialog=page.getByRole('dialog');
    const fields=dialog.getByRole('spinbutton');
    await fields.nth(0).fill('8');await fields.nth(1).fill('8');
    await dialog.locator('[type=submit]').click();
    await dialog.getByRole('alert').waitFor();
    assert.equal(writes.length,0);
    if(stale) {
      // Another scorer finishes this game while the player still has it open.
      target.status='completed';
      target.set_scores=[{match_id:'target',set_number:1,score_a:21,score_b:19}];
      await page.clock.fastForward(16000);
      await page.locator('.team-finder li').first().getByText('Loss · 19–21').waitFor();
    }
    await fields.nth(0).fill('21');await fields.nth(1).fill('12');
    await dialog.locator('[type=submit]').click();
    if(stale) {
      await dialog.getByText(/This matchup changed/).waitFor();
      assert.equal(writes.length,0);
      await dialog.getByRole('button',{name:'Cancel'}).click();
      console.log('PASS stale modal prevented overwrite',role,phase);
      return;
    }
    await dialog.waitFor({state:'hidden'});
    assert.equal(await finder.getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('#find-team').inputValue(),'Aspen');
    assert.deepEqual(writes,[{table:pool?(role==='owner'?'submit_pool_result':'submit_public_pool_result'):'submit_public_playoff_series',
      body:{p_match_id:'target',p_scores:[{set_number:1,score_a:21,score_b:12}]}}]);
    assert.match(await page.locator('.team-finder li').first().innerText(),/Loss · 12–21/);
    if(pool) {
      assert.match(await page.locator('.team-next').innerText(),/vs Canyon/);
      assert.equal(await action.isEnabled(),true);
    } else assert.equal(await action.count(),0);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    if(pool){
      await tab(page,'Pool play & scores').click();
      assert.match(await page.locator('#fixture-target').innerText(),/21–12/);
      assert.equal(await page.locator('#fixture-target button').count(),role==='owner'?1:0);
      assert.match(await page.locator('.standings-table').innerText(),/Aspen/);
    } else {
      await tab(page,'Playoffs').click();
      assert.match(await page.locator('#fixture-target').innerText(),/21–12/);
    }
    await finder.click();
    // An external organizer correction is reflected without losing selection.
    target.set_scores=[{match_id:'target',set_number:1,score_a:12,score_b:21}];
    await page.clock.fastForward(16000);
    await page.locator('.team-finder li').first().getByText('Win · 21–12').waitFor();
    await page.getByRole('button',{name:'Junior',exact:true}).click();
    await finder.click();await page.locator('#find-team option[value=j]').waitFor({state:'attached'});
    assert.equal(await page.locator('#find-team').inputValue(),'');
    assert.equal(await page.locator('#find-team option[value=Aspen]').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,role,phase);
  } finally {await page.close();}
}
try {
  if (lifecycle) {
    await scenario(390,'owner','pool');
  } else if (center) {
    for (const args of [[390,'public','pool'],[390,'visitor','pool'],[390,'owner','pool'],[1280,'owner','single']]) await scenario(...args);
  } else for (const args of [[390,'public','pool'],[390,'visitor','single'],[390,'public','lower'],
    [390,'owner','pool'],[1280,'owner','single'],[390,'public','grand'],[390,'public','reset'],[390,'public','pool',true],[390,'owner','single',true]]) await scenario(...args);
} finally {await browser.close();}
