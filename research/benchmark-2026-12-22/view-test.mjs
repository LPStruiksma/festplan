import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {scheduleView} from './view.mjs'
import {replace,plan} from './planner.mjs'

const artist=['A','B']
const show=(artist,day,stage='Park')=>({artist,day,stage,start:'22:00',end:'23:00'})
const [a,b,a2]=[show('A',0),show('B',0),show('A',1)]
const fest={id:'dec',days:['Sat','Sun','Mon'],lineup:[a,b,a2]}
const legacy={'A|||B':'B'}
const listed=v=>v.finalSchedule.map(s=>s.artist+s.day).sort()
if(process.argv[2]){
  const m=await import(pathToFileURL(resolve(process.argv[2])))
  const old=m.buildFinalSchedule(fest.lineup,[{key:'A|||B',a,b}],legacy)
  assert.deepEqual(old,[b])
}
const migrate={sameEditionLegacy:true}
const raw=scheduleView(fest,artist,legacy)
assert.equal(raw.unresolvedConflicts.length,1)
const fresh=scheduleView(fest,artist,legacy,migrate)
assert.deepEqual(listed(fresh),['A1','B0'])
assert.equal(fresh.days[1].dayMatched[0].artist,'A')
assert.equal(fresh.days[2].dayLineup.length,0)
const [k]=Object.keys(fresh.current)
assert.equal(fresh.current[k],raw.unresolvedConflicts[0].b.performanceId)
assert.deepEqual(listed(scheduleView({...fest,lineup:[a2,b,a]},artist,fresh.current)),['A1','B0'])
assert.equal(scheduleView({...fest,days:['Sun','Sat','Mon']},artist,fresh.current).unresolvedConflicts.length,1)
assert.equal(scheduleView({...fest,lineup:[a,b,a2,show('B',1)]},artist,legacy,migrate).unresolvedConflicts.length,2)
assert.equal(scheduleView(fest,artist,{...legacy,[k]:'obsolete'},migrate).unresolvedConflicts.length,1)
const undated=scheduleView({id:'m',days:[],lineup:[{artist:'A',day:null}]},artist)
assert.equal(undated.unassigned.length,1)
const untimed=scheduleView({...fest,lineup:[{artist:'A',day:1},{artist:'A',day:0}]},[' a '])
assert.deepEqual(untimed.days.map(d=>d.dayLineup.map(s=>s.day)),[[0],[1],[]])
const x={...fest,lineup:[a,b,show('C',0),a2]}
const conflicts=scheduleView(x,[...artist,'C']).unresolvedConflicts
const [ab,ac]=conflicts
const view=scheduleView(x,[...artist,'C'],{[ab.key]:ab.a.performanceId,[ac.key]:ac.b.performanceId})
assert.equal(view.droppedPicks[0].picked.performanceId,ab.a.performanceId)
assert.equal(view.droppedPicks[0].other.artist,'B')
const self={...fest,lineup:[a,show('A',0,'Tent'),a2]}
const [pair]=scheduleView(self,artist).unresolvedConflicts
assert.deepEqual(scheduleView(self,artist,{[pair.key]:pair.b.performanceId}).finalSchedule.map(s=>s.stage),['Tent','Park'])
assert.deepEqual(await replace(fest,x,async()=>{throw Error('interrupted')}),{ok:false,edition:fest})
const result=await replace(fest,x,async d=>{d.lineup.length=0;return true})
assert.deepEqual(result,{ok:true,edition:x})
// Independent overlap oracle and permutation check, using a fixed seed.
let seed=17
const rand=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n)
const clock=m=>String(Math.floor(m/60+6)%24).padStart(2,'0')+':'+String(m%60).padStart(2,'0')
let count=0
for(let r=0;r<250;r++){
  const slots=Array.from({length:24},(_,i)=>{
    const start=rand(1340),end=start+1+rand(99)
    return {start,end,day:rand(3),artist:['A','B','A|||B','B|','C'][rand(5)],stage:String(i)}
  })
  const lineup=slots.map(s=>({...s,start:clock(s.start),end:clock(s.end)}))
  const p=plan({...fest,lineup}),expected=[]
  for(let i=0;i<slots.length;i++)for(let j=i+1;j<slots.length;j++){
    const a=slots[i],b=slots[j]
    if(a.day===b.day && Math.max(a.start,b.start)<Math.min(a.end,b.end))expected.push([i,j])
  }
  assert.deepEqual(p.conflicts.map(c=>[c.a,c.b]).sort(),expected.sort())
  count+=expected.length
  assert.deepEqual(p.conflicts.map(c=>c.key).sort(),plan({...fest,lineup:lineup.reverse()}).conflicts.map(c=>c.key).sort())
}
console.log(JSON.stringify({baseline:!!process.argv[2],kept:listed(fresh),schedules:250,overlaps:count}))
