/* Real local-server restarts, using an isolated port and fictional document. */
const {chromium}=require(process.env.LEGALANON_PLAYWRIGHT||'playwright');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const net=require('node:net');
const fs=require('node:fs');
const assert=require('node:assert/strict');
async function main(){
  const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  const base=`http://127.0.0.1:${port}`;
  let child,browser;
  const start=()=>new Promise((resolve,reject)=>{
    child=spawn(process.env.LEGALANON_PYTHON||'python3',['server.py','--port',String(port)],{stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',data=>{output+=data;if(output.includes('LegalAnon :'))resolve();});
    child.once('error',reject);child.once('exit',code=>{if(!output.includes('LegalAnon :'))reject(Error('Test server failed to start: '+code));});
  });
  const stop=async()=>{if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill('SIGTERM');await exited;}};
  try{
    await start();browser=await chromium.launch({executablePath:process.env.LEGALANON_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
    const page=await browser.newPage();page.on('dialog',dialog=>dialog.accept());
    await page.goto(base);await page.locator('#workView').waitFor({state:'visible'});
    await page.locator('#fileInput').setInputFiles('artifacts/import-test.docx');await page.locator('#paper').waitFor({state:'visible'});
    const original=await page.locator('#paper').textContent();await page.locator('#reviewCheck').check();await page.locator('#previewBtn').click();
    const pseudo=await page.locator('#previewText').textContent();assert(pseudo.includes('[PERSONNE_'));assert(!pseudo.includes('Élodie Durand'));
    const oldToken=(await (await page.request.get(base+'/api/status')).json()).token;
    await stop();await start();
    const rejected=await page.request.post(base+'/api/detect',{headers:{'X-LegalAnon-Token':oldToken},data:{text:'Fiction'}});assert.equal(rejected.status(),403);
    const download=page.waitForEvent('download');await page.locator('#exportDocx').click();await (await download).saveAs('artifacts/reconnected-pseudonymized.docx');
    assert.equal(await page.locator('#previewText').textContent(),pseudo);assert.equal(await page.locator('#paper').textContent(),original);
    await page.locator('#goRestore').click();await stop();await start();
    await page.locator('#restoreFileInput').setInputFiles('artifacts/reconnected-pseudonymized.docx');
    await page.locator('#restoreFileName').filter({hasText:'reconnected-pseudonymized.docx'}).waitFor();
    assert.equal(await page.locator('#restoredText').textContent(),original);
    // A restart in the narrow gap between GET status and POST is recovered once.
    let attempts=0;
    await page.route('**/api/docx',async route=>{attempts++;if(attempts===1)await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:'Requête locale non autorisée.'})});else await route.continue();});
    const restored=page.waitForEvent('download');await page.locator('#downloadRestored').click();await (await restored).saveAs('artifacts/reconnected-restored.docx');assert.equal(attempts,2);
    await page.unroute('**/api/docx');
    // Genuine denials still fail, with no endless retry or state reset.
    attempts=0;
    await page.route('**/api/docx',async route=>{attempts++;await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:'Requête locale non autorisée.'})});});
    await page.locator('#downloadRestored').click();await page.locator('#toast.error').filter({hasText:'Requête locale non autorisée.'}).waitFor();assert.equal(attempts,2);
    assert.equal(await page.locator('#restoredText').textContent(),original);await page.unroute('**/api/docx');
    // Connection loss keeps the session usable when the engine returns.
    await stop();await page.locator('#downloadRestored').click();await page.locator('#toast.error').filter({hasText:/moteur local est injoignable/}).waitFor();
    assert.equal(await page.locator('#restoredText').textContent(),original);await start();
    const resumed=page.waitForEvent('download');await page.locator('#downloadRestored').click();await (await resumed).saveAs('artifacts/reconnected-after-outage.docx');
    const status=await (await page.request.get(base+'/api/status')).json();
    const exported=await page.request.post(base+'/api/extract',{headers:{'X-LegalAnon-Token':status.token},data:fs.readFileSync('artifacts/reconnected-after-outage.docx')});assert.equal((await exported.json()).text,original);
    fs.writeFileSync('artifacts/reconnect-report.json',JSON.stringify({result:'passed',checks:['expired token rejected by server','export after real restart without reload','source text preserved','mapping preserved after second restart','one bounded retry on token rejection','genuine rejection not bypassed','outage preserves current document','download resumes after outage']},null,2));
    console.log('PASS: 8 reconnection checks, with real server restarts and no page reload.');
  }finally{if(browser)await browser.close();await stop();}
}
main().catch(error=>{console.error(error);process.exit(1);});
