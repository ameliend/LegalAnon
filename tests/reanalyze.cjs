/* State-level frontend regression tests, without a browser or external services. */
const vm=require('node:vm');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
function element(){
  const children=new Map();
  return {textContent:'',value:'',checked:false,hidden:false,disabled:false,title:'',className:'',dataset:{},
    classList:{toggle(){},add(){},remove(){}},addEventListener(){},setAttribute(){},removeAttribute(){},
    append(){},replaceChildren(){},focus(){},click(){return this.onclick?.();},
    querySelector(selector){if(!children.has(selector))children.set(selector,element());return children.get(selector);}};
}
async function main(){
  const nodes=new Map();
  const document={getElementById(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);},
    createDocumentFragment:element,createElement:element,createTextNode:text=>({textContent:text})};
  const context=vm.createContext({document,window:{addEventListener(){},getSelection(){return null;}},crypto:webcrypto,
    console,Intl,Node:{TEXT_NODE:3},setTimeout:()=>0,clearTimeout(){},confirm:()=>true,
    fetch:async()=>({ok:true,json:async()=>({token:'test-token',engine:'test engine',ner:false,excluded_words:[]})})});
  const run=source=>vm.runInContext(source,context);
  await run(fs.readFileSync('static/app.js','utf8'));
  await run(`loadDocument('Camille Moreau — Catégorie — secret — Paris — 987654321 — ACME',[
    {value:'Camille Moreau',category:'PERSONNE',source:'Ancien moteur'},
    {value:'Catégorie',category:'PERSONNE',source:'Ancien moteur'},
    {value:'987654321',category:'IDENTIFIANT',source:'Ancien moteur'}
  ],'test-fictif.docx')`);
  run(`addEntity('secret','AUTRE');entities.find(e=>e.value==='987654321').enabled=false;dismissedValues.add('paris');
    document.getElementById('reviewCheck').checked=true;pseudonymize();
    restoreInputText=document.getElementById('previewText').textContent;restoreFilename='ancienne-reponse.docx';restoreText();`);
  const original=run('text');
  const oldMapping=run('JSON.stringify([...mapping])');
  const oldNamePlaceholder=run("entities.find(e=>e.value==='Camille Moreau').placeholder");
  run(`api=async()=>({entities:[
    {value:'Camille Moreau',category:'PERSONNE',source:'Nouveau moteur'},
    {value:'987654321',category:'IDENTIFIANT',source:'Nouveau moteur'},
    {value:'secret',category:'ORGANISATION',source:'Nouveau moteur'},
    {value:'Paris',category:'LIEU',source:'Nouveau moteur'},
    {value:'ACME',category:'ORGANISATION',source:'Nouveau moteur'}
  ]})`);
  await nodes.get('reanalyzeBtn').onclick();
  const actual=JSON.parse(run('JSON.stringify(entities)'));
  assert(!actual.some(e=>e.value==='Catégorie'));
  assert(!actual.some(e=>e.value==='Paris'));
  assert(actual.some(e=>e.value==='ACME'));
  assert.equal(actual.find(e=>e.value==='secret').source,'Ajout manuel');
  assert.equal(actual.find(e=>e.value==='secret').category,'AUTRE');
  assert.equal(actual.find(e=>e.value==='987654321').enabled,false);
  assert.equal(actual.find(e=>e.value==='Camille Moreau').placeholder,oldNamePlaceholder);
  assert.equal(run('JSON.stringify([...mapping])'),oldMapping);
  assert.equal(run('restoreFilename'),'ancienne-reponse.docx');
  assert.equal(run('restoredOutput'),original);
  assert.equal(nodes.get('reviewCheck').checked,false);
  assert.equal(nodes.get('previewText').textContent,'');
  run('restoreText()');assert.equal(run('restoredOutput'),original);
  // Failed reanalysis is non-destructive.
  const saved=run('JSON.stringify(entities)');
  run("api=async()=>{throw Error('Moteur indisponible pour le test');}");await nodes.get('reanalyzeBtn').onclick();
  assert.equal(run('JSON.stringify(entities)'),saved);
  assert.equal(run('JSON.stringify([...mapping])'),oldMapping);
  assert.equal(run('busy'),false);
  assert(nodes.get('toast').textContent.includes('indisponible'));
  console.log('PASS: reanalysis refreshes automatic proposals and preserves manual choices, historical mapping and restored response; failures are non-destructive.');
}
main().catch(error=>{console.error(error);process.exit(1);});
