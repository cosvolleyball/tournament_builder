// Use the shared tournament fixture: node qa/team-dashboard.mjs dist fixture --control-center
import assert from 'node:assert/strict';

export async function verifyControlCenter({page, role, pool, matches, writes, width}) {
  await page.getByRole('tab',{name:'Overview',exact:true}).waitFor();
  const tab = page.getByRole('tab',{name:'Control Center',exact:true});
  if (role !== 'owner') {
    assert.equal(await tab.count(),0);
    assert.equal(await page.locator('.control-center').count(),0);
    console.log('PASS Control Center unavailable to',role);
    return;
  }
  await tab.click();
  const open = page.getByRole('article').filter({has:page.getByRole('heading',{name:'Open',exact:true})});
  const group = open.locator('section').filter({has:page.getByRole('heading',{name:pool?'Pool B':'Summit',exact:true})});
  await group.waitFor();
  assert.equal(await page.getByRole('article').count(),2);
  assert.match(await page.locator('.center-overview dl').innerText(),/5/);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+2));
  await group.locator('summary').filter({hasText:'Outstanding matches'}).click();
  const row = group.getByRole('listitem').filter({hasText:'Bears vs Aspen'}).filter({hasText:'Round 2'});
  await row.getByRole('button',{name:'Enter with override'}).click();
  const dialog = page.getByRole('dialog');
  async function save(a,b) {
    const inputs = dialog.getByRole('spinbutton');
    await inputs.nth(0).fill(a);await inputs.nth(1).fill(b);
    await dialog.locator('[type=submit]').click();
    await dialog.waitFor({state:'hidden'});
  }
  await save('21','14');
  await group.locator('summary').filter({hasText:'Results (2)'}).click();
  const scored = group.getByRole('listitem').filter({hasText:'21–14'});
  await scored.getByRole('button',{name:'Edit score'}).click();
  await save('15','21');
  await group.getByText('15–21',{exact:true}).waitFor();
  assert.deepEqual(writes.map(w=>[w.table,w.body.p_match_id]), [
    [pool?'submit_pool_result':'submit_public_playoff_series','target'],
    [pool?'submit_pool_result':'correct_playoff_series','target'],
  ]);
  assert.equal(await tab.getAttribute('aria-selected'),'true');
  if(pool) {
    for(const m of matches) m.status='completed';
    await page.clock.fastForward(16000);
    await open.getByRole('button',{name:'Review pools & finalize playoffs'}).click();
    await page.getByRole('heading',{name:'Organizer pool review'}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('d'),'div');
    await tab.click();
    await group.getByRole('button',{name:'Pool schedule'}).click();
    await page.getByRole('heading',{name:'Pool B standings'}).waitFor();
  } else {
    await group.getByRole('button',{name:'View bracket'}).click();
    await page.waitForFunction(()=>document.activeElement.id==='bracket-silver');
    assert.equal(new URL(page.url()).searchParams.get('d'),'div');
  }
  console.log('PASS Control Center',width,pool?'pool progression, corrections, review and pool navigation':'playoff scoring, corrections and bracket navigation');
}
