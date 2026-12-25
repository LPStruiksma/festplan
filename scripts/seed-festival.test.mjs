import { describe, expect, it } from 'vitest'
import { planReplacement, seedFestival, validateFestival } from './seed-festival.mjs'
import { fakeFestivalDb as fakeDatabase } from '../test/fake-festival-db.mjs'

const silent = { log: () => {} }

function dateOnly(overrides = {}) {
  return {
    id: 'glastonbury-2027',
    name: 'Glastonbury 2027',
    location: 'Worthy Farm, Somerset, UK',
    emoji: '🎸',
    startDate: '2027-06-23',
    endDate: '2027-06-27',
    days: ['Wed Jun 23', 'Thu Jun 24', 'Fri Jun 25', 'Sat Jun 26', 'Sun Jun 27'],
    stages: [],
    lineup: [],
    ...overrides,
  }
}

function fullLineup(overrides = {}) {
  return {
    ...dateOnly({
      stages: ['Main Stage'],
      lineup: [{
        artist: 'Example artist',
        stage: 'Main Stage',
        day: 1,
        start: '21:30',
        end: '23:00',
      }],
    }),
    ...overrides,
  }
}

describe('seed-festival metadata-only imports', () => {
  it('upserts verified date-only editions without calling timetable_slots', async () => {
    const db = fakeDatabase()
    const result = await seedFestival(dateOnly(), db, silent)

    expect(result).toEqual({ mode: 'metadata-only', inserted: 0 })
    expect(db.names()).toEqual(['meta-upsert'])
    expect(db.metadata.get('glastonbury-2027')).toMatchObject({
      festival_key: 'glastonbury-2027',
      name: 'Glastonbury 2027',
      start_date: '2027-06-23',
      end_date: '2027-06-27',
      days: expect.any(Array),
      stages: [],
    })
  })

  it('does not delete or insert existing timetable slots on re-import', async () => {
    const existing = {
      festival_key: 'glastonbury-2027',
      artist: 'Already scheduled',
      stage: 'Main Stage',
      day_index: 0,
      start_time: '19:00',
      end_time: '20:00',
    }
    const other = { ...existing, festival_key: 'another-edition' }
    const db = fakeDatabase([existing, other])

    await seedFestival(dateOnly(), db, silent)
    await seedFestival(dateOnly(), db, silent)

    expect(db.metadata.size).toBe(1)
    expect(db.slots()).toEqual([existing, other])
    expect(db.names()).toEqual(['meta-upsert', 'meta-upsert'])
  })

  it.each([
    ['null input', null],
    ['missing identity', dateOnly({ id: '' })],
    ['missing name', dateOnly({ name: '  ' })],
    ['wrong location type', dateOnly({ location: 42 })],
    ['missing days', { ...dateOnly(), days: undefined }],
    ['empty calendar', dateOnly({ days: [] })],
    ['malformed calendar entry', dateOnly({ days: ['Wed Jun 23', ''] })],
    ['non-array calendar', dateOnly({ days: 'Wed Jun 23' })],
    ['non-array stages', dateOnly({ stages: null })],
    ['non-array lineup', dateOnly({ lineup: {} })],
    ['missing stages', (({ stages, ...item }) => item)(dateOnly())],
    ['missing lineup', (({ lineup, ...item }) => item)(dateOnly())],
    ['half-empty stages', dateOnly({ stages: ['Main Stage'] })],
    ['half-empty lineup', dateOnly({ lineup: [{ artist: 'A', day: 0, start: '12:00', end: '13:00' }] })],
    ['missing metadata-only start date', dateOnly({ startDate: undefined })],
    ['missing metadata-only end date', dateOnly({ endDate: undefined })],
    ['invalid start date', dateOnly({ startDate: '2027-02-30' })],
    ['invalid end date', dateOnly({ endDate: '2027-13-01' })],
    ['non-ISO date', dateOnly({ startDate: 'June 23, 2027' })],
    ['reversed date range', dateOnly({ startDate: '2027-06-28' })],
    ['bad full-lineup entry', fullLineup({ lineup: [{ artist: 'A', day: 0, start: '21:00' }] })],
    ['wrong full-lineup day', fullLineup({ lineup: [{ artist: 'A', day: 22, start: '21:00', end: '22:00' }] })],
    ['invalid stage list entry', fullLineup({ stages: [''] })],
    ['two sets of one artist on one day', fullLineup({ lineup: [
      { artist: 'A', day: 1, start: '20:00', end: '21:00' }, { artist: 'A', day: 1, start: '22:00', end: '23:00' },
    ] })],
    ['invalid full-lineup time', fullLineup({ lineup: [{ artist: 'A', day: 1, start: '25:00', end: '22:00' }] })],
  ])('rejects %s before writing any table', async (_name, input) => {
    const db = fakeDatabase()
    await expect(seedFestival(input, db, silent)).rejects.toThrow()
    expect(db.operations).toEqual([])
  })

  it('replaces the rows of a full lineup in one write', async () => {
    const stale = { festival_key: 'glastonbury-2027', artist: 'Stale artist', stage: null, day_index: 0, start_time: null, end_time: null }
    const db = fakeDatabase([stale])
    const result = await seedFestival(fullLineup(), db, silent)

    expect(result).toEqual({ mode: 'full-lineup', inserted: 1 })
    expect(db.names()).toEqual(['meta-read', 'read', 'meta-upsert', 'upsert', 'read'])
    expect(db.operations[3].opts).toEqual({ onConflict: 'id', defaultToNull: false })
    expect(db.slots()).toEqual([{
      festival_key: 'glastonbury-2027',
      artist: 'Example artist',
      stage: 'Main Stage',
      day_index: 1,
      start_time: '21:30',
      end_time: '23:00',
    }])
  })

  it('reads and replaces an edition larger than one page of rows', async () => {
    const lineup = n => Array.from({ length: n }, (_, i) => ({ artist: `Artist ${i}`, day: 0, start: '12:00', end: '13:00' }))
    const db = fakeDatabase()
    expect((await seedFestival(fullLineup({ lineup: lineup(1201) }), db, silent)).inserted).toBe(1201)
    expect((await seedFestival(fullLineup({ lineup: lineup(3) }), db, silent)).inserted).toBe(3)
    expect(db.slots()).toHaveLength(3)
  })

  it('can validate input without initializing a database client', () => {
    expect(validateFestival(dateOnly())).toMatchObject({ id: 'glastonbury-2027' })
    expect(() => validateFestival(dateOnly({ days: 'invalid' }))).toThrow()
  })
})

