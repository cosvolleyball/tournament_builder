import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webkit} from 'playwright';
const root = process.argv[2] || 'dist';
const project = process.argv[3] || 'fixture';
const browser = await webkit.launch();
const teams = ['Aspen','Bears','Canyon','Dunes'].map((name,i)=>({id:'t'+i,seed:i+1,name}));
const a = 't0', b = 't1', c = 't2', d = 't3';
function match(id,round_number,sequence,team_a_id,team_b_id,extra={}) {
  return {id,round_number,sequence,team_a_id,team_b_id,status:'scheduled',set_scores:[],...extra};
}
try {
for(const width of [390,1280]) for(const role of ['public','visitor','owner']) {
  const page=await browser.newPage({viewport:{width,height:844},isMobile:width===390,hasTouch:width===390});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let status='pool_play', poolOnly=false;
  const pool=[match('p1',1,1,a,b,{pool_id:'alpha'}),match('p2',2,2,c,d,{pool_id:'alpha'})];
  const brackets=[{id:'gold',name:'Gold',format:'double'},{id:'silver',name:'Silver',format:'single'}];
  const playoffs=brackets.flatMap(({id})=>[
    match(id+'1',1,1,d,b,{playoff_phase:'upper',bracket_id:id}),
    match(id+'2',1,2,c,a,{playoff_phase:'upper',bracket_id:id,status:'completed'}),
    match(id+'3',2,3,d,c,{playoff_phase:'upper',bracket_id:id}),
    ...(id==='gold'?[match('g4',1,101,a,b,{playoff_phase:'lower',bracket_id:id}),
      match('g5',1,201,a,d,{playoff_phase:'lower',bracket_id:id}),
      match('g6',3,1,null,null,{playoff_phase:'grand',bracket_id:id})]:[])]);
  if(role!=='public') await page.addInitScript(({key,role})=>localStorage.setItem(key,JSON.stringify({
    access_token:'fixture-token',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+3600,
    user:{id:role,email:role+'@example.invalid'}
  })),{key:'sb-'+project+'-auth-token',role});
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.hostname.endsWith('.supabase.co')){
      const table=url.pathname.split('/').pop();
      const parent={id:'tour',owner_id:'owner',name:'Winter Open',sport:'Volleyball',status};
      const division={id:'div',tournament_id:'tour',sort_order:0,name:'Open',status,pool_sets:1};
      let data=({tournaments:url.searchParams.has('id')?parent:[],competition_divisions:[division],teams,
        pools:[{id:'alpha',label:'Pool A',sort_order:0}],pool_teams:teams.map(t=>({pool_id:'alpha',team_id:t.id})),
        playoff_brackets:poolOnly?[]:brackets.map(bracket=>({...bracket,status:status==='playoffs'?'active':'draft'})),matches:url.searchParams.get('stage')==='eq.pool'?pool:status==='playoffs'?playoffs:[]})[table]??[];
      return r.fulfill({json:data,headers:{'access-control-allow-origin':'*'}});
    }
    assert.equal(url.hostname,'qa.local');
    const file=url.pathname.replace('/tournament_builder/','')||'index.html';
    return r.fulfill({contentType:({html:'text/html',css:'text/css',js:'text/javascript',woff2:'font/woff2',svg:'image/svg+xml'})[file.split('.').pop()],body:await readFile(root+'/'+file)});
  });
  const go=()=>page.goto('https://qa.local/tournament_builder/?t=tour');
  const tab=name=>page.getByRole('tab',{name,exact:true}).click();
  const overflow=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'horizontal overflow');
  await go();await tab('Playoffs');
  const owner=role==='owner';
  assert.equal(await page.getByRole('heading',{name:'Organizer pool review'}).count(),Number(owner));
  assert.equal(await page.getByText('Who qualifies for playoffs?',{exact:true}).count(),Number(owner));
  assert.equal(await page.locator('.playoff-approval').count(),Number(owner));
  assert.equal(await page.getByRole('button',{name:'Open',exact:true}).count(),1);
  if (owner) {
    await page.getByLabel('Qualification method').selectOption('overall');
    await page.getByLabel('Total teams advancing').fill('2');
    const count = page.getByText('2 would advance based on this rule.');
    const button = page.getByRole('button',{name:'Apply qualifiers to playoff brackets'});
    const [textBox,buttonBox,containerBox] = await Promise.all([
      count.boundingBox(),button.boundingBox(),page.locator('.qualifier-actions').boundingBox(),
    ]);
    assert(textBox && buttonBox && containerBox);
    assert(buttonBox.y > textBox.y + textBox.height, 'Qualifiers button must sit below the summary');
    assert(Math.abs(buttonBox.x - textBox.x) <= 1, 'Qualifiers button must be left aligned');
    assert(Math.abs(textBox.width - containerBox.width) <= 1, 'Qualifiers summary must use the full width');
    await button.click();
    await page.getByText('2 of 4 currently selected').waitFor();
  }
  if(!owner){assert.match(await page.locator('.playoff-review-card').innerText(),/Waiting for the organizer/);assert.equal(await page.locator('.bracket-scroll').count(),0);}
  await overflow();await tab('Pool play & scores');
  assert.equal(await page.locator('.match-row button').count(),owner?2:1);
  if(!owner)assert.match(await page.locator('.match-row').nth(1).innerText(),/Waiting for pool round 1/);
  // A refreshed public view should unlock the second round immediately.
  pool[0].status='completed';pool[0].set_scores=[{match_id:'p1',set_number:1,score_a:21,score_b:10}];
  await page.reload();await tab('Pool play & scores');
  await page.locator('.match-row').nth(1).getByRole('button').click();
  await page.getByRole('dialog').waitFor();await overflow();
  status='playoffs';await page.reload();await tab('Playoffs');
  const lists=page.locator('.approved-seeds ol');
  assert.equal(await lists.count(),2);
  assert.deepEqual(await lists.first().locator('li').allTextContents(),['Dunes','Canyon','Aspen','Bears']);
  assert.equal(await page.getByText('Who qualifies for playoffs?',{exact:true}).count(),0);
  const upperLate=page.getByRole('region',{name:"Gold winners' bracket"}).locator('.bracket-match').last();
  assert.equal(await upperLate.getByRole('button').count(),Number(owner));
  if(!owner)assert.match(await upperLate.innerText(),/round 1 to finish/);
  const lowerLate=page.getByRole('region',{name:"Gold losers' bracket"}).locator('.bracket-match').last();
  assert.equal(await lowerLate.getByRole('button').count(),Number(owner));
  if(!owner)assert.match(await lowerLate.innerText(),/lower bracket round 1/);
  const singleLate=page.getByRole('region',{name:'Silver active playoff bracket'}).locator('.bracket-match').last();
  assert.equal(await singleLate.getByRole('button').count(),Number(owner));
  await overflow();
  status='completed';poolOnly=true;await page.reload();await tab('Playoffs');
  await page.getByRole('heading',{name:'Final pool standings'}).waitFor();
  assert.equal(await lists.count(),0);
  assert.deepEqual(errors,[]);
  console.log(width,role,'review, seed order, pool unlock, both bracket paths, pool-only standings passed');
  await page.close();
}
} finally {await browser.close();}
