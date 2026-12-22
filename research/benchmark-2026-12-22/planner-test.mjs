import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {isDeepStrictEqual as eq} from 'node:util';
const {plan,replace}=await import(pathToFileURL(resolve(process.argv[2])));
const groups=[],errors=[];
async function check(fn){
 try{groups.push((await fn())===true)}
 catch(e){groups.push(false);errors.push({group:groups.length,error:e.message})}
}
const row=(artist,day=0,start='20:00',end='21:00',stage=null)=>({artist,day,start,end,stage});
const ed=(...lineup)=>({id:'2026',days:['Sat','Sun','Mon'],lineup});
const same=(a,b)=>Array.isArray(a)&&eq([...a].sort(),[...b].sort());
const A=row('A'), B=row('B'), next=row('A',1);
const base=ed(A,B,next),twice=ed(A,B,next,row('B',1));
const pick=(p,n)=>({[p.conflicts[0].key]:p.ids[n]});
await check(()=>{
 const p=plan(ed(row("N",1,null,null),row('X',0,'01:00','02:00'),A,row("U",0,null,null),{artist:'S',day:1}));
 return eq(p.days,[[2,1,3],[0,4],[]])&&same(p.kept,[0,1,2,3,4])&&p.conflicts.length===0
});
await check(()=>{
 const p=plan(base), q=plan(base,pick(p,1)), legacy=plan(base,{"A|||B":"B"});
 return p.conflicts.length===1&&same([p.conflicts[0].a,p.conflicts[0].b],[0,1])&&
   same(q.kept,[1,2])&&same(legacy.kept,[1,2])&&q.unresolved.length===0
});
await check(()=>{
 const p=plan(twice), first=p.conflicts.find(c=>Math.min(c.a,c.b)===0);
 const q=plan(twice,{[first.key]:p.ids[1]});
 const repeat=plan(ed(A,row('A',0,'22:00','23:00'),B,row('B',0,'22:00','23:00')));
 const self=plan(ed(A,row('A',0,'20:30','21:30','other')));
 return p.conflicts.length===2&&new Set(p.conflicts.map(c=>c.key)).size===2&&same(q.kept,[1,2,3])&&
   q.unresolved.length===1&&repeat.conflicts.length===2&&new Set(repeat.conflicts.map(c=>c.key)).size===2&&self.conflicts.length===1
});
await check(()=>{
 const p=plan(ed(row('A',0,'23:00','00:30'),row('B',0,'00:00','01:00'),row('C',0,'00:30','00:45'),row('Z',1,'00:00','00:30')));
 return eq(p.days,[[0,1,2],[3],[]])&&same(p.conflicts.map(c=>[c.a,c.b].sort().join(',')),['0,1','1,2'])
});
await check(()=>{
 const e=ed(row("A|||B"),row("C"),row("A"),row("B|||C"),row("A",0,'20:00','21:00','East'));
 const f={...e,lineup:e.lineup.toReversed()},before=structuredClone(e);
 const p=plan(e),q=plan(f),r=plan({...e,id:'different'});
 return eq(before,e)&&eq(p.ids,q.ids.toReversed())&&new Set(p.ids).size===5&&
   p.ids.every(x=>typeof x==='string'&&x)&&new Set(p.conflicts.map(c=>c.key)).size===10&&
   same(p.conflicts.map(c=>c.key),q.conflicts.map(c=>c.key))&&
   !r.conflicts.some(c=>p.conflicts.some(d=>d.key===c.key))
});
await check(()=>{
 const p=plan(twice,{'A|||B':'A'}),q=plan(base),r=plan(base,{'A|||B':'A',[q.conflicts[0].key]:'bad'});
 const s=plan(ed(row('A|||B'),row('C')),{'A|||B|||C':'C'});
 return same(p.kept,[0,1,2,3])&&p.unresolved.length===2&&same(r.kept,[0,1,2])&&r.unresolved.length===1&&same(s.kept,[0,1])
});
await check(()=>{
 const e=ed(row('A',0,'20:00','22:00'),B,row('C',0,'21:00','22:00'),next);
 const p=plan(e),ab=p.conflicts.find(c=>[c.a,c.b].includes(1)),ac=p.conflicts.find(c=>[c.a,c.b].includes(2));
 const q=plan(e,{[ab.key]:p.ids[0],[ac.key]:p.ids[2]});
 return same(q.kept,[2,3])&&same(q.dropped,[ab.key])
});
await check(async()=>{
 let called=false;
 for(const e of [ed(A,A),ed(row('A',3)),ed(row(' ')),ed(row('x',0,'6:45','09:00')),ed(row('x',0,'24:10','02:00')),
   ed(row('x',0,'23:00',null)),ed(row('x',0,'21:00','20:00')),{...base,id:''},ed(row('X',0.5))]){
   try{plan(e);return false}catch{}
   const r=await replace(base,e,async()=>{called=true;return true});
   if(!eq(r,{ok:false,edition:base}))return false
 }
 return !called
});
await check(async()=>{
 const old=structuredClone(base),stage=structuredClone(twice);
 for(const verifier of [()=>{throw Error('interrupted')},async()=>{throw Error('offline')},async()=>1,async()=>false]){
  const r=await replace(old,stage,verifier);
  if(!eq(r,{ok:false,edition:base})||!eq(old,base)||!eq(stage,twice))return false
 }
 return true
});
await check(async()=>{
 const original=structuredClone(twice),candidate=structuredClone(twice);
 let seen;
 const r=await replace(base,candidate,async d=>{seen=d;return true});
 if(!r.ok||!seen||!eq(seen,original))return false;
 seen.lineup[0].artist='changed';candidate.days[0]='amended';
 if(!eq(r.edition,original))return false;
 const s=await replace(r.edition,original,async()=>true);
 return s.ok===true&&eq(s.edition,original)&&eq(plan(r.edition),plan(s.edition))
});
console.log(JSON.stringify({groups,errors}));

if (!groups.every(Boolean)) process.exitCode = 1;