// ---------------------------------------------------------------------------
// U3 rehearsal (goal autodev#1623): fixture-only 2027 timetable lifecycle.
// Recorded synthetic fixtures in the public scripts/festivals/*.json format.
// The festival keys mirror a real edge case (the 2026 key "bestkeptsecret" is
// a prefix of "bestkeptsecret-2027") with obviously synthetic names and acts.
// ---------------------------------------------------------------------------

const REHEARSAL_METADATA = Object.freeze({
  id: 'synthfest-2027',
  name: 'Synthfest 2027',
  location: 'Testdorp, NL',
  emoji: '🌲',
  accentColor: '#4ade80',
  startDate: '2027-06-11',
  endDate: '2027-06-13',
  days: ['Fri Jun 11', 'Sat Jun 12', 'Sun Jun 13'],
  stages: [],
  lineup: [],
})

const REHEARSAL_TIMETABLE = Object.freeze({
  ...REHEARSAL_METADATA,
  stages: ['Synthetic Main', 'Synthetic Forest'],
  lineup: [
    { artist: 'Synthetic Act A', stage: 'Synthetic Main', day: 0, start: '21:30', end: '23:00' },
    { artist: 'Synthetic Act B', stage: 'Synthetic Forest', day: 0, start: '20:00', end: '21:00' },
    { artist: 'Synthetic Act C', stage: 'Synthetic Main', day: 1, start: '22:00', end: '23:30' },
    { artist: 'Synthetic Act D', day: 2, start: '18:15', end: '19:00' },
  ],
})

