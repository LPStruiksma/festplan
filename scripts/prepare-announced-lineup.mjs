#!/usr/bin/env node
// Offline conversion of an announced artist/day snapshot into standard seed JSON.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateFestival } from './seed-festival.mjs'

const DAY_MS = 86_400_000

function dateMillis(value, field) {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value + 'T00:00:00.000Z')
    : NaN
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new Error(field + ' must be a real YYYY-MM-DD date: ' + JSON.stringify(value))
  }
  return ms
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function rejectExtraFields(value, allowed, field) {
  const extra = Object.keys(value).filter(key => !allowed.includes(key))
  if (extra.length) throw new Error(field + ' contains unsupported fields: ' + extra.join(', '))
}

/**
 * Convert only a date-only seed and its matching untimed announcement.
 * Does not read the environment, perform I/O, or mutate either argument.
 * Dates are UTC midnight arithmetic, not local-time offsets or label parsing.
 */
export function prepareAnnouncedLineup(seed, sidecar) {
  validateFestival(seed)
  if (seed.stages.length || seed.lineup.length) {
    throw new Error('Expected a date-only seed (empty stages and lineup); refusing to replace an existing lineup')
  }
  const start = dateMillis(seed.startDate, 'startDate')
  const end = dateMillis(seed.endDate, 'endDate')
  if (start > end || seed.days.length !== (end - start) / DAY_MS + 1) {
    throw new Error('Edition dates and calendar-day count disagree')
  }

  if (!object(sidecar) || sidecar.festivalId !== seed.id) {
    throw new Error('Announcement festivalId must match seed id ' + seed.id)
  }
  rejectExtraFields(sidecar, ['festivalId', 'source', 'artists', '_note'], 'Announcement')
  if (!Array.isArray(sidecar.artists) || !sidecar.artists.length) {
    throw new Error('Announcement artists must be a non-empty array')
  }

  const seen = new Set()
  const lineup = sidecar.artists.map((entry, i) => {
    const field = 'artists[' + i + ']'
    if (!object(entry)) throw new Error(field + ' must be an object')
    // A row with any extra fields is not the artist/day-only contract.
    // In particular, never silently discard supplied stage or time facts.
    rejectExtraFields(entry, ['name', 'day'], field)
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error(field + '.name must be a non-empty string')
    }
    const ms = dateMillis(entry.day, field + '.day')
    if (ms < start || ms > end) {
      throw new Error(field + '.day falls outside the edition: ' + entry.day)
    }
    const day = (ms - start) / DAY_MS
    const key = JSON.stringify([entry.name.trim(), day])
    if (seen.has(key)) {
      throw new Error('Duplicate artist/day pair: ' + JSON.stringify([entry.name, entry.day]))
    }
    seen.add(key)
    return { artist: entry.name, day }
  })

  // Keep the date announcement provenance in source and the programme
  // provenance separately, including any extra source metadata.
  const prepared = {
    ...structuredClone(seed),
    lineup,
    announcedSource: structuredClone(sidecar.source),
    _note: 'Prepared from the announced artist/day snapshot; no stage or set times are inferred.',
  }
  return validateFestival(prepared)
}

function runCli() {
  const args = process.argv.slice(2)
  if (args.length !== 2) {
    throw new Error('Usage: node scripts/prepare-announced-lineup.mjs <date-only-seed.json> <announced-sidecar.json>')
  }
  const [seed, sidecar] = args.map(path => JSON.parse(readFileSync(resolve(path), 'utf8')))
  const prepared = prepareAnnouncedLineup(seed, sidecar)
  // Nothing is written to stdout until the entire result validates.
  process.stdout.write(JSON.stringify(prepared, null, 2) + '\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
