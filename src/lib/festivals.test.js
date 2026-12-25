import { describe, test, expect } from 'vitest'
import {
  norm, toMins, overlaps, buildFinalSchedule, findDroppedPicks,
  withPerformanceIds, findConflicts, chosenIn, isPerformanceKey, earlierPick, migrateLegacyPicks,
} from './festivals'

// ─────────────────────────────────────────────────────────────────────────────
// norm — case-insensitive artist name normalisation
// ─────────────────────────────────────────────────────────────────────────────
describe('norm', () => {
  test('lower-cases the input', () => {
    expect(norm('Radiohead')).toBe('radiohead')
    expect(norm('IDLES')).toBe('idles')
    expect(norm('Charli XCX')).toBe('charli xcx')
  })

  test('trims surrounding whitespace', () => {
    expect(norm('  Tame Impala  ')).toBe('tame impala')
    expect(norm('\tBillie Eilish\n')).toBe('billie eilish')
  })

  test('is idempotent — already-normalised strings pass through unchanged', () => {
    expect(norm('the prodigy')).toBe('the prodigy')
  })

  test('preserves internal spaces and punctuation', () => {
    expect(norm("Guns N' Roses")).toBe("guns n' roses")
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// toMins — "HH:MM" → total minutes, with post-midnight correction
//
// Convention (matches SchedulePage): hours 0–5 are treated as 24–29 so that
// a set ending at "01:30" sorts after a set starting at "23:00" on the same day.
// ─────────────────────────────────────────────────────────────────────────────
describe('toMins', () => {
  // ── Null / undefined guard ──────────────────────────────────────────────────
  test('returns 0 for null (lineup-only slots)', () => {
    expect(toMins(null)).toBe(0)
  })

  test('returns 0 for undefined', () => {
    expect(toMins(undefined)).toBe(0)
  })

  // ── Daytime hours ───────────────────────────────────────────────────────────
  test('converts a standard afternoon time', () => {
    expect(toMins('14:00')).toBe(14 * 60)       // 840
  })

  test('converts a late-evening time', () => {
    expect(toMins('23:30')).toBe(23 * 60 + 30)  // 1410
  })

  // ── Post-midnight boundary ──────────────────────────────────────────────────
  // Hour 5 is the last post-midnight hour (5 < 6); hour 6 is NOT post-midnight.
  test('treats 00:00 as post-midnight (hour 24)', () => {
    expect(toMins('00:00')).toBe(24 * 60)        // 1440
  })

  test('treats 01:30 as post-midnight (hour 25)', () => {
    expect(toMins('01:30')).toBe(25 * 60 + 30)  // 1530
  })

  test('treats 05:59 as post-midnight (hour 29)', () => {
    expect(toMins('05:59')).toBe(29 * 60 + 59)  // 1799
  })

  test('treats 06:00 as NOT post-midnight — exact boundary stays daytime', () => {
    expect(toMins('06:00')).toBe(6 * 60)         // 360, not 30*60
  })

  test('treats 06:01 as NOT post-midnight', () => {
    expect(toMins('06:01')).toBe(6 * 60 + 1)     // 361
  })

  // ── Ordering guarantees ─────────────────────────────────────────────────────
  test('a post-midnight slot ends after a late-night slot on the same day', () => {
    expect(toMins('01:00')).toBeGreaterThan(toMins('23:30'))
  })

  test('00:30 is later than 23:00 (cross-midnight ordering)', () => {
    expect(toMins('00:30')).toBeGreaterThan(toMins('23:00'))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// overlaps — slot conflict detection
//
// Slots: { day: number, start: "HH:MM" | null, end: "HH:MM" | null, ... }
// Two slots overlap when they share any time on the same calendar day.
// Open-ended comparison (start < end, end < start) means touching boundaries
// (e.g. 15:00–16:00 vs 16:00–17:00) do NOT overlap.
// ─────────────────────────────────────────────────────────────────────────────

// Helpers for building minimal slot objects
const slot = (day, start, end) => ({ artist: 'X', day, start, end })

describe('overlaps', () => {
  // ── Basic non-overlap cases ────────────────────────────────────────────────
  test('non-overlapping slots on the same day → false', () => {
    expect(overlaps(slot(0, '14:00', '15:00'), slot(0, '16:00', '17:00'))).toBe(false)
  })

  test('touching boundary slots (back-to-back) → false', () => {
    // 14:00–15:00 and 15:00–16:00: end of A equals start of B → no overlap
    expect(overlaps(slot(0, '14:00', '15:00'), slot(0, '15:00', '16:00'))).toBe(false)
  })

  test('slots on different days → false, even if times match', () => {
    expect(overlaps(slot(0, '14:00', '16:00'), slot(1, '14:30', '15:30'))).toBe(false)
  })

  // ── Basic overlap cases ────────────────────────────────────────────────────
  test('partially overlapping slots → true', () => {
    // 14:00–16:00 and 15:00–17:00 share 15:00–16:00
    expect(overlaps(slot(0, '14:00', '16:00'), slot(0, '15:00', '17:00'))).toBe(true)
  })

  test('one slot fully inside another → true', () => {
    expect(overlaps(slot(0, '14:00', '18:00'), slot(0, '15:00', '16:00'))).toBe(true)
  })

  test('identical time slots → true', () => {
    expect(overlaps(slot(0, '20:00', '21:00'), slot(0, '20:00', '21:00'))).toBe(true)
  })

  // ── Post-midnight overlap cases ────────────────────────────────────────────
  test('two post-midnight slots that overlap → true', () => {
    // 23:30–01:30 and 00:30–02:30 share 00:30–01:30
    // toMins: 23:30=1410, 01:30=1530, 00:30=1470, 02:30=1590
    // 1410 < 1590 && 1470 < 1530 → true
    expect(overlaps(slot(0, '23:30', '01:30'), slot(0, '00:30', '02:30'))).toBe(true)
  })

  test('late-night slot and post-midnight slot that overlap → true', () => {
    // 23:00–01:00 and 00:00–00:30
    // toMins: 23:00=1380, 01:00=1500, 00:00=1440, 00:30=1470
    // 1380 < 1470 && 1440 < 1500 → true
    expect(overlaps(slot(0, '23:00', '01:00'), slot(0, '00:00', '00:30'))).toBe(true)
  })

  test('post-midnight slots that do NOT overlap → false', () => {
    // 23:00–00:00 and 01:00–02:00 (gap between midnight and 1 am)
    // toMins: 23:00=1380, 00:00=1440, 01:00=1500, 02:00=1560
    // 1380 < 1560 (true) && 1500 < 1440 (false) → false
    expect(overlaps(slot(0, '23:00', '00:00'), slot(0, '01:00', '02:00'))).toBe(false)
  })

  // ── Lineup-only (null times) ───────────────────────────────────────────────
  test('slot with null start never overlaps → false', () => {
    expect(overlaps(slot(0, null, null), slot(0, '14:00', '15:00'))).toBe(false)
  })

  test('two null-time slots never overlap → false', () => {
    expect(overlaps(slot(0, null, null), slot(0, null, null))).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// buildFinalSchedule — resolved clash picks; seed data: Best Kept Secret 2026
// ─────────────────────────────────────────────────────────────────────────────
describe('buildFinalSchedule', () => {
  const bigThief = { performanceId: 'Big Thief', artist: 'Big Thief',         stage: 'Main Stage', day: 0, start: '21:30', end: '23:00' }
  const fjm      = { performanceId: 'Father John Misty', artist: 'Father John Misty', stage: 'Patronaat',  day: 0, start: '21:30', end: '22:30' }
  const ravyn    = { performanceId: 'Ravyn Lenae', artist: 'Ravyn Lenae',       stage: 'Greenhouse', day: 0, start: '22:30', end: '00:00' }
  const loner    = { performanceId: 'Clipse', artist: 'Clipse',            stage: 'Main Stage', day: 1, start: '20:00', end: '21:00' }
  const slots = [bigThief, fjm, ravyn, loner]
  const key = (a, b) => [a.artist, b.artist].sort().join('|||')
  const conflicts = [
    { key: key(bigThief, fjm),   a: bigThief, b: fjm },
    { key: key(bigThief, ravyn), a: bigThief, b: ravyn },
  ]
  const artists = s => s.map(x => x.artist)

  test('a pick that loses a second clash drops the slot, so no overlap remains', () => {
    const resolved = {
      [key(bigThief, fjm)]:   'Big Thief',
      [key(bigThief, ravyn)]: 'Ravyn Lenae',
    }
    expect(artists(buildFinalSchedule(slots, conflicts, resolved))).toEqual(['Ravyn Lenae', 'Clipse'])
  })

  test('the same answer whatever order the conflicts come in', () => {
    const resolved = {
      [key(bigThief, fjm)]:   'Big Thief',
      [key(bigThief, ravyn)]: 'Ravyn Lenae',
    }
    expect(artists(buildFinalSchedule(slots, [...conflicts].reverse(), resolved))).toEqual(['Ravyn Lenae', 'Clipse'])
  })

  test('picking one artist over both clashes keeps only that artist', () => {
    const resolved = {
      [key(bigThief, fjm)]:   'Big Thief',
      [key(bigThief, ravyn)]: 'Big Thief',
    }
    expect(artists(buildFinalSchedule(slots, conflicts, resolved))).toEqual(['Big Thief', 'Clipse'])
  })

  test('unresolved conflicts keep both sides', () => {
    expect(artists(buildFinalSchedule(slots, conflicts, {}))).toEqual(artists(slots))
    const oneResolved = { [key(bigThief, fjm)]: 'Father John Misty' }
    expect(artists(buildFinalSchedule(slots, conflicts, oneResolved))).toEqual(['Father John Misty', 'Ravyn Lenae', 'Clipse'])
  })

  test('an artist in no conflict always stays', () => {
    const resolved = {
      [key(bigThief, fjm)]:   'Father John Misty',
      [key(bigThief, ravyn)]: 'Ravyn Lenae',
    }
    expect(buildFinalSchedule(slots, conflicts, resolved)).toContain(loner)
    expect(buildFinalSchedule([loner], [], {})).toEqual([loner])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// findDroppedPicks — clash picks whose winner was dropped by another clash
// ─────────────────────────────────────────────────────────────────────────────
describe('findDroppedPicks', () => {
  const bigThief = { performanceId: 'Big Thief', artist: 'Big Thief',         stage: 'Main Stage', day: 0, start: '21:30', end: '23:00' }
  const fjm      = { performanceId: 'Father John Misty', artist: 'Father John Misty', stage: 'Patronaat',  day: 0, start: '21:30', end: '22:30' }
  const ravyn    = { performanceId: 'Ravyn Lenae', artist: 'Ravyn Lenae',       stage: 'Greenhouse', day: 0, start: '22:30', end: '00:00' }
  const loner    = { performanceId: 'Clipse', artist: 'Clipse',            stage: 'Main Stage', day: 1, start: '20:00', end: '21:00' }
  const slots = [bigThief, fjm, ravyn, loner]
  const key = (a, b) => [a.artist, b.artist].sort().join('|||')
  const btFjm   = { key: key(bigThief, fjm),   a: bigThief, b: fjm }
  const btRavyn = { key: key(bigThief, ravyn), a: bigThief, b: ravyn }
  const conflicts = [btFjm, btRavyn]
  const dropped = resolved => findDroppedPicks(buildFinalSchedule(slots, conflicts, resolved), conflicts, resolved)

  test('a pick that lost another clash is offered again with the other artist', () => {
    const resolved = {
      [btFjm.key]:   'Big Thief',
      [btRavyn.key]: 'Ravyn Lenae',
    }
    expect(dropped(resolved)).toEqual([{ conflict: btFjm, picked: bigThief, other: fjm }])
  })

  test('nothing to offer when every pick made it into the schedule', () => {
    expect(dropped({ [btFjm.key]: 'Big Thief', [btRavyn.key]: 'Big Thief' })).toEqual([])
    expect(dropped({ [btFjm.key]: 'Father John Misty', [btRavyn.key]: 'Ravyn Lenae' })).toEqual([])
  })

  test('unresolved conflicts are never offered', () => {
    expect(dropped({})).toEqual([])
    expect(dropped({ [btRavyn.key]: 'Ravyn Lenae' })).toEqual([])
  })

  test('picking the other artist clears the prompt and fills the slot', () => {
    const resolved = {
      [btFjm.key]:   'Father John Misty',
      [btRavyn.key]: 'Ravyn Lenae',
    }
    expect(dropped(resolved)).toEqual([])
    expect(buildFinalSchedule(slots, conflicts, resolved).map(s => s.artist))
      .toEqual(['Father John Misty', 'Ravyn Lenae', 'Clipse'])
  })

  test('works whichever side of the conflict the pick is on', () => {
    const flipped = { key: btFjm.key, a: fjm, b: bigThief }
    const cs = [flipped, btRavyn]
    const resolved = { [btFjm.key]: 'Big Thief', [btRavyn.key]: 'Ravyn Lenae' }
    expect(findDroppedPicks(buildFinalSchedule(slots, cs, resolved), cs, resolved))
      .toEqual([{ conflict: flipped, picked: bigThief, other: fjm }])
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Performances: an answer counts for one set on one day (festplan#7)
// ─────────────────────────────────────────────────────────────────────────────
describe('performances', () => {
  const set = (artist, day, start = '22:00', end = '23:00', stage = 'Park') => ({ artist, day, stage, start, end })
  const fest = (lineup, days = ['Sat', 'Sun', 'Mon']) => ({ days, lineup })
  const names = slots => slots.map(s => `${s.artist}${s.day}`)

  test('B over A on Saturday leaves A on Sunday', () => {
    const slots = withPerformanceIds(fest([set('A', 0), set('B', 0), set('A', 1)]))
    const [clash, ...more] = findConflicts(slots)
    expect(more).toEqual([])
    expect(names(buildFinalSchedule(slots, [clash], { [clash.key]: clash.b.performanceId }))).toEqual(['B0', 'A1'])
  })

  test('the same two artists on both days are two questions with two answers', () => {
    const slots = withPerformanceIds(fest([set('A', 0), set('B', 0), set('A', 1), set('B', 1)]))
    const [sat, sun] = findConflicts(slots)
    expect(sat.key).not.toBe(sun.key)
    const resolved = { [sat.key]: sat.a.performanceId, [sun.key]: sun.b.performanceId }
    expect(names(buildFinalSchedule(slots, [sat, sun], resolved))).toEqual(['A0', 'B1'])
  })

  test('an id survives a changed time, stage, order and day position, and tells the days apart', () => {
    const [a, , a2] = withPerformanceIds(fest([set('A', 0), set('B', 0), set('A', 1)]))
    expect(a.performanceId).not.toBe(a2.performanceId)
    const later = withPerformanceIds({ days: ['Fri', 'Sat', 'Sun'], lineup: [set('A', 2), set('A', 1, '22:15', '23:15', 'Tent')] })
    expect(later.map(s => s.performanceId)).toEqual([a2.performanceId, a.performanceId])
  })

  test('two sets of one artist on one day, and days with one label, stay apart', () => {
    const slots = withPerformanceIds(fest([set('A', 0), set('A', 0, '22:30', '23:30', 'Tent'), set('A', 1)], ['Day', 'Day']))
    expect(new Set(slots.map(s => s.performanceId)).size).toBe(3)
    const [clash] = findConflicts(slots)
    expect(buildFinalSchedule(slots, [clash], { [clash.key]: clash.b.performanceId }).map(s => s.stage)).toEqual(['Tent', 'Park'])
  })

  test('ids are plain ASCII without a pipe, in the order the database wants', () => {
    const slots = withPerformanceIds(fest([set('A|||B', 0), set('Sigur Rós 😀', 0), set('aphex', 0), set('\uffeeZ', 0)], ['Zaterdág']))
    for (const { performanceId } of slots) {
      expect(performanceId).toMatch(/^v2:[ -{}~]+$/)
      expect(isPerformanceKey(performanceId)).toBe(true)
    }
    for (const { key } of findConflicts(slots)) {
      const [a, b] = key.split('|||')
      expect(a < b).toBe(true)  // ASCII: the same order as COLLATE "C"
    }
    expect(isPerformanceKey('A|||B')).toBe(false)
  })

  test('acts without a time never clash; touching sets do not either', () => {
    expect(findConflicts(withPerformanceIds(fest([set('A', 0, null, null), set('B', 0, null, null), set('C', 0)])))).toEqual([])
    expect(findConflicts(withPerformanceIds(fest([set('A', 0, '21:00', '22:00'), set('B', 0)])))).toEqual([])
    expect(findConflicts(withPerformanceIds(fest([set('A', 0, '23:30', '01:00'), set('B', 0, '00:30', '02:00')])))).toHaveLength(1)
  })

  test('an answer that names neither side leaves the question open', () => {
    const slots = withPerformanceIds(fest([set('A', 0), set('B', 0)]))
    const [clash] = findConflicts(slots)
    expect(chosenIn(clash, { [clash.key]: 'B' })).toBeNull()
    expect(names(buildFinalSchedule(slots, [clash], { [clash.key]: 'B' }))).toEqual(['A0', 'B0'])
  })

  test('no festival yet gives no slots', () => {
    expect(withPerformanceIds(null)).toEqual([])
  })
})

describe('answers from before v2', () => {
  const set = (artist, day, start = '22:00', stage = 'Park') => ({ artist, day, stage, start, end: '23:00' })
  const lineup = [set('A', 0), set('B', 0), set('A', 1)]
  const fest = { days: ['Sat', 'Sun'], lineup, updatedAt: '2027-05-01T00:00:00.000Z' }
  const legacy = { 'A|||B': { chosen: 'B', at: '2027-05-02T00:00:00.000Z' } }
  const run = ({ now = fest, previous = fest, old = legacy, resolved = {} } = {}) => {
    const conflicts = findConflicts(withPerformanceIds(now))
    return { conflicts, found: migrateLegacyPicks(conflicts, resolved, old, { fest: now, previous }) }
  }

  test('one possible set and an unchanged timetable: carried over', () => {
    const { conflicts: [clash], found } = run()
    expect(found).toEqual({ [clash.key]: clash.b.performanceId })
  })

  test('two possible sets: asked again, and the old answer is only a hint', () => {
    const now = { ...fest, lineup: [...lineup, set('B', 1)] }
    const { conflicts, found } = run({ now, previous: now })
    expect(conflicts).toHaveLength(2)
    expect(found).toEqual({})
    expect(conflicts.map(c => earlierPick(c, legacy))).toEqual(['B', 'B'])
  })

  test.each([
    ['the timetable changed after the answer', { now: { ...fest, updatedAt: '2027-05-03T00:00:00.000Z' } }],
    ['the server gave no time for the timetable', { now: { ...fest, updatedAt: null } }],
    ['only this device has the answer', { old: { 'A|||B': { chosen: 'B', at: null } } }],
    ['this device never saw the timetable', { previous: null }],
    ['a set moved without a trace on the server', { previous: { ...fest, lineup: [set('A', 0), set('B', 0, '21:00'), set('A', 1)] } }],
    ['the days were renamed', { previous: { ...fest, days: ['Fri', 'Sat'] } }],
    ['the answer names neither artist', { old: { 'A|||B': { chosen: 'C', at: legacy['A|||B'].at } } }],
  ])('%s: asked again', (_name, change) => {
    expect(run(change).found).toEqual({})
  })

  test('an answer in the current format is never replaced', () => {
    const { conflicts: [clash] } = run()
    expect(run({ resolved: { [clash.key]: clash.a.performanceId } }).found).toEqual({})
  })

  test('artist names that make the old key ambiguous are asked again', () => {
    const now = { ...fest, lineup: [set('A|', 0), set('B', 0)] }
    expect(run({ now, previous: now, old: { 'A||||B': { chosen: 'B', at: legacy['A|||B'].at } } }).found).toEqual({})
  })
})