// Another edition whose key is a prefix of the 2027 key, plus an unrelated one.
const PREVIOUS_EDITION_SLOT = Object.freeze({
  festival_key: 'synthfest', artist: 'Synthetic 2026 Act', stage: 'Synthetic Main',
  day_index: 0, start_time: '21:30', end_time: '23:00',
})
const OTHER_FESTIVAL_SLOT = Object.freeze({
  festival_key: 'otherfest-2027', artist: 'Synthetic Other Act', stage: null,
  day_index: 1, start_time: '12:00', end_time: '13:00',
})

const EXPECTED_2027_ROWS = [
  { festival_key: 'synthfest-2027', artist: 'Synthetic Act A', stage: 'Synthetic Main', day_index: 0, start_time: '21:30', end_time: '23:00' },
  { festival_key: 'synthfest-2027', artist: 'Synthetic Act B', stage: 'Synthetic Forest', day_index: 0, start_time: '20:00', end_time: '21:00' },
  { festival_key: 'synthfest-2027', artist: 'Synthetic Act C', stage: 'Synthetic Main', day_index: 1, start_time: '22:00', end_time: '23:30' },
  { festival_key: 'synthfest-2027', artist: 'Synthetic Act D', stage: null, day_index: 2, start_time: '18:15', end_time: '19:00' },
]

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function rowsFor(db, key) {
  return db.slots(key)
}

function metaWithoutTimestamp(db, key) {
  const { updated_at, ...rest } = db.metadata.get(key)
  return rest
}

