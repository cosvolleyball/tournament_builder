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
  const page = await browser.newPage({viewport:{width:1280,height:900}});
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({
    access_token:'fixture', refresh_token:'fixture', expires_at:Date.now()/1000+3600, user:{id:'owner'},
  })), 'sb-' + project + '-auth-token');
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const parents = [];
  const divisions = [];
  const attempts = {tournaments:0, competition_divisions:0};
  let heldTable = 'tournaments';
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
      if (table === heldTable) {
        attempts[table]++;
        posted.resolve();
        const ok = await response.promise;
        if (!ok) return route.fulfill({status:400,json:{message:'Fixture rejected submission'}});
      }
      if (table === 'tournaments') parents.push(req.postDataJSON());
      if (table === 'competition_divisions') divisions.push(req.postDataJSON());
      return route.fulfill({status:201,body:''});
    }
    assert.equal(req.method(),'GET');
    const id = url.searchParams.get('id')?.slice(3);
    if (table === 'tournaments' && id === 'slow') {
      started.resolve();
      await pending.promise;
      return route.fulfill({status:404,json:{message:'Old detail request'}});
    }
    const data = table === 'tournaments' ? (id ? parents.find(t=>t.id===id) : parents)
      : table === 'competition_divisions' ? divisions : [];
    return route.fulfill({json:data});
  });
  await page.goto('https://qa.local/tournament_builder/?t=slow');
  await started.promise;
  await page.getByRole('button',{name:'New tournament',exact:true}).click();
  const button = page.locator('form button[type=submit]');
  async function checkIdle(label) {
    await button.waitFor();
    assert.equal(await button.isEnabled(),true, label+' is disabled before submission');
    assert.equal((await button.innerText()).trim(), label);
  }
  await checkIdle('Create tournament');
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
  await checkSubmission('tournaments','Create tournament');
  heldTable='competition_divisions';
  await page.getByRole('button',{name:'Add division',exact:true}).click();
  await checkIdle('Add division');
  await page.locator('#division-name').fill('Junior');
  await checkSubmission('competition_divisions','Add division');
  assert.equal(parents.length,1);
  assert.equal(divisions.length,2);
  assert.equal(new URL(page.url()).searchParams.get('d'),divisions[1].id);
  console.log('PASS navigation during pending detail load, duplicate submission, failed retry and success for both wizards');
} finally {
  await browser.close();
}
