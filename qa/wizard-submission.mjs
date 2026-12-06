// Run with a Supabase-configured production build. All API traffic stays in the fixture.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { webkit } from 'playwright';

const root = process.argv[2] ?? 'dist';
const html = await readFile(root + '/index.html', 'utf8');
const entry = html.match(/src="[^"]*\/(assets\/index-[^"]+\.js)"/)[1];
const source = await readFile(root + '/' + entry, 'utf8');
const project = source.match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1];
const browser = await webkit.launch();
try {
  const page = await browser.newPage({viewport:{width:Number(process.env.QA_WIDTH ?? 1280),height:900}});
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({
    access_token:'fixture', refresh_token:'fixture', expires_at:Date.now()/1000+3600, user:{id:'owner'},
  })), 'sb-' + project + '-auth-token');
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const parents = [];
  const divisions = [];
  const attempts = {create:0, add:0};
  let posted = Promise.withResolvers();
  let response = Promise.withResolvers();
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname === 'qa.local') {
      const path = url.pathname.replace('/tournament_builder/', '') || 'index.html';
      const type = {html:'text/html', js:'text/javascript', css:'text/css', woff2:'font/woff2', svg:'image/svg+xml', webmanifest:'application/manifest+json'};
      return route.fulfill({contentType:type[path.split('.').pop()],body:await readFile(root+'/'+path)});
    }
    assert.equal(url.hostname, project+'.supabase.co');
    const table = url.pathname.split('/').pop();
    if (req.method() === 'POST') {
      assert.equal(table, 'create_tournament_division');
      const { p_bundle: bundle, p_existing_tournament_id: parentId } = req.postDataJSON();
      const action = parentId ? 'add' : 'create';
      if (!parentId) {
        assert.equal(bundle.competitionDivisionName,'Division 1');
        assert.equal(bundle.divisions[0].name,'Custom finals');
      }
      attempts[action]++;
      posted.resolve();
      if (!await response.promise) return route.fulfill({status:400,json:{message:'Fixture rejected submission'}});
      const id = 'division-' + divisions.length;
      if (!parentId) parents.push({...bundle.tournament,owner_id:'owner'});
      divisions.push({...bundle.tournament, id, tournament_id:parentId ?? bundle.tournament.id,
        name:bundle.competitionDivisionName, sort_order:divisions.length});
      assert.equal(bundle.matches.length,1);
      return route.fulfill({json:id});
    }
    assert.equal(req.method(),'GET');
    const id = url.searchParams.get('id')?.slice(3);
    if (table === 'tournaments' && id === 'slow') {
      started.resolve();
      await pending.promise;
      return route.fulfill({status:404,json:{message:'Old detail request'}});
    }
    const data = table === 'tournaments' ? (id ? parents.find(t=>t.id===id) : parents.filter(t => !url.searchParams.has('owner_id') || url.searchParams.get('owner_id')==='eq.'+t.owner_id))
      : table === 'competition_divisions' ? divisions : [];
    return route.fulfill({json:data});
  });
  await page.goto('https://qa.local/tournament_builder/?t=slow');
  await started.promise;
  const menu = page.getByRole('button',{name:'Open menu'});
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button',{name:'New tournament',exact:true}).click();
  const button = page.locator('form button[type=submit]');
  async function checkIdle(label) {
    await button.waitFor();
    assert.equal(await button.isEnabled(),true, label+' is disabled before submission');
    assert.equal((await button.innerText()).trim(), label);
  }
  await checkIdle('Create tournament');
  assert.equal(await page.title(), 'Tournament Manager');
  assert.equal(await page.locator('.brand-words strong').innerText(), 'Tournament Manager');
  assert.equal(await page.locator('.brand-words small').innerText(), 'PLAN · PLAY · TRACK');
  assert.match(await page.locator('.footer-bottom').innerText(), /VERSION 1\.0\.0/);
  assert.equal(await page.locator('#division-name').inputValue(), 'Division 1');
  assert.equal(await page.locator('#bracket-name-0').inputValue(), 'Playoffs');
  const preset = page.getByLabel('Playoff structure');
  assert.equal(await preset.locator('option:checked').innerText(), 'Single playoff bracket (default)');
  await preset.selectOption('multi');
  assert.equal(await page.locator('#bracket-name-0').inputValue(), 'Gold');
  assert.equal(await page.locator('#bracket-name-1').inputValue(), 'Silver');
  await page.getByRole('button',{name:'Add playoff bracket',exact:true}).click();
  assert.equal(await page.locator('#bracket-name-2').inputValue(), 'Bronze');
  await preset.selectOption('single');
  assert.equal(await page.locator('#bracket-name-0').inputValue(), 'Playoffs');
  await page.locator('#bracket-name-0').fill('Custom finals');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1));
  pending.resolve();
  await page.locator('#t-name').fill('Fixture Cup');
  async function checkSubmission(table, label) {
    await page.locator('#teams').fill('Aspen\nSummit');
    await page.locator('#poolCount').fill('1');
    for (const success of [false,true]) {
      response = Promise.withResolvers();
      posted = Promise.withResolvers();
      await page.locator('form.builder-layout').evaluate(form => {
        form.requestSubmit();
        form.requestSubmit();
      });
      await page.waitForFunction(()=>document.querySelector('form button[type=submit]')?.disabled);
      await posted.promise;
      assert.equal(attempts[table], success ? 2 : 1);
      response.resolve(success);
      if (!success) {
        await page.getByText('Fixture rejected submission',{exact:true}).waitFor();
        await checkIdle(label);
      } else {
        await page.getByRole('tab',{name:'Overview',exact:true}).waitFor();
        assert.equal(attempts[table],2);
      }
    }
  }
  await checkSubmission('create','Create tournament');
  await page.getByRole('button',{name:'Add division',exact:true}).click();
  await checkIdle('Add division');
  await page.locator('#division-name').fill('Junior');
  await checkSubmission('add','Add division');
  assert.equal(parents.length,1);
  assert.equal(divisions.length,2);
  assert.equal(new URL(page.url()).searchParams.get('d'),divisions[1].id);
  // Switch accounts while the previous organizer's save is still pending.
  await page.getByRole('button',{name:'Add division',exact:true}).click();
  await page.locator('#division-name').fill('Previous organizer division');
  await page.locator('#teams').fill('Aspen\nSummit');
  await page.locator('#poolCount').fill('1');
  response = Promise.withResolvers();
  posted = Promise.withResolvers();
  await button.click();
  await posted.promise;
  await page.evaluate(key => {
    const channel = new BroadcastChannel(key);
    const session = {access_token:'second',refresh_token:'fixture',expires_at:Date.now()/1000+3600,user:{id:'second'}};
    localStorage.setItem(key, JSON.stringify(session));
    channel.postMessage({event:'SIGNED_IN',session});
    channel.close();
  }, 'sb-' + project + '-auth-token');
  await page.waitForFunction(() => !location.search && !document.querySelector('form.builder-layout'));
  const completed = page.waitForResponse(res => res.url().endsWith('/rpc/create_tournament_division'));
  response.resolve(true);
  await completed;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).search, '');
  assert(!await page.getByText(/Previous organizer division/).count());
  const expired = await browser.newPage();
  const key = 'sb-' + project + '-auth-token';
  await expired.addInitScript(key => localStorage.setItem(key, JSON.stringify({
    access_token:'expired',refresh_token:'expired',expires_at:Math.floor(Date.now()/1000)-60,user:{id:'owner'},
  })), key);
  const refresh = Promise.withResolvers();
  const afterExpiry = [];
  await expired.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'qa.local') {
      const file = url.pathname.replace('/tournament_builder/', '') || 'index.html';
      const types = {html:'text/html',js:'text/javascript',css:'text/css',woff2:'font/woff2',svg:'image/svg+xml'};
      return route.fulfill({contentType:types[file.split('.').pop()],body:await readFile(root+'/'+file)});
    }
    assert.equal(url.hostname,project+'.supabase.co');
    if (url.pathname.endsWith('/auth/v1/token')) {
      refresh.resolve();
      return route.fulfill({status:400,json:{error:'invalid_grant',message:'Fixture refresh token expired'}});
    }
    afterExpiry.push(url.pathname + url.search);
    return route.fulfill({json:[]});
  });
  await expired.goto('https://qa.local/tournament_builder/');
  await refresh.promise;
  await expired.waitForFunction(key => !localStorage.getItem(key), key);
  await expired.locator('.topbar-actions').getByRole('button',{name:'Organizer sign in'}).click();
  const signIn = expired.getByRole('dialog',{name:'Organizer sign in'});
  assert.equal(await signIn.locator('.modal-kicker').innerText(), 'ORGANIZER ACCESS');
  await signIn.getByLabel('Email address').waitFor();
  for (const path of afterExpiry) {
    const request = new URL(path, 'https://fixture.invalid');
    assert.equal(request.pathname, '/rest/v1/tournaments');
    assert.equal(request.searchParams.get('status'), 'neq.draft');
    assert(!request.searchParams.has('owner_id'));
  }
  await expired.close();
  console.log('PASS branding, wizard defaults and presets, intentional custom names, and organizer sign-in');
} finally {
  await browser.close();
}