describe('seed-festival 2027 timetable rehearsal (fixture-only)', () => {
  it('moves a metadata-only edition to a published timetable without touching other editions', async () => {
    const db = fakeDatabase([PREVIOUS_EDITION_SLOT, OTHER_FESTIVAL_SLOT])

    const first = await seedFestival(clone(REHEARSAL_METADATA), db, silent)
    expect(first).toEqual({ mode: 'metadata-only', inserted: 0 })
    expect(rowsFor(db, 'synthfest-2027')).toEqual([])
    expect(db.metadata.get('synthfest-2027')).toMatchObject({ stages: [], start_date: '2027-06-11', end_date: '2027-06-13' })

    const published = await seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)
    expect(published).toEqual({ mode: 'full-lineup', inserted: 4 })
    expect(rowsFor(db, 'synthfest-2027')).toEqual(EXPECTED_2027_ROWS)
    expect(db.metadata.get('synthfest-2027')).toMatchObject({
      festival_key: 'synthfest-2027',
      stages: ['Synthetic Main', 'Synthetic Forest'],
      start_date: '2027-06-11',
      end_date: '2027-06-13',
    })

    // Rows are read by an exact festival_key match, so the prefix edition survives.
    expect(rowsFor(db, 'synthfest')).toEqual([PREVIOUS_EDITION_SLOT])
    expect(rowsFor(db, 'otherfest-2027')).toEqual([OTHER_FESTIVAL_SLOT])
    expect(db.operations.filter(op => op.name === 'meta-upsert').map(op => op.row.festival_key))
      .toEqual(['synthfest-2027', 'synthfest-2027'])
    expect(db.operations.flatMap(op => op.batch ?? []).every(row => row.festival_key === 'synthfest-2027')).toBe(true)
  })

  it('reaches the same final rows when the identical full import is repeated', async () => {
    const db = fakeDatabase([PREVIOUS_EDITION_SLOT, OTHER_FESTIVAL_SLOT])
    await seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)
    const afterFirst = { slots: db.slots(), meta: metaWithoutTimestamp(db, 'synthfest-2027') }

    for (let run = 0; run < 2; run += 1) {
      const result = await seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)
      expect(result).toEqual({ mode: 'full-lineup', inserted: 4 })
    }

    expect(db.slots()).toEqual(afterFirst.slots)
    expect(rowsFor(db, 'synthfest-2027')).toEqual(EXPECTED_2027_ROWS)
    expect(metaWithoutTimestamp(db, 'synthfest-2027')).toEqual(afterFirst.meta)
    expect(db.metadata.size).toBe(1)
    expect(db.slots()).toHaveLength(6)
  })

  it('does not mutate the fixture it imports', async () => {
    const input = clone(REHEARSAL_TIMETABLE)
    const before = clone(input)
    await seedFestival(input, fakeDatabase(), silent)
    expect(input).toEqual(before)
  })

  it('keeps a published timetable when a metadata-only file is re-imported later', async () => {
    const db = fakeDatabase([OTHER_FESTIVAL_SLOT])
    await seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)
    const count = db.operations.length

    await seedFestival(clone(REHEARSAL_METADATA), db, silent)
    expect(db.names().slice(count)).toEqual(['meta-upsert'])
    expect(rowsFor(db, 'synthfest-2027')).toEqual(EXPECTED_2027_ROWS)
    // Known behaviour: festival_meta.stages follows the latest file (now empty);
    // slots are left for the operator, never deleted by a metadata-only import.
    expect(db.metadata.get('synthfest-2027').stages).toEqual([])
  })

  it('rejects an invalid timetable before any write, keeping the published rows', async () => {
    const db = fakeDatabase([PREVIOUS_EDITION_SLOT])
    await seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)
    const snapshot = { slots: db.slots(), ops: db.operations.length }

    const broken = clone(REHEARSAL_TIMETABLE)
    broken.lineup[3] = { artist: 'Synthetic Act D', day: 3, start: '18:15', end: '19:00' }
    await expect(seedFestival(broken, db, silent)).rejects.toThrow('lineup[3] has invalid artist, day, stage or HH:mm time')
    expect(db.operations).toHaveLength(snapshot.ops)
    expect(db.slots()).toEqual(snapshot.slots)
  })

  it('stops before touching slots when the festival_meta upsert fails', async () => {
    const db = fakeDatabase([PREVIOUS_EDITION_SLOT], { failOn: name => name === 'meta-upsert' ? 'synthetic upsert outage' : undefined })
    await expect(seedFestival(clone(REHEARSAL_TIMETABLE), db, silent))
      .rejects.toThrow('festival_meta upsert failed: synthetic upsert outage')
    expect(db.names()).toEqual(['meta-read', 'read', 'meta-upsert'])
    expect(db.slots()).toEqual([PREVIOUS_EDITION_SLOT])
  })
})

