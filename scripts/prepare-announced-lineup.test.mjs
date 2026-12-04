import { describe, expect, it } from 'vitest'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { prepareAnnouncedLineup } from './prepare-announced-lineup.mjs'
import { seedFestival } from './seed-festival.mjs'

const seedPath = join(import.meta.dirname, 'festivals', 'bestkeptsecret-2027.json')
const sidecarPath = join(import.meta.dirname, 'festivals', 'bestkeptsecret-2027-announced.json')
const cliPath = join(import.meta.dirname, 'prepare-announced-lineup.mjs')
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const silent = { log: () => {}, write: () => {} }
const dates = ['2027-06-11', '2027-06-12', '2027-06-13']

function fakeDatabase() {
  const other = { festival_key: 'bestkeptsecret', artist: 'Other edition', stage: 'Main', day_index: 0, start_time: '20:00', end_time: '21:00' }
  const slots = [other]
  const metadata = new Map()
  const operations = []
  return {
    other, slots, metadata, operations,
    from(table) {
      operations.push(table)
      if (table === 'festival_meta') return {
        async upsert(row, opts) {
          expect(opts.onConflict).toBe('festival_key')
          metadata.set(row.festival_key, row)
          return { error: null }
        },
      }
      if (table === 'timetable_slots') return {
        delete: () => ({
          async eq(column, key) {
            expect(column).toBe('festival_key')
            expect(key).toBe('bestkeptsecret-2027')
            slots.splice(0, slots.length, ...slots.filter(row => row[column] !== key))
            return { error: null }
          },
        }),
        async insert(batch) {
          slots.push(...batch)
          return { error: null }
        },
      }
      throw new Error('Unexpected table: ' + table)
    },
  }
}

describe('prepare announced lineup', () => {
  it('converts the official 64-artist snapshot and imports it twice without touching the previous edition', async () => {
    const seed = read(seedPath)
    const sidecar = read(sidecarPath)
    const before = structuredClone({ seed, sidecar })
    const prepared = prepareAnnouncedLineup(seed, sidecar)
    expect(sidecar.artists).toHaveLength(64)
    const expected = sidecar.artists.map(({ name, day }) => ({ artist: name, day: dates.indexOf(day) }))
    expect(prepared).toMatchObject({
      id: seed.id, name: seed.name, location: seed.location, days: seed.days,
      startDate: seed.startDate, endDate: seed.endDate, stages: [],
      source: seed.source, announcedSource: sidecar.source,
    })
    expect(prepared.lineup).toEqual(expected)
    const rows = expected.map(({ artist, day }) => ({
      festival_key: seed.id, artist, day_index: day, stage: null, start_time: null, end_time: null,
    }))
    const db = fakeDatabase()
    expect(await seedFestival(seed, db, silent)).toEqual({ mode: 'metadata-only', inserted: 0 })
    expect(db.operations).toEqual(['festival_meta'])
    expect(db.slots).toEqual([db.other])
    for (let i = 0; i < 2; i++) {
      expect(await seedFestival(prepared, db, silent)).toEqual({ mode: 'untimed-lineup', inserted: 64 })
      expect(db.slots).toEqual([db.other, ...rows])
      expect(db.metadata.get(seed.id)).toMatchObject({ stages: [], days: seed.days, start_date: seed.startDate, end_date: seed.endDate })
      expect(db.metadata.size).toBe(1)
    }
    expect({ seed, sidecar }).toEqual(before)
  })

  it('maps dates across month/leap-day boundaries and permits an artist on different days', () => {
    const seed = { ...read(seedPath), startDate: '2028-02-28', endDate: '2028-03-01', days: ['Mon Feb 28', 'Tue Feb 29', 'Wed Mar 1'] }
    const sidecar = { ...read(sidecarPath), artists: [{ name: 'A', day: '2028-03-01' }, { name: 'A', day: '2028-02-28' }, { name: 'B', day: '2028-02-29' }] }
    expect(prepareAnnouncedLineup(seed, sidecar).lineup).toEqual([{ artist: 'A', day: 2 }, { artist: 'A', day: 0 }, { artist: 'B', day: 1 }])
  })

  it.each([
    ['identity mismatch', {}, { festivalId: 'other' }],
    ['nonexistent date', { startDate: '2027-06-31' }, {}],
    ['missing date', { startDate: null }, {}],
    ['reversed dates', { endDate: '2027-06-10' }, {}],
    ['wrong day count', { days: ['Fri Jun 11'] }, {}],
    ['empty artists', {}, { artists: [] }],
    ['wrong artist type', {}, { artists: [{ name: 7, day: dates[0] }] }],
    ['blank name', {}, { artists: [{ name: '  ', day: dates[0] }] }],
    ['outside edition', {}, { artists: [{ name: 'A', day: '2027-06-14' }] }],
    ['invalid date format', {}, { artists: [{ name: 'A', day: '2027-6-11' }] }],
    ['duplicate pair', {}, { artists: [{ name: 'A', day: dates[0] }, { name: ' A ', day: dates[0] }] }],
    ['invented stage', {}, { artists: [{ name: 'A', day: dates[0], stage: 'Main' }] }],
    ['invented time', {}, { artists: [{ name: 'A', day: dates[0], start: '20:00' }] }],
    ['top-level stages', {}, { stages: ['Main'] }],
    ['already timed seed', { stages: ['Main'], lineup: [{ artist: 'A', day: 0, stage: 'Main', start: '20:00', end: '21:00' }] }, {}],
    ['already untimed seed', { lineup: [{ artist: 'A', day: 0 }] }, {}],
  ])('rejects %s before the importer can access the DB', async (_label, seedOverrides, sidecarOverrides) => {
    const db = fakeDatabase()
    const before = structuredClone(db.slots)
    await expect(async () => seedFestival(prepareAnnouncedLineup(
      { ...read(seedPath), ...seedOverrides }, { ...read(sidecarPath), ...sidecarOverrides },
    ), db, silent)).rejects.toThrow()
    expect(db.operations).toEqual([])
    expect(db.slots).toEqual(before)
  })

  it('CLI emits only validated JSON, leaves inputs unchanged, and is timezone independent', () => {
    const before = [readFileSync(seedPath, 'utf8'), readFileSync(sidecarPath, 'utf8')]
    const expected = prepareAnnouncedLineup(read(seedPath), read(sidecarPath))
    for (const TZ of ['America/Los_Angeles', 'Pacific/Auckland']) {
      const result = spawnSync(process.execPath, [cliPath, seedPath, sidecarPath], { encoding: 'utf8', env: { TZ } })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stderr).toBe('')
      expect(JSON.parse(result.stdout)).toEqual(expected)
    }
    expect([readFileSync(seedPath, 'utf8'), readFileSync(sidecarPath, 'utf8')]).toEqual(before)
  })

  it('CLI fails with no stdout for invalid JSON, invalid data or wrong argument count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'festplan-announced-'))
    try {
      const bad = join(dir, 'bad.json')
      for (const data of ['{', JSON.stringify({ ...read(sidecarPath), festivalId: 'other' })]) {
        writeFileSync(bad, data)
        const result = spawnSync(process.execPath, [cliPath, seedPath, bad], { encoding: 'utf8', env: {} })
        expect(result.status).not.toBe(0)
        expect(result.stdout).toBe('')
        expect(result.stderr).not.toBe('')
      }
      const result = spawnSync(process.execPath, [cliPath, seedPath], { encoding: 'utf8', env: {} })
      expect(result.status).not.toBe(0)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('Usage:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
