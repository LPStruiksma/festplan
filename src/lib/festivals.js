// Festival utility functions and accent color palette.
// Festival data now lives exclusively in Supabase (festival_meta + timetable_slots).
// Seed each festival with:
//   node --env-file=.env scripts/seed-festival.mjs scripts/festivals/<id>-2026.json

// ── UTILITIES ─────────────────────────────────────────────────────────────────

// Normalize artist names for case-insensitive comparison
export const norm = s => s.toLowerCase().trim()

// Convert "HH:MM" to total minutes, treating post-midnight hours correctly.
// Returns 0 for null/undefined (lineup-only slots have no time data).
export const toMins = t => {
  if (!t) return 0
  const [h, m] = t.split(':').map(Number)
  return (h < 6 ? h + 24 : h) * 60 + m
}

// Check if two lineup slots overlap in time (on the same day).
// Slots with null start/end (lineup-only) never overlap.
export const overlaps = (a, b) =>
  a.day === b.day && a.start != null && b.start != null &&
  toMins(a.start) < toMins(b.end) &&
  toMins(b.start) < toMins(a.end)

// ── PERFORMANCES ──────────────────────────────────────────────────────────────
// A clash and the answer to it belong to one performance on one day, not to an
// artist: someone who plays Saturday and Sunday can lose a clash on Saturday and
// still be seen on Sunday.
//
// A performance id is "v2:" + JSON of [day label, artist]. Times and stage are
// left out, so a set that moves by a quarter of an hour keeps its answer. They
// come in only when one artist plays twice on one day, and the day's position
// only when its label does not name one day. Everything outside plain ASCII and
// the pipe is escaped: "|||" can then join two ids, and the database orders
// them the way JS does under any collation rule of migration 0010.

const ID_PREFIX = 'v2:'

const performanceIdOf = parts => ID_PREFIX + JSON.stringify(parts)
  .replace(/[|\u007f-\uffff]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))

/** True for a clash key or performance id in the current format. */
export const isPerformanceKey = key => typeof key === 'string' && key.startsWith(ID_PREFIX)

const dayExists = (days, day) => Number.isInteger(day) && day >= 0 && day < days.length

/** The festival's lineup with a performanceId on every slot. */
export function withPerformanceIds(fest) {
  const days = fest?.days || []
  const lineup = fest?.lineup || []
  const base = slot => {
    const label = dayExists(days, slot.day) ? days[slot.day] : null
    const named = label && days.filter(d => d === label).length === 1
    return named ? [label, slot.artist] : [label, slot.artist, slot.day ?? null]
  }
  const seen = new Map()
  for (const slot of lineup) {
    const id = performanceIdOf(base(slot))
    seen.set(id, (seen.get(id) || 0) + 1)
  }
  return lineup.map(slot => {
    const id = performanceIdOf(base(slot))
    return {
      ...slot,
      performanceId: seen.get(id) === 1
        ? id
        : performanceIdOf([...base(slot), { stage: slot.stage ?? null, start: slot.start ?? null, end: slot.end ?? null }]),
    }
  })
}

/** Every pair of performances that overlap: [{ key, a, b }]. */
export function findConflicts(slots) {
  const res = []
  for (let i = 0; i < slots.length; i++)
    for (let j = i + 1; j < slots.length; j++) {
      const [a, b] = [slots[i], slots[j]]
      if (a.performanceId !== b.performanceId && overlaps(a, b))
        res.push({ key: [a.performanceId, b.performanceId].sort().join('|||'), a, b })
    }
  return res
}

/** The performance chosen in this clash, or null while it has no valid answer. */
export const chosenIn = ({ key, a, b }, resolved) =>
  [a.performanceId, b.performanceId].includes(resolved[key]) ? resolved[key] : null

// Build the final schedule from the matched slots and the user's clash picks.
// A slot stays unless some resolved conflict it is part of chose the other
// performance, so one that wins one clash but loses another is dropped.
export const buildFinalSchedule = (matchedSlots, conflicts, resolved) => {
  const lost = new Set(conflicts.flatMap(c => {
    const chosen = chosenIn(c, resolved)
    if (!chosen) return []
    return [chosen === c.a.performanceId ? c.b.performanceId : c.a.performanceId]
  }))
  return matchedSlots.filter(slot => !lost.has(slot.performanceId))
}

// Resolved clash picks whose chosen performance was dropped by another clash,
// which leaves that time slot empty. Returns [{ conflict, picked, other }] so
// the UI can offer to see the other one instead.
export const findDroppedPicks = (finalSchedule, conflicts, resolved) =>
  conflicts.flatMap(c => {
    const chosen = chosenIn(c, resolved)
    if (!chosen || finalSchedule.some(s => s.performanceId === chosen)) return []
    const [picked, other] = c.a.performanceId === chosen ? [c.a, c.b] : [c.b, c.a]
    return [{ conflict: c, picked, other }]
  })

// ── ANSWERS FROM BEFORE v2 ────────────────────────────────────────────────────
// Until v2 an answer was stored as "Artist A|||Artist B" → artist name, without
// a day. `legacy` maps that key to { chosen, at }: the name, and when the server
// last saved it (null for a copy that only this device has).

const legacyKeyOf = ({ a, b }) => [a.artist, b.artist].sort().join('|||')

/** The artist an old answer named for this clash, or null. */
export function earlierPick(conflict, legacy) {
  const key = legacyKeyOf(conflict)
  const chosen = Object.hasOwn(legacy, key) ? legacy[key]?.chosen : null
  return chosen === conflict.a.artist || chosen === conflict.b.artist ? chosen : null
}

const sameSet = (x, y) => ['artist', 'day', 'stage', 'start', 'end']
  .every(field => (x[field] ?? null) === (y[field] ?? null))

/**
 * Old answers that can mean only one performance: { [clash key]: performanceId }.
 *
 * All of this must hold, else the clash is simply asked again:
 *   • the two artists clash exactly once in the timetable;
 *   • the server saved the answer after its last known timetable change;
 *   • this device's previous copy of the timetable (`previous`) already had both
 *     sets on the same day, stage and time. An edit in the admin screens or a new
 *     ingest does not move the server's timestamp, so that alone is not enough.
 */
export function migrateLegacyPicks(conflicts, resolved, legacy, { fest, previous }) {
  const changedAt = Date.parse(fest?.updatedAt ?? '')
  if (Number.isNaN(changedAt) || !previous) return {}
  const sameDays = JSON.stringify(previous.days) === JSON.stringify(fest.days)
  const known = slot => (previous.lineup || []).some(s => sameSet(s, slot))
  const found = {}
  for (const c of conflicts) {
    const chosen = earlierPick(c, legacy)
    const key = legacyKeyOf(c)
    if (!chosen || chosenIn(c, resolved) || c.a.artist === c.b.artist) continue
    if (key.indexOf('|||') !== key.lastIndexOf('|||')) continue
    if (conflicts.filter(other => legacyKeyOf(other) === key).length !== 1) continue
    if (!(Date.parse(legacy[key].at ?? '') >= changedAt)) continue
    if (!sameDays || !known(c.a) || !known(c.b)) continue
    found[c.key] = (chosen === c.a.artist ? c.a : c.b).performanceId
  }
  return found
}

// ── ACCENT COLORS ─────────────────────────────────────────────────────────────

export const FEST_COLORS = {
  coachella:      '#e8c547',
  glastonbury:    '#82d96e',
  primavera:      '#ff5577',
  lowlands:       '#ff8c42',
  bestkeptsecret: '#4ade80',
}

export const FRIEND_COLORS = ['#22d3ee', '#f472b6', '#a3e635', '#fb923c']
