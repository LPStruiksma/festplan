// Adapter for the page's edition, matched artists, conflict banner and day tabs.
// No storage or UI writes. Explicitly acknowledge the original edition before
// allowing legacy names to resolve anything.
import {plan} from './planner.mjs'

export function scheduleView(fest, artists, picks={}, {sameEditionLegacy=false}={}) {
  const wanted=new Set(artists.map(a=>a.toLowerCase().trim()))
  const matches=s=>wanted.has(s.artist.toLowerCase().trim())
  const {id,days,lineup}=fest
  // The discovery-only path can have no day data at all. Never invent day zero.
  if (!days.length && lineup.every(s=>s.day==null && s.start==null && s.end==null)) {
    return {days:[],unassigned:lineup.slice(),finalSchedule:lineup.filter(matches),
            unresolvedConflicts:[],droppedPicks:[],current:{}}
  }
  const whole=plan({id,days,lineup})
  const slots=lineup.filter(matches)
  const edition={id,days,lineup:slots}
  // Only current-format keys can survive a refresh. Legacy names are eligible
  // solely on a known identical schedule. The planner still checks ambiguity.
  const allowed=Object.fromEntries(Object.entries(picks).filter(([k])=>
    sameEditionLegacy===true || !k.includes('|||')))
  const result=plan(edition,allowed)
  const at=i=>({...slots[i],performanceId:result.ids[i]})
  const pending=new Set(result.unresolved), dropped=new Set(result.dropped)
  const current={}, unresolvedConflicts=[], droppedPicks=[]
  for(const {key,a,b} of result.conflicts){
    const conflict={key,a:at(a),b:at(b)}
    if(pending.has(key)){unresolvedConflicts.push(conflict);continue}
    const selected=Object.hasOwn(allowed,key)?allowed[key]:null
    const old=[slots[a].artist,slots[b].artist].sort().join('|||')
    const win=selected==null ? (allowed[old]===slots[a].artist?a:b) : (selected===result.ids[a]?a:b)
    current[key]=result.ids[win]
    if(dropped.has(key))droppedPicks.push({conflict,picked:at(win),other:at(win===a?b:a)})
  }
  const kept=new Set(result.kept)
  return {
    days:whole.days.map((row,i)=>({
      label:days[i],
      dayLineup:row.map(j=>({...lineup[j],performanceId:whole.ids[j]})),
      dayMatched:result.days[i].filter(j=>kept.has(j)).map(at)
    })),
    unassigned:[],finalSchedule:result.kept.map(at),unresolvedConflicts,droppedPicks,current
  }
}