describe('seed-festival interrupted replacement (festplan#7)', () => {
  const SHORTER = { ...REHEARSAL_TIMETABLE, days: ['Fri', 'Sat', 'Sun'], lineup: [
    { artist: 'Synthetic Act C', stage: 'Synthetic Main', day: 1, start: '20:00', end: '21:00' },
    { artist: 'Synthetic New Act', stage: 'Synthetic Main', day: 0, start: '20:00', end: '21:00' },
  ] }
  const LONGER = { ...SHORTER, lineup: [...SHORTER.lineup, ...['P', 'Q', 'R', 'S'].map(n => (
    { artist: `Synthetic Act ${n}`, stage: 'Synthetic Main', day: 2, start: '20:00', end: '21:00' }))] }

  // An edition that is live, and a database that then fails as `failOn` says.
  async function published(failOn) {
    let armed = false
    const seen = {}
    const db = fakeDatabase([PREVIOUS_EDITION_SLOT, OTHER_FESTIVAL_SLOT], {
      failOn: name => {
        if (!armed) return undefined
        seen[name] = (seen[name] || 0) + 1
        return failOn(name, seen[name])
      },
    })
    await seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)
    const before = { slots: db.slots(), meta: clone(db.metadata.get('synthfest-2027')) }
    armed = true
    return { db, before }
  }
  const expectUnchanged = ({ db, before }) => {
    expect(db.slots()).toEqual(before.slots)
    expect(db.metadata.get('synthfest-2027')).toEqual(before.meta)
  }

  it.each([
    ['the write', SHORTER, 'upsert', 1],
    ['the write of a longer lineup', LONGER, 'upsert', 1],
    ['the delete', SHORTER, 'delete', 1],
    ['the check', SHORTER, 'read', 2],
    ['the check of a longer lineup', LONGER, 'read', 2],
  ])('puts the previous edition back when %s fails', async (_label, file, step, nth) => {
    // Only that request fails; the ones that put the edition back get through.
    const run = await published((name, n) => name === step && n === nth ? 'synthetic outage' : undefined)
    await expect(seedFestival(clone(file), run.db, silent))
      .rejects.toThrow(/synthetic outage\. The previous edition is back \(4 slots\)/)
    expectUnchanged(run)
  })

  it('puts the previous edition back when the rows read back are not those of the file', async () => {
    const run = await published(() => undefined)
    const from = run.db.from.bind(run.db)
    let dropped = false
    run.db.from = table => {
      const api = from(table)
      if (table !== 'timetable_slots') return api
      // The first write loses a row without an error.
      return { ...api, upsert: (batch, opts) => {
        const send = dropped ? batch : batch.slice(1)
        dropped = true
        return api.upsert(send, opts)
      } }
    }
    await expect(seedFestival(clone(LONGER), run.db, silent)).rejects.toThrow('timetable_slots check failed')
    expectUnchanged(run)
  })

  it('keeps both errors when the previous edition cannot be put back', async () => {
    const run = await published(name => name === 'delete' || name === 'upsert' ? `synthetic ${name} outage` : undefined)
    await expect(seedFestival(clone(SHORTER), run.db, silent))
      .rejects.toThrow(/write failed: synthetic upsert outage\. Putting the previous lineup back failed too: .*synthetic upsert outage/)
  })

  it('at no moment holds a lineup with a performance missing', async () => {
    const run = await published(() => undefined)
    const from = run.db.from.bind(run.db)
    const moments = []
    run.db.from = table => { moments.push(run.db.slots('synthfest-2027')); return from(table) }
    await seedFestival(clone(SHORTER), run.db, silent)
    const has = (rows, lineup) => lineup.every(s => rows.some(r => r.artist === s.artist && r.day_index === s.day))
    expect(moments.length).toBeGreaterThan(4)
    expect(moments.every(rows => has(rows, REHEARSAL_TIMETABLE.lineup) || has(rows, SHORTER.lineup))).toBe(true)
  })

  it('a first lineup that fails leaves a new edition without one', async () => {
    const db = fakeDatabase([], { failOn: (name, n) => name === 'upsert' && n === 1 ? 'synthetic outage' : undefined })
    await expect(seedFestival(clone(REHEARSAL_TIMETABLE), db, silent)).rejects.toThrow(/This is a new edition/)
    expect(db.slots()).toEqual([])
  })

  it('a run that died before the delete is completed by the next one', async () => {
    const { db } = await published(() => undefined)
    const from = db.from.bind(db)
    db.from = table => table === 'timetable_slots'
      ? { ...from(table), delete: () => { throw new Error('process killed') }, upsert: (...args) => {
        const done = from(table).upsert(...args)
        db.from = () => { throw new Error('process killed') }
        return done
      } }
      : from(table)
    await expect(seedFestival(clone(SHORTER), db, silent)).rejects.toThrow('process killed')
    expect(db.slots('synthfest-2027')).toHaveLength(4)
    db.from = from
    await seedFestival(clone(SHORTER), db, silent)
    expect(db.slots('synthfest-2027')).toHaveLength(2)
  })

  it('gives the same artist and day its own row again, whatever the order', () => {
    const row = (artist, day_index) => ({ artist, day_index })
    const present = [{ id: 1, ...row('A', 0) }, { id: 2, ...row('B', 0) }, { id: 3, ...row('A', 1) }]
    expect(planReplacement(present, [row('A', 1), row('C', 0), row('A', 0)])).toEqual({
      rows: [{ id: 3, ...row('A', 1) }, { id: 2, ...row('C', 0) }, { id: 1, ...row('A', 0) }],
      leftover: [],
    })
    expect(planReplacement(present, [row('B', 0)]).leftover).toEqual([1, 3])
    expect(planReplacement([], [row('A', 0)])).toEqual({ rows: [row('A', 0)], leftover: [] })
  })
})

