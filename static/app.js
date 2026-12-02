'use strict';
const $ = id => document.getElementById(id);
const labels = {MONTANT:'Montant',IBAN:'IBAN',PERSONNE:'Personne',ADRESSE:'Adresse',AGE:'Âge',DATE:'Date',EMAIL:'E-mail',TELEPHONE:'Téléphone',IDENTIFIANT:'Identifiant',ORGANISATION:'Organisation',LIEU:'Lieu',AUTRE:'Autre'};
let token='', text='', entities=[], counter=0, mapping=new Map(), filename='';
let selectionValue='', version=0, busy=false, sourceExtra=false, toastTimer;
let restoreFilename='', restoreInputText='', restoredOutput='', documentTag='';
let statusRequest=null;
const dismissedValues=new Set();

function toast(message,error=false) {
  $('toast').textContent=message;
  $('toast').classList.toggle('error',error);
  $('toast').hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('toast').hidden=true,error?8000:4000);
}
async function localFetch(path,options) {
  try { return await fetch(path,options); }
  catch { throw Error('Le moteur local est injoignable. Redémarrez-le puis réessayez, sans fermer cet onglet.'); }
}
async function refreshLocalStatus() {
  if(typeof LegalAnonStandalone!=='undefined')return;
  if(statusRequest) return statusRequest;
  statusRequest=(async()=>{
    const response=await localFetch('/api/status',{cache:'no-store'});
    if(!response.ok) {
      let result; try { result=await response.json(); } catch {}
      throw Error(result?.error||'Le moteur local est indisponible. Réessayez sans fermer cet onglet.');
    }
    const status=await response.json();
    token=status.token;
  })();
  try { await statusRequest; } finally { statusRequest=null; }
}
async function api(path,body,raw=false) {
  if(typeof LegalAnonStandalone!=='undefined')return LegalAnonStandalone.api(path,body);
  // A server restart rotates its token; refreshing here preserves the loaded document and mapping.
  await refreshLocalStatus();
  const requestBody=raw?body:JSON.stringify(body);
  const send=()=>localFetch(path,{method:'POST',headers:{'X-LegalAnon-Token':token,...(!raw?{'Content-Type':'application/json'}:{})},body:requestBody});
  let response=await send();
  // Handle a restart between the status request and the document request. Retry only once.
  if(response.status===403) {
    await refreshLocalStatus();
    response=await send();
  }
  if(!response.ok) {
    let result; try { result=await response.json(); } catch {}
    throw Error(result?.error||'Le serveur local est indisponible.');
  }
  return path==='/api/docx'?response.blob():response.json();
}
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function matches(value) {
  return [...text.matchAll(new RegExp('(?<![\\p{L}\\p{N}_])'+escapeRegex(value)+'(?![\\p{L}\\p{N}_])','giu'))].map(m=>({start:m.index,end:m.index+m[0].length,original:m[0]}));
}
function entityMatches(entity) {
  if(entity.autoSpans) return entity.autoSpans.map(span=>({...span,original:text.slice(span.start,span.end)})).filter(match=>match.original.toLocaleLowerCase('fr')===entity.value.toLocaleLowerCase('fr'));
  return matches(entity.value);
}
function ranges() {
  const occupied=[],out=[];
  for(const entity of [...entities].filter(e=>e.enabled).sort((a,b)=>b.value.length-a.value.length)) {
    for(const match of entityMatches(entity)) {
      if(occupied.some(r=>match.start<r.end&&match.end>r.start)) continue;
      const item={...match,entity}; occupied.push(item); out.push(item);
    }
  }
  return out.sort((a,b)=>a.start-b.start);
}
function nextPlaceholder(category) {
  let value;
  do { value=`[${category}_${documentTag?documentTag+'_':''}${String(++counter).padStart(2,'0')}]`; }
  while(text.includes(value)||mapping.has(value)||entities.some(e=>e.placeholder===value));
  return value;
}
function renderRestore() {
  const ready=!!restoredOutput;
  $('restoreGrid').classList.toggle('import-only',!ready);
  $('restoreDropzone').hidden=ready;
  $('restoredText').hidden=!ready;
  $('restoredText').textContent=restoredOutput;
  $('restorePanel').hidden=!ready;
  $('restoreReplaceBtn').hidden=!ready;
  $('restoreFileName').textContent=restoreFilename||'Aucun document importé';
  $('restoreState').textContent=busy?'Traitement local…':ready?'Restauré':'À importer';
  $('restoreImportBtn').disabled=!mapping.size||busy;
  $('restoreReplaceBtn').disabled=!mapping.size||busy;
  $('copyRestored').disabled=!ready;
  $('downloadRestored').disabled=!ready;
  $('restoreImportHint').textContent=mapping.size?'Glissez votre document Word ici ou choisissez un fichier sur votre ordinateur.':'Pseudonymisez d’abord votre document initial pour pouvoir restaurer ses données.';
}
function clearRestored() {
  restoreFilename=''; restoreInputText=''; restoredOutput='';
  $('restoreNotice').textContent='';
  renderRestore();
}
function invalidate() {
  // Retain already issued pseudonyms: an older AI response must remain restorable.
  $('reviewCheck').checked=false;
  $('previewText').textContent='';
  clearRestored();
}
function addEntity(value,category='PERSONNE',source='Ajout manuel',renderNow=true,autoSpans=null) {
  value=value.trim(); if(!value||!text) return false;
  if(renderNow) dismissedValues.delete(value.toLocaleLowerCase('fr'));
  const existing=entities.find(e=>e.value.toLocaleLowerCase('fr')===value.toLocaleLowerCase('fr'));
  if(existing) {
    existing.enabled=true;
    if(renderNow) {existing.autoSpans=null;existing.source='Ajout manuel';}
    if(renderNow) { invalidate(); render(); toast('Cette expression figure déjà dans la liste.'); }
    return true;
  }
  if(!autoSpans?.length&&!matches(value).length) { if(renderNow) toast('Cette expression exacte est absente du document.',true); return false; }
  entities.push({id:++version,value,category,source,enabled:true,autoSpans,placeholder:nextPlaceholder(category)});
  if(renderNow) { invalidate(); render(); toast('Toutes les occurrences de l’expression ont été ajoutées.'); }
  return true;
}
function renderPaper() {
  const fragment=document.createDocumentFragment(); let position=0;
  for(const range of ranges()) {
    fragment.append(document.createTextNode(text.slice(position,range.start)));
    const mark=document.createElement('mark');
    mark.dataset.category=range.entity.category; mark.dataset.entity=range.entity.id;
    mark.title=`${labels[range.entity.category]} · ${range.entity.placeholder}`;
    mark.textContent=text.slice(range.start,range.end); fragment.append(mark); position=range.end;
  }
  fragment.append(document.createTextNode(text.slice(position))); $('paper').replaceChildren(fragment);
}
function render() {
  const active=ranges();
  $('dropzone').hidden=!!text; $('paper').hidden=!text;
  $('editorGrid').classList.toggle('import-only',!text);
  $('reviewPanel').hidden=!text;
  $('fileName').textContent=filename||'Aucun document importé';
  $('documentState').textContent=text?'Revue en cours':'À importer';
  $('documentMeta').textContent=text?`${active.length} occurrences sélectionnées · ${sourceExtra?'Éléments annexes exclus : vérifier le Word source':'Sélectionnez un mot ou une expression dans le texte'}`:'Importez un fichier Word pour commencer';
  $('entityCount').textContent=entities.filter(e=>e.enabled).length;
  $('reviewCheck').disabled=!text; $('previewBtn').disabled=!text||!$('reviewCheck').checked;
  $('reanalyzeBtn').hidden=!text;
  $('newDocumentBtn').hidden=!text;
  renderRestore();
  renderPaper(); renderEntities();
}
function renderEntities() {
  if(!entities.length) {
    $('entityList').innerHTML='<div class="empty-entities"><span aria-hidden="true">◎</span><p>Aucune entité dans la liste.</p><small>Sélectionnez une expression dans le texte<br>ou ajoutez-la avec le champ ci-dessous.</small></div>';
    return;
  }
  const fragment=document.createDocumentFragment();
  for(const entity of entities) {
    const row=document.createElement('div'); row.className='entity-row';
    const check=document.createElement('input'); check.type='checkbox'; check.checked=entity.enabled;
    check.setAttribute('aria-label',`Protéger ${entity.value}`);
    check.onchange=()=>{entity.enabled=check.checked;invalidate();render();};
    const content=document.createElement('div'); content.className='entity-content';
    const name=document.createElement('div'); name.className='entity-name'; name.textContent=entity.value;
    const detail=document.createElement('div'); detail.className='entity-detail';
    detail.textContent=`${labels[entity.category]} · ${entityMatches(entity).length} occ.`; detail.title=entity.source;
    const placeholder=document.createElement('div'); placeholder.className='entity-detail placeholder'; placeholder.textContent=entity.placeholder;
    content.append(name,detail,placeholder);
    const remove=document.createElement('button'); remove.className='remove'; remove.textContent='×'; remove.setAttribute('aria-label',`Retirer ${entity.value}`);
    remove.onclick=()=>{dismissedValues.add(entity.value.toLocaleLowerCase('fr'));entities=entities.filter(e=>e!==entity);invalidate();render();};
    row.append(check,content,remove); fragment.append(row);
  }
  $('entityList').replaceChildren(fragment);
}
function setView(view) {
  for(const [key,id] of [['work','workView'],['preview','previewView'],['restore','restoreView']]) $(id).hidden=key!==view;
  ['step1','step2','step3'].forEach((id,index)=>{
    const active=['work','preview','restore'][index]===view; $(id).classList.toggle('current',active);
    if(active) $(id).setAttribute('aria-current','step'); else $(id).removeAttribute('aria-current');
  });
  $('workspaceNav').classList.toggle('active',view==='work'||view==='preview');
  $('restoreNav').classList.toggle('active',view==='restore');
}
function pseudonymize() {
  if(!text||!$('reviewCheck').checked) { toast('Vérifiez le document et cochez la confirmation de revue.',true); return; }
  let output='',position=0;
  for(const range of ranges()) {
    let placeholder=range.entity.placeholder;
    if(mapping.has(placeholder)&&mapping.get(placeholder)!==range.original) {
      placeholder=[...mapping].find(([key,value])=>key.startsWith('['+range.entity.category+'_')&&value===range.original)?.[0]||nextPlaceholder(range.entity.category);
    }
    mapping.set(placeholder,range.original);
    output+=text.slice(position,range.start)+placeholder; position=range.end;
  }
  output+=text.slice(position); $('previewText').textContent=output;
  $('resultSummary').textContent=`${ranges().length} occurrences remplacées. ${mapping.size} pseudonymes conservés dans la table, y compris ceux des versions précédentes.`;
  clearRestored(); setView('preview');
}
async function loadDocument(newText,newEntities,name,extra=false) {
  text=newText; filename=name; sourceExtra=extra; entities=[]; counter=0; mapping.clear(); documentTag=crypto.randomUUID().replaceAll('-','').slice(0,8).toUpperCase();
  dismissedValues.clear();
  invalidate();
  // Python uses Unicode code-point offsets; DOM selections use UTF-16 offsets.
  const offsets=[];let offset=0;
  for(const character of text){offsets.push(offset);offset+=character.length;}offsets.push(offset);
  for(const entity of newEntities) {
    const autoSpans=entity.contextual||entity.restricted?entity.spans.map(([a,b])=>({start:offsets[a],end:offsets[b]})):null;
    addEntity(entity.value,entity.category,entity.source,false,autoSpans);
  }
  setView('work'); render();
  if(extra) toast('En-têtes, pieds de page, commentaires et notes ne sont pas importés. Vérifiez le fichier source.',true);
}
async function runBusy(action) {
  if(busy) return; busy=true;
  const buttons=['emptyImportBtn','clearBtn','newDocumentBtn','reanalyzeBtn','restoreImportBtn','restoreReplaceBtn','workspaceNav','restoreNav','step1','step2','step3','previewBtn'];
  buttons.forEach(id=>$(id).disabled=true); $('documentState').textContent='Traitement local…';
  try { await action(); } catch(error) { toast(error.message,true); }
  finally {
    busy=false; buttons.forEach(id=>$(id).disabled=false);
    $('previewBtn').disabled=!text||!$('reviewCheck').checked; renderRestore(); $('documentState').textContent=text?'Revue en cours':'À importer';
  }
}
async function reanalyze() {
  if(busy||!text)return;
  await runBusy(async()=>{
    const result=await api('/api/detect',{text});
    const previous=new Map(entities.map(entity=>[entity.value.toLocaleLowerCase('fr'),entity]));
    const manual=entities.filter(entity=>entity.source==='Ajout manuel');
    const manualKeys=new Set(manual.map(entity=>entity.value.toLocaleLowerCase('fr')));
    const offsets=[];let offset=0;
    for(const character of text){offsets.push(offset);offset+=character.length;}offsets.push(offset);
    const refreshed=[...manual];
    for(const detected of result.entities) {
      const key=detected.value.toLocaleLowerCase('fr');
      if(manualKeys.has(key)||dismissedValues.has(key))continue;
      const old=previous.get(key);
      const autoSpans=detected.contextual||detected.restricted?detected.spans.map(([a,b])=>({start:offsets[a],end:offsets[b]})):null;
      refreshed.push({id:old?.id??++version,value:detected.value,category:detected.category,source:detected.source,autoSpans,
        enabled:old?.enabled??true,placeholder:old&&old.category===detected.category?old.placeholder:nextPlaceholder(detected.category)});
    }
    entities=refreshed;
    $('reviewCheck').checked=false;$('previewText').textContent='';
    // Keep already issued pseudonyms and the imported/restored response untouched.
    render();toast('Analyse actualisée. Vos ajouts manuels et la table de correspondance sont conservés.');
  });
}
function validFile(file) {
  if(!file) return false;
  if(!/\.docx$/i.test(file.name)) {toast('Seuls les fichiers .docx sont pris en charge.',true);return false;}
  if(file.size>12*1024*1024) {toast('Le document dépasse la limite de 12 Mo.',true);return false;}
  return true;
}
async function importFile(file) {
  if(busy||!validFile(file)) return;
  if(text&&!confirm('Remplacer le document initial et effacer sa table de correspondance ?')) return;
  await runBusy(async()=>{const result=await api('/api/import',await file.arrayBuffer(),true);await loadDocument(result.text,result.entities,file.name,result.extra);});
}
async function importRestoreFile(file) {
  if(busy||!validFile(file)) return;
  if(!mapping.size) {toast('Pseudonymisez le document initial avant d’importer un Word à restaurer.',true);return;}
  if(restoreInputText&&!confirm('Remplacer le texte à restaurer ? La table du document source sera conservée.')) return;
  await runBusy(async()=>{
    const result=await api('/api/extract',await file.arrayBuffer(),true);
    clearRestored(); restoreInputText=result.text; restoreFilename=file.name;
    restoreText();
    if(result.extra) toast('Texte principal restauré uniquement. En-têtes, pieds de page, commentaires et notes exclus de l’import et de l’export.',true);
    else toast('Word importé et texte restauré. La table source est conservée.');
  });
}
function restoreText() {
  const input=restoreInputText;
  if(!mapping.size) {toast('Aucune table de correspondance pour ce document.',true);return;}
  if(!input.trim()) {toast('Importez un Word à restaurer.',true);return;}
  let count=0;
  const keys=[...mapping.keys()].sort((a,b)=>b.length-a.length);
  restoredOutput=input.replace(new RegExp(keys.map(escapeRegex).join('|'),'g'),value=>{count++;return mapping.get(value);});
  const unknown=[...new Set((input.match(/\[[A-Z][A-Z0-9_]*_\d+\]/g)||[]).filter(value=>!mapping.has(value)))];
  renderRestore();
  $('restorePanel').querySelector('.review-heading p').textContent=count?'Les valeurs du dossier ont été rétablies.':'Aucun pseudonyme reconnu dans ce fichier.';
  $('restoreNotice').textContent=`${count} occurrences restaurées. ${unknown.length?'Pseudonymes non reconnus : '+unknown.join(', ')+'. Vérifiez les valeurs manuellement.':'Vérifiez le résultat et les éventuels pseudonymes modifiés par l’IA.'}`;

}
function download(blob,name) {
  const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(url),2000);
}
async function copy(value) {
  try {await navigator.clipboard.writeText(value);toast('Texte copié.');}
  catch {toast('Copie indisponible : sélectionnez et copiez le texte manuellement.',true);}
}
function openRestore() {
  if(!mapping.size&&text) {toast('Générez d’abord la version pseudonymisée.',true);return;}
  setView('restore'); renderRestore();
}

