/* Offline browser adapter. No network calls, storage or external libraries. */
const LegalAnonStandalone=(()=>{
  const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
  const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const LIMIT=40*1024*1024;
  const esc=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const word='[\\p{L}\\p{N}_]';
  const boundary=`(?:(?<!${word})(?=${word})|(?<=${word})(?!${word}))`;
  const pythonRegex=pattern=>pattern.replace(/\\'/g,"'").replace(/\[\\w/g,'[\\p{L}\\p{N}_').replace(/\\w/g,word).replace(/\\b/g,boundary);
  const normalize=value=>value.normalize('NFC').toLocaleLowerCase('fr').replace(/\be[-‐‑–]mail\b/g,'email');
  const excluded=new Set(STANDALONE_RULES.excluded.map(normalize));
  const fields=new Set(STANDALONE_RULES.fields.map(normalize));
  const forms=new Set(STANDALONE_RULES.forms.map(normalize));
  const generic=value=>{
    if(excluded.has(normalize(value)))return true;
    const words=normalize(value).match(/[\p{L}\p{N}_]+/gu)||[];
    return words.length>0&&words.every(w=>excluded.has(w)||/^\p{L}$/u.test(w)||/^[a-z]\d{1,3}$/.test(w));
  };
  const formPattern=STANDALONE_RULES.forms.slice().sort((a,b)=>b.length-a.length).map(s=>[...s].join('\\.?')+'\\.?').join('|');
  const formRE=new RegExp(`(?<!${word})(?:${formPattern})(?!${word})`,'gu');
  const upper="[A-ZÀ-ÖØ-Þ0-9]+(?:['’&-][A-ZÀ-ÖØ-Þ0-9]+)*";
  const run=upper+'(?:[ \\t\\u00a0\\u202f]+(?:&[ \\t\\u00a0\\u202f]+)?'+upper+'){0,7}';
  function companyNames(text){
    const out=[];
    for(const form of text.matchAll(formRE)){
      const start=text.lastIndexOf('\n',form.index)+1;
      const next=text.indexOf('\n',form.index+form[0].length);
      const before=text.slice(start,form.index),after=text.slice(form.index+form[0].length,next<0?text.length:next);
      const left=before.match(new RegExp('('+run+')[ \\t,(«"]*$','u'));
      const right=after.match(new RegExp('^[ \\t,:"«)]*('+run+')','u'));
      const names=[];
      for(const [side,match] of [['left',left],['right',right]]){
        if(!match)continue;
        let value=match[1];
        if(side==='left')value=value.replace(/^(?:(?:LA|LE) +)?(?:SOCIÉTÉ|SOCIETE|ENTREPRISE|CLIENTE?|PRESTATAIRE) +/u,'');
        if(/^(?:AU CAPITAL|DONT LE|AYANT SON|IMMATRICUL[ÉE])\b/u.test(value))continue;
        const parts=[...value.matchAll(new RegExp(upper+'|&','gu'))];
        const stops=parts.filter(p=>forms.has(normalize(p[0]))||fields.has(normalize(p[0]))||/^\d+$/.test(p[0]));
        if(stops.length)value=side==='right'?value.slice(0,stops[0].index):value.slice(stops.at(-1).index+stops.at(-1)[0].length);
        value=value.replace(/^[ &]+|[ &]+$/g,'');
        if((value.match(/\p{L}/gu)||[]).length<2&&!(/\p{L}/u.test(value)&&/\d/.test(value)))continue;
        names.push(value);
      }
      out.push(...names.filter(value=>!generic(value)||!names.some(other=>!generic(other))));
    }
    return out;
  }
  function detect(text){
    const candidates=companyNames(text).map(value=>({value,category:'ORGANISATION'}));
    for(const [category,pattern] of STANDALONE_RULES.patterns){
      const re=new RegExp(pythonRegex(pattern),category==='PERSONNE'?'gmu':'gimu');
      for(const match of text.matchAll(re)){
        const value=(match[1]??match[0]).trim();
        if(value&&!fields.has(normalize(value)))candidates.push({value,category});
      }
    }
    const occupied=[],seen=new Set(),out=[];
    // The shared interface accepts Python-style codepoint offsets.
    const offsets=new Map();let cp=0,utf=0;
    for(const char of text){offsets.set(utf,cp++);utf+=char.length;}offsets.set(utf,cp);
    for(const item of candidates.sort((a,b)=>b.value.length-a.value.length)){
      const key=normalize(item.value);if(seen.has(key))continue;seen.add(key);
      const contextual=generic(item.value),spans=[];
      const re=new RegExp(`(?<!${word})${esc(item.value)}(?!${word})`,'giu');
      for(const match of text.matchAll(re)){
        const a=match.index,b=a+match[0].length;
        if(occupied.some(([x,y])=>a<y&&b>x))continue;
        if(contextual){
          const before=text.slice(Math.max(0,a-120),a).split('\n').at(-1);
          const after=text.slice(b,b+80).split('\n')[0];
          const cue=item.category==='ORGANISATION'&&(new RegExp(`(?:${formPattern})[ \\t,:«"(]*$`,'u').test(before)||new RegExp(`^[ \\t,"»)]*(?:${formPattern})(?!${word})`,'u').test(after));
          if(!cue)continue;
        }
        occupied.push([a,b]);spans.push([offsets.get(a),offsets.get(b)]);
      }
      if(spans.length)out.push({...item,source:'Règle locale',spans,contextual,restricted:false});
    }
    return out.sort((a,b)=>a.spans[0][0]-b.spans[0][0]);
  }
  function crc32(bytes){
    let crc=0xffffffff;
    for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    return (crc^0xffffffff)>>>0;
  }
  function zip(parts){
    const local=[],central=[];let offset=0,centralSize=0;
    for(const [name,value] of Object.entries(parts)){
      const filename=enc.encode(name),data=enc.encode(value),crc=crc32(data);
      const h=new Uint8Array(30+filename.length),v=new DataView(h.buffer);
      v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,filename.length,true);h.set(filename,30);
      const c=new Uint8Array(46+filename.length),cv=new DataView(c.buffer);
      cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,filename.length,true);cv.setUint32(42,offset,true);c.set(filename,46);
      local.push(h,data);central.push(c);offset+=h.length+data.length;centralSize+=c.length;
    }
    const end=new Uint8Array(22),ev=new DataView(end.buffer);
    ev.setUint32(0,0x06054b50,true);ev.setUint16(8,central.length,true);ev.setUint16(10,central.length,true);ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
    return new Blob([...local,...central,end],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
  }
  function docx(text){
    const xml=value=>value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const body=text.split('\n').map(line=>'<w:p><w:r><w:t xml:space="preserve">'+xml(line)+'</w:t></w:r></w:p>').join('');
    return zip({
      '[Content_Types].xml':'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels':'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml':'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="'+W+'"><w:body>'+body+'</w:body></w:document>'
    });
  }
  async function extract(buffer){
    if(buffer.byteLength>12*1024*1024)throw Error('Le document dépasse la limite de 12 Mo.');
    const bytes=new Uint8Array(buffer),v=new DataView(buffer);
    const invalid=()=>{throw Error('Ce fichier ne contient pas de document Word valide.');};
    let end=bytes.length-22;
    while(end>=Math.max(0,bytes.length-65557)&&(v.getUint32(end,true)!==0x06054b50||end+22+v.getUint16(end+20,true)!==bytes.length))end--;
    if(end<0||end<bytes.length-65557)invalid();
    if(v.getUint16(end+4,true)||v.getUint16(end+6,true))invalid();
    const count=v.getUint16(end+10,true);let pos=v.getUint32(end+16,true),total=0,main,extra=false;
    if(count>2500)throw Error('Document trop volumineux une fois décompressé (40 Mo maximum).');
    for(let i=0;i<count;i++){
      if(pos+46>end||v.getUint32(pos,true)!==0x02014b50)invalid();
      const flags=v.getUint16(pos+8,true),method=v.getUint16(pos+10,true),crc=v.getUint32(pos+16,true),packed=v.getUint32(pos+20,true),size=v.getUint32(pos+24,true);
      const n=v.getUint16(pos+28,true),x=v.getUint16(pos+30,true),c=v.getUint16(pos+32,true),at=v.getUint32(pos+42,true);
      if(pos+46+n+x+c>end)invalid();
      const name=dec.decode(bytes.slice(pos+46,pos+46+n));total+=size;
      if(total>LIMIT)throw Error('Document trop volumineux une fois décompressé (40 Mo maximum).');
      if(/^word\/(header|footer|comments|footnotes|endnotes)/.test(name))extra=true;
      if(name==='word/document.xml'){
        if(main||flags&1||![0,8].includes(method)||at+30>pos||v.getUint32(at,true)!==0x04034b50)invalid();
        const start=at+30+v.getUint16(at+26,true)+v.getUint16(at+28,true);
        if(start+packed>pos)invalid();main={method,crc,size,data:bytes.slice(start,start+packed)};
      }
      pos+=46+n+x+c;
    }
    if(!main)invalid();
    let data=main.data;
    if(main.method===8){
      let stream;
      try{stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));}
      catch{throw Error('Ce navigateur ne permet pas de lire ce Word. Ouvrez LegalAnon.html dans une version récente de Chrome, Edge ou Firefox.');}
      const reader=stream.getReader(),chunks=[];let length=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>LIMIT||length>main.size){await reader.cancel();invalid();}chunks.push(value);}}
      finally{reader.releaseLock();}
      data=new Uint8Array(length);let off=0;for(const chunk of chunks){data.set(chunk,off);off+=chunk.length;}
    }
    if(data.length!==main.size||crc32(data)!==main.crc)invalid();
    const source=dec.decode(data);
    if(/<!DOCTYPE|<!ENTITY/i.test(source))invalid();
    const doc=new DOMParser().parseFromString(source,'application/xml');
    if(doc.getElementsByTagName('parsererror').length)invalid();
    const paragraphs=[...doc.getElementsByTagNameNS(W,'p')].map(p=>{
      let line='';for(const node of p.getElementsByTagNameNS(W,'*')){
        if(node.localName==='t')line+=node.textContent;
        else if(node.localName==='tab')line+='\t';
        else if(node.localName==='br'||node.localName==='cr')line+='\n';
      }return line;
    });
    const text=paragraphs.join('\n').trim();
    if(!text)throw Error('Aucun texte exploitable. Les documents scannés nécessitent un OCR.');
    return {text,extra};
  }
  async function api(path,body){
    if(path==='/api/docx')return docx(body.text);
    if(path==='/api/detect')return {entities:detect(body.text)};
    if(path==='/api/import'||path==='/api/extract'){
      const result=await extract(body);return path==='/api/import'?{...result,entities:detect(result.text)}:result;
    }
    throw Error('Action non prise en charge.');
  }
  return {api};
})();
