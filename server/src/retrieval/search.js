import { terms } from './index.js';
import { sourceFor, verifySelection } from './source.js';

const skip=new Set('what is was the when who how are where for at of and or to did in using does an were a 什么 如何 多少 为什 么是 研究 本文 论文 解释 请问 作者 这个 哪些 这里'.split(' '));
const roles=[/abstract|摘要/i,/methods?|研究设计|方法/i,/results|结果/i,/discussion|讨论/i,/conclusion|结论/i,/limitations|局限/i];
const reference=/^references|^related work|^参考文献|^文献综述/i;
const distinct=a=>[...new Set(a)];
const keys=s=>distinct(terms(s)).filter(t=>!skip.has(t)).slice(0,100);

export function keyword(index,query,hint=''){
  const scores=new Map();
  const add=(s,weight)=>{
    for(const term of keys(s)){
      if(!Object.hasOwn(index.postings,term))continue;
      const hits=index.postings[term];
      const rarity=Math.log(1+(index.chunks.length-hits.length+.5)/(hits.length+.5));
      for(const [id,tf] of hits){
        const length=index.chunks[id].words;
        const score=rarity*tf*2.2/(tf+1.2*(.25+.75*length/index.avg));
        scores.set(id,(scores.get(id)||0)+weight*score);
      }
    }
  };
  add(query,1); add(hint,.28);
  return [...scores].sort((a,b)=>b[1]-a[1]).map(([id])=>id);
}

function passage(doc,c,marked) {
  const raw=doc.pages[c.page-1].text;
  let text=raw.slice(c.start,c.end);
  const mark=marked.find(r=>r.page===c.page);
  if(mark && c.start<mark.end && mark.start<c.end){
    text=raw.slice(c.start,Math.max(c.start,mark.start))+'〔原划线〕'+raw.slice(Math.min(mark.end,c.end),c.end);
  }
  return {source:sourceFor(doc,c),text};
}

export function retrieve(doc,index,body,semantic=null) {
  const q=String(body.question||'');
  const ctx=body.context||{};
  const marked=verifySelection(doc,body);
  const hint=[body.selectionText,ctx.quote,ctx.items?.find?.(i=>i.kind==='source')?.q].filter(Boolean).map(s=>String(s).slice(0,160)).join(' ');
  const pages=distinct([...q.matchAll(/第\s*(\d{1,6})\s*页|\bpage\s+(\d{1,6})\b/gi)].map(m=>Number(m[1]||m[2]))).slice(0,3);
  const overview=/全文|整篇|整体|概要|概述|概览|summari[sz]e|overview/i.test(q);
  const critique=/可信|可靠吗|局限|推广|外推|凭什么|成立吗|反证|generali[sz]|reliable/i.test(q);
  const local=marked.length && !pages.length && /^(?:请|帮我|能否)?(?:讲解|解释|翻译|说明|分析|解读)?(?:一下)?(?:这|该|上面)?(?:个|句话|段话|段|句|里|部分|原文|选段|内容|文字)*(?:是什么|什么意思|是什么意思|怎么理解)?[？?。！!\s]*$/u.test(q);
  const lookup=q.replace(/第\s*\d+\s*页|\bpage\s+\d+/gi,'');
  const lexical=keyword(index,lookup,hint);
  const scores=new Map();
  const rank=(ids,w)=>ids.slice(0,20).forEach((id,r)=>scores.set(id,(scores.get(id)||0)+w/(12+r)));
  // A bare term with no lexical support needs a stronger semantic match.
  // Otherwise even an unrelated query would always acquire a citation.
  const bare=!hint&&!lexical.length&&!overview&&!critique&&!pages.length&&keys(lookup).length<=8 &&
    !/[?？]|如何|为什么|什么|哪些|\b(why|how|who|what|when)\b/i.test(lookup);
  const supported=!bare || (semantic?.top>.055 && semantic.top-semantic.median>.05);
  if(semantic?.only)rank(supported?semantic.ids:[],1);
  else{
    rank(lexical, /[0-9κ]/.test(lookup)?2:1);
    if(semantic&&supported)rank(semantic.ids,1);
  }
  const chunks=index.chunks;
  const ranked=[...scores].map(([id,score])=>{
    const c=chunks[id];
    if(reference.test(c.section)&&! /文献|literature/i.test(q))score*=.22;
    return {id,score};
  }).sort((a,b)=>b.score-a.score).map(r=>r.id);
  const chosen=[],notices=[];
  const take=id=>{
    const c=chunks[id];
    if(!c||chosen.length>=8||chosen.includes(id))return;
    if(chosen.some(k=>chunks[k].page===c.page&&Math.abs(chunks[k].offset-c.offset)<.5*Math.min(chunks[k].length,c.length)))return;
    chosen.push(id);
  };
  if(ctx.pages?.length&&!marked.length)notices.push('原划线无法唯一定位，请重新划选。');
  for(const page of pages){
    const ids=chunks.flatMap((c,id)=>c.page===page?[id]:[]);
    if(!ids.length)notices.push('第'+page+'页'+(page<1||page>doc.pages.length?'超出文档页数。':'没有可读取的文本。'));
    else take(lexical.find(id=>ids.includes(id))??ids[0]);
  }
  for(const mark of [marked[0],marked.at(-1)].filter(Boolean)) {
    take(chunks.findIndex(c=>c.page===mark.page&&c.start<=mark.start&&c.end>mark.start));
  }
  if(!local&&(!pages.length||chosen.length)){
    if(overview){
      for(const role of roles)take(chunks.findIndex(c=>role.test(c.section)));
      notices.push('概览仅覆盖下列代表段，未逐页核验。');
    }
    if(critique)for(const id of keyword(index,'sampling recruitment 样本来源 抽样方式 外推 局限性 limitations').slice(0,4))take(id);
    const clauses=lookup.split(/以及|同时|和|与|、|，|？|\band\b/i).map(t=>t.trim()).filter(t=>t.length>=3);
    if(!semantic?.only && clauses.length>1)for(const part of clauses.slice(0,4))take(keyword(index,part)[0]);
    for(const id of ranked)take(id);
  }
  // Complete a sentence that breaks at a physical page boundary.
  for(const id of [...chosen]){
    const c=chunks[id],next=chunks[id+1];
    if(next?.page===c.page+1 && /[a-z,，、：-]$/.test(doc.pages[c.page-1].text.trim())
        && /^[a-z\p{Script=Han}]/u.test(doc.pages[next.page-1].text.trim()))take(id+1);
  }
  if(!chosen.length)notices.push('未找到能核实问题的论文证据，请说明材料不足，不要猜测。');
  const entries=chosen.map(id=>{
    const c=chunks[id],mark=marked.find(m=>m.page===c.page);
    if(!local||!mark)return passage(doc,c,marked);
    // Keep the selected passage intact; send only a short neighbourhood with it.
    const raw=doc.pages[c.page-1].text;
    const start=Math.max(0,mark.start-420),end=Math.min(raw.length,mark.end+420);
    const text=raw.slice(start,mark.start)+'〔原划线〕'+raw.slice(mark.end,end);
    return {source:sourceFor(doc,mark),text};
  });
  return {mode:semantic?(semantic.only?'semantic':'hybrid'):'keyword',entries,notice:notices.join(''),ranked};
}
