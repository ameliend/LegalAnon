/* DOM-emulated integration checks. Optional test dependency: jsdom (not shipped in the app). */
const {JSDOM}=require(process.env.LEGALANON_JSDOM||'jsdom');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
async function main(){
  let requests=0,chosen=0;
  const errors=[];
  const dom=new JSDOM(fs.readFileSync('LegalAnon.html','utf8'),{
    url:'file:///LegalAnon.html',runScripts:'dangerously',
    beforeParse(w){
      Object.assign(w,{TextEncoder,TextDecoder,Blob,DecompressionStream});
      Object.defineProperty(w,'crypto',{value:webcrypto});
      w.fetch=()=>{requests++;throw Error('Network forbidden');};
      w.confirm=()=>true;
      w.addEventListener('error',e=>errors.push(e.message));
    }
  });
  const w=dom.window,run=code=>w.eval(code);
  const api=(path,body)=>{w.testBody=body;return run(`api(${JSON.stringify(path)},testBody)`);};
  const buffer=bytes=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  const file=(bytes,name='test.docx')=>({name,size:bytes.byteLength,arrayBuffer:async()=>buffer(bytes)});
  const compressed=fs.readFileSync('artifacts/import-test.docx');
  const result=await api('/api/import',buffer(compressed));
  assert.equal(result.text,fs.readFileSync('artifacts/import-test.txt','utf8'));
  assert(result.entities.some(e=>e.value==='Élodie Durand'));
  assert.equal(w.document.getElementById('reviewPanel').hidden,true);
  w.testFile=file(compressed);await run('importFile(testFile)');
  assert.equal(w.document.getElementById('reviewPanel').hidden,false);
  assert.equal(w.document.getElementById('newDocumentBtn').hidden,false);
  w.document.getElementById('reviewCheck').checked=true;
  w.document.getElementById('reviewCheck').dispatchEvent(new w.Event('change'));
  w.document.getElementById('previewBtn').click();
  const masked=w.document.getElementById('previewText').textContent;
  assert(!masked.includes('Élodie Durand'));
  assert(!masked.includes('elodie@example.test'));
  assert(masked.includes('<script>fiction</script>'));
  const exported=await api('/api/docx',{text:masked});
  const exportedBytes=new Uint8Array(await exported.arrayBuffer());
  fs.mkdirSync('artifacts',{recursive:true});fs.writeFileSync('artifacts/standalone-export.docx',exportedBytes);
  const readBack=await api('/api/extract',buffer(exportedBytes));assert.equal(readBack.text,masked);
  const before=run('JSON.stringify([...mapping])');
  w.reply=file(exportedBytes,'reponse.docx');await run('importRestoreFile(reply)');
  assert.equal(run('restoredOutput'),result.text);
  assert.equal(run('JSON.stringify([...mapping])'),before);
  assert.equal(w.document.getElementById('restorePanel').hidden,false);
  // Existing contextual exclusions, company forms, dates and identifiers.
  const sample='😀\nDocument EUR HT Livraison Annexe A1 N\nSIRET : 123 456 789 00012\nSIREN : 987654321\nSAS ACME CONSEIL\nBETA PARTNERS EURL\nNée le : 12 mars 1985\nMadame Camille Moreau a 38 ans. Camille Moreau.';
  const found=(await api('/api/detect',{text:sample})).entities;
  for(const value of ['123 456 789 00012','987654321','ACME CONSEIL','BETA PARTNERS','12 mars 1985','Camille Moreau','38 ans'])assert(found.some(e=>e.value===value),value);
  for(const value of ['Document','EUR','HT','Livraison','Annexe','A1','N'])assert(!found.some(e=>e.value===value),value);
  for(const e of found)for(const [a,b] of e.spans)assert.equal([...sample].slice(a,b).join(''),e.value);
  // Manual selection still overrides automatic exclusions.
  run("addEntity('NOTE','AUTRE')");assert(run("entities.some(e=>e.value==='NOTE'&&e.source==='Ajout manuel')"));
  // Corrupt/truncated/oversized ZIP metadata must fail, keeping the previous document.
  await assert.rejects(api('/api/extract',new ArrayBuffer(8)));
  const corrupt=exportedBytes.slice();corrupt[Buffer.from(corrupt).indexOf('<w:body>')+8]^=1;
  await assert.rejects(api('/api/extract',buffer(corrupt)));
  const oversized=exportedBytes.slice(),view=new DataView(oversized.buffer);
  for(let i=0;i<oversized.length-46;i++)if(view.getUint32(i,true)===0x02014b50){view.setUint32(i+24,41*1024*1024,true);break;}
  await assert.rejects(api('/api/extract',buffer(oversized)),/volumineux/);
  w.testFile=file(new Uint8Array(8));await run('importFile(testFile)');assert.equal(run('text'),result.text);
  // A cancelled new-document confirmation preserves the table; acceptance clears everything.
  w.confirm=()=>false;w.document.getElementById('newDocumentBtn').click();assert.equal(run('JSON.stringify([...mapping])'),before);
  w.confirm=()=>true;w.document.getElementById('fileInput').click=()=>{chosen++;};
  w.document.getElementById('newDocumentBtn').click();
  assert.equal(chosen,1);assert.equal(run('mapping.size'),0);assert.equal(run('text'),'');assert.equal(run('restoredOutput'),'');
  assert.equal(w.document.getElementById('reviewPanel').hidden,true);
  assert.equal(requests,0);assert.deepEqual(errors,[]);
  dom.window.close();
  console.log('PASS: standalone HTML initialization, compressed Word import, detection/exclusions, Unicode offsets, pseudonymization, Word export and exact restoration, manual selection, invalid ZIP rejection, reset, no network requests. DOM emulation; native browser rendering not covered.');
}
main().catch(e=>{console.error(e);process.exit(1);});