describe('seed-festival untimed lineup imports', () => {
  const announced = dateOnly({
    id: 'bestkeptsecret-2027',
    name: 'Best Kept Secret 2027',
    location: 'Hilvarenbeek, NL',
    startDate: '2027-06-11',
    endDate: '2027-06-13',
    days: ['Fri Jun 11', 'Sat Jun 12', 'Sun Jun 13'],
    stages: [],
    lineup: [
      { artist: 'JUNGLE', day: 0 },
      { artist: 'Fontaines D.C.', day: 1 },
      { artist: 'Phoebe Bridgers', day: 2 },
    ],
  })

  it('replaces this edition with null-stage, null-time artist/day rows', async () => {
    const db = fakeDatabase([{
      festival_key: 'bestkeptsecret-2027', artist: 'Stale act',
      stage: 'Main', day_index: 0, start_time: '18:00', end_time: '19:00',
    }])
    const result = await seedFestival(announced, db, silent)

    expect(result).toEqual({ mode: 'untimed-lineup', inserted: 3 })
    expect(db.slots()).toEqual([
      { festival_key: 'bestkeptsecret-2027', artist: 'JUNGLE', stage: null, day_index: 0, start_time: null, end_time: null },
      { festival_key: 'bestkeptsecret-2027', artist: 'Fontaines D.C.', stage: null, day_index: 1, start_time: null, end_time: null },
      { festival_key: 'bestkeptsecret-2027', artist: 'Phoebe Bridgers', stage: null, day_index: 2, start_time: null, end_time: null },
    ])
    expect(db.metadata.get('bestkeptsecret-2027')).toMatchObject({
      days: ['Fri Jun 11', 'Sat Jun 12', 'Sun Jun 13'],
      stages: [],
      start_date: '2027-06-11',
      end_date: '2027-06-13',
    })
  })

  it('converges on repeated imports without touching another edition', async () => {
    const other = {
      festival_key: 'another-edition', artist: 'Other act', stage: 'Other stage',
      day_index: 0, start_time: '20:00', end_time: '21:00',
    }
    const db = fakeDatabase([other])
    await seedFestival(announced, db, silent)
    const firstRows = db.slots('bestkeptsecret-2027')
    await seedFestival(announced, db, silent)

    expect(db.slots('bestkeptsecret-2027')).toEqual(firstRows)
    expect(db.slots('another-edition')).toEqual([other])
    expect(db.metadata.size).toBe(1)
  })

  it.each([
    ['blank artist', [{ artist: '  ', day: 0 }]],
    ['missing artist', [{ day: 0 }]],
    ['missing day', [{ artist: 'Artist', day: undefined }]],
    ['negative day', [{ artist: 'Artist', day: -1 }]],
    ['fractional day', [{ artist: 'Artist', day: 1.5 }]],
    ['day past festival', [{ artist: 'Artist', day: 3 }]],
    ['timed row mixed into untimed mode', [{ artist: 'Untimed', day: 0 }, { artist: 'Timed', day: 1, start: '20:00', end: '21:00' }]],
    ['extra stage field', [{ artist: 'Artist', day: 0, stage: 'Main' }]],
  ])('rejects %s before any database operation', async (_name, lineup) => {
    const db = fakeDatabase()
    await expect(seedFestival({ ...announced, lineup }, db, silent)).rejects.toThrow()
    expect(db.operations).toEqual([])
  })
})