// Text review, import/export and navigation.
function selectedText() {
  const selection=window.getSelection();
  if(!selection||selection.isCollapsed||!$('paper').contains(selection.anchorNode)||!$('paper').contains(selection.focusNode))return '';
  return selection.toString().trim();
}
function proposeSelection(value) {
  if(!value)return;if(value.length>1000){toast('Sélectionnez au maximum 1 000 caractères à la fois.',true);return;}
  selectionValue=value;$('selectedValue').textContent=value;$('selectionDialog').showModal();
}
$('paper').addEventListener('mouseup',event=>{
  const selected=selectedText();if(selected){proposeSelection(selected);return;}
  if(event.target.tagName==='MARK') {
    const e=entities.find(e=>e.id===Number(event.target.dataset.entity));
    if(e){$('manualValue').value=e.value;$('manualType').value=e.category;$('manualValue').focus();}return;
  }
  const range=document.caretRangeFromPoint?.(event.clientX,event.clientY);if(!range||range.startContainer.nodeType!==Node.TEXT_NODE)return;
  const node=range.startContainer,index=range.startOffset;
  const word=[...new Intl.Segmenter('fr',{granularity:'word'}).segment(node.textContent)].find(s=>s.isWordLike&&index>=s.index&&index<s.index+s.segment.length);
  if(word)proposeSelection(word.segment);
});
$('paper').addEventListener('keyup',event=>{if(event.key==='Enter'){const value=selectedText();if(value)proposeSelection(value);}});
$('selectionDialog').addEventListener('close',()=>{if($('selectionDialog').returnValue==='confirm')addEntity(selectionValue,$('selectionType').value);window.getSelection()?.removeAllRanges();});
$('addManual').onclick=()=>{if(addEntity($('manualValue').value,$('manualType').value))$('manualValue').value='';};
$('manualValue').onkeydown=event=>{if(event.key==='Enter')$('addManual').click();};
$('reviewCheck').onchange=()=>{$('previewBtn').disabled=!$('reviewCheck').checked;};
$('previewBtn').onclick=pseudonymize;$('backBtn').onclick=()=>setView('work');$('restoreBack').onclick=()=>setView('work');
$('workspaceNav').onclick=()=>{setView('work');render();};$('restoreNav').onclick=openRestore;$('goRestore').onclick=openRestore;
$('step1').onclick=()=>setView('work');$('step2').onclick=pseudonymize;$('step3').onclick=openRestore;
$('emptyImportBtn').onclick=()=>$('fileInput').click();
$('reanalyzeBtn').onclick=reanalyze;
$('newDocumentBtn').onclick=()=>{
  if(busy)return;
  if(text&&!confirm('Commencer un nouveau document ? Le document actuel et sa table de correspondance seront effacés.'))return;
  resetDocument();
  $('fileInput').value='';
  $('fileInput').click();
};
$('fileInput').onchange=async()=>{await importFile($('fileInput').files[0]);$('fileInput').value='';};
for(const id of ['restoreImportBtn','restoreReplaceBtn']) $(id).onclick=()=>$('restoreFileInput').click();
$('restoreFileInput').onchange=async()=>{await importRestoreFile($('restoreFileInput').files[0]);$('restoreFileInput').value='';};
const drop=$('dropzone');for(const type of ['dragenter','dragover'])drop.addEventListener(type,event=>{event.preventDefault();drop.classList.add('dragging');});
drop.addEventListener('dragleave',()=>drop.classList.remove('dragging'));drop.addEventListener('drop',event=>{event.preventDefault();drop.classList.remove('dragging');importFile(event.dataTransfer.files[0]);});
const restoreDrop=$('restoreDropzone');
for(const type of ['dragenter','dragover']) restoreDrop.addEventListener(type,event=>{event.preventDefault();restoreDrop.classList.add('dragging');});
restoreDrop.addEventListener('dragleave',()=>restoreDrop.classList.remove('dragging'));
restoreDrop.addEventListener('drop',event=>{event.preventDefault();restoreDrop.classList.remove('dragging');importRestoreFile(event.dataTransfer.files[0]);});
window.addEventListener('dragover',event=>event.preventDefault());window.addEventListener('drop',event=>event.preventDefault());
$('copyBtn').onclick=()=>copy($('previewText').textContent);
$('exportTxt').onclick=()=>download(new Blob([$('previewText').textContent],{type:'text/plain;charset=utf-8'}),'document-pseudonymise.txt');
$('exportDocx').onclick=async()=>{try{download(await api('/api/docx',{text:$('previewText').textContent}),'document-pseudonymise.docx');}catch(error){toast(error.message,true);}};
$('copyRestored').onclick=()=>copy(restoredOutput);
$('downloadRestored').onclick=async()=>{if(!restoredOutput)return;try{download(await api('/api/docx',{text:restoredOutput}),'document-restaure.docx');}catch(error){toast(error.message,true);}};
function resetDocument() {
  text=''; filename=''; sourceExtra=false; entities=[]; counter=0; version=0; documentTag=''; mapping.clear();
  dismissedValues.clear();
  $('manualValue').value='';
  invalidate(); setView('work'); render();
}
$('clearBtn').onclick=()=>{
  if(busy)return;
  if(text&&!confirm('Effacer le document et sa table de correspondance ? Cette action est irréversible.'))return;
  resetDocument(); toast('Document effacé.');
};
window.addEventListener('beforeunload',event=>{if(text){event.preventDefault();event.returnValue='';}});
(async()=>{
  render();setView('work');
  try {
    await refreshLocalStatus();
  } catch(error) {toast(error.message,true);}
})();
