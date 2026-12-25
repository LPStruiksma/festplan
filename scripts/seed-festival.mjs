#!/usr/bin/env node
/**
 * Seed one festival edition into Supabase.
 *
 * A verified date-only edition (empty stages AND lineup) upserts festival_meta
 * only and never reads or changes slots. An untimed lineup (empty stages,
 * artist/day rows) gives this edition slots with null stage/times.
 *
 * Replacing a lineup keeps the previous one or ends in the new one:
 *   1. the whole file is validated, then the edition's present rows are read;
 *   2. the new lineup is written in ONE statement. It takes over the ids of the
 *      present rows (the same artist and day first) and adds rows beyond them,
 *      so there is no moment without a lineup and no partly written one;
 *   3. only a shorter lineup has rows left over; they go in one delete;
 *   4. the rows are read back and compared with the file.
 * If 2, 3 or 4 fails, the previous rows and festival details are put back and
 * the error says so. If the script itself dies between 2 and 3, acts that were
 * cancelled are still listed next to the complete new lineup: run it again.
 * Other editions are never touched.
 *
 * CLI (operator-controlled; do not run against production without approval):
 *   node --env-file=.env scripts/seed-festival.mjs <path-to-json>
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIRED = ['id', 'name', 'location', 'days', 'stages', 'lineup']
const SLOT_FIELDS = ['artist', 'day', 'start', 'end']
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const LOCAL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const PAGE_SIZE = 500
const SLOT_COLUMNS = ['festival_key', 'artist', 'stage', 'day_index', 'start_time', 'end_time']

function nonemptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function validIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * Validate everything before a service-role client is created or any DB write.
 * A full lineup can still omit dates for legacy seed compatibility. A date-only
 * edition must supply both real, ordered ISO calendar dates.
 */
export function validateFestival(festival) {
  if (!festival || typeof festival !== 'object' || Array.isArray(festival)) {
    throw new Error('Festival JSON must be an object')
  }

  const missing = REQUIRED.filter(field => !Object.hasOwn(festival, field))
  if (missing.length) {
    throw new Error(`JSON is missing required field(s): ${missing.join(', ')}`)
  }

  for (const field of ['id', 'name', 'location']) {
    if (!nonemptyString(festival[field])) {
      throw new Error(`"${field}" must be a non-empty string`)
    }
  }

  if (!Array.isArray(festival.days) ||
      festival.days.length === 0 ||
      !festival.days.every(nonemptyString)) {
    throw new Error('"days" must be a non-empty array of calendar-day labels')
  }

  if (!Array.isArray(festival.stages) ||
      !festival.stages.every(nonemptyString)) {
    throw new Error('"stages" must be an array of non-empty stage names')
  }

  if (!Array.isArray(festival.lineup)) {
    throw new Error('"lineup" must be an array')
  }

  const metadataOnly = festival.stages.length === 0 && festival.lineup.length === 0
  const untimedLineup = festival.stages.length === 0 && festival.lineup.length > 0
  if (!metadataOnly && !untimedLineup &&
      (festival.stages.length === 0 || festival.lineup.length === 0)) {
    throw new Error('Use empty stages with empty lineup for metadata-only, empty stages with artist/day rows for untimed lineup, or non-empty stages and timed lineup')
  }

  if (metadataOnly &&
      (festival.startDate == null || festival.endDate == null)) {
    throw new Error('Metadata-only editions require startDate and endDate')
  }

  for (const field of ['startDate', 'endDate']) {
    if (festival[field] != null && !validIsoDate(festival[field])) {
      throw new Error(`"${field}" must be a real YYYY-MM-DD date`)
    }
  }

  if (festival.startDate != null &&
      festival.endDate != null &&
      festival.startDate > festival.endDate) {
    throw new Error('startDate must not be later than endDate')
  }

  // Validate the entire lineup before the first database operation.
  festival.lineup.forEach((slot, i) => {
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
      throw new Error(`lineup[${i}] must be an object`)
    }

    if (untimedLineup) {
      const fields = Object.keys(slot)
      if (fields.length !== 2 || !fields.includes('artist') || !fields.includes('day')) {
        throw new Error(`lineup[${i}] must contain only artist and day for an untimed lineup`)
      }
      if (!nonemptyString(slot.artist) ||
          !Number.isInteger(slot.day) ||
          slot.day < 0 ||
          slot.day >= festival.days.length) {
        throw new Error(`lineup[${i}] has invalid artist or zero-based day`)
      }
      return
    }

    const missingFields = SLOT_FIELDS.filter(field => !Object.hasOwn(slot, field))
    if (missingFields.length) {
      throw new Error(`lineup[${i}] is missing: ${missingFields.join(', ')}`)
    }

    if (!nonemptyString(slot.artist) ||
        !Number.isInteger(slot.day) ||
        slot.day < 0 ||
        slot.day >= festival.days.length ||
        !LOCAL_TIME.test(slot.start) ||
        !LOCAL_TIME.test(slot.end) ||
        (slot.stage != null && !nonemptyString(slot.stage))) {
      throw new Error(`lineup[${i}] has invalid artist, day, stage or HH:mm time`)
    }
  })

  // The table holds one row per artist per day (migration 0009).
  const sets = new Set()
  festival.lineup.forEach((slot, i) => {
    const key = slotKey({ artist: slot.artist, day_index: slot.day })
    if (sets.has(key)) throw new Error(`lineup[${i}] repeats "${slot.artist}" on day ${slot.day}; an artist can have one set per day`)
    sets.add(key)
  })

  return festival
}

const slotKey = row => JSON.stringify([row.day_index, row.artist])
const slotValues = row => JSON.stringify(SLOT_COLUMNS.map(column => row[column] ?? null))

async function readSlots(supabase, festKey) {
  const rows = []
  for (;;) {
    const { data, error } = await supabase
      .from('timetable_slots')
      .select(['id', ...SLOT_COLUMNS].join(', '))
      .eq('festival_key', festKey)
      .order('id')
      .range(rows.length, rows.length + PAGE_SIZE - 1)
    if (error) throw new Error(`timetable_slots read failed: ${error.message}`)
    rows.push(...data)
    if (data.length < PAGE_SIZE) return rows
  }
}

// One request is one statement: all of it lands or none of it. Rows without an
// id get the column's default, a new one.
async function writeSlots(supabase, rows, step) {
  const { error } = await supabase
    .from('timetable_slots')
    .upsert(rows, { onConflict: 'id', defaultToNull: false })
  if (error) throw new Error(`timetable_slots ${step} failed: ${error.message}`)
}

async function deleteSlots(supabase, ids, step) {
  if (!ids.length) return
  const { error } = await supabase.from('timetable_slots').delete().in('id', ids)
  if (error) throw new Error(`timetable_slots ${step} failed: ${error.message}`)
}

async function upsertMeta(supabase, row) {
  const { error } = await supabase.from('festival_meta').upsert(row, { onConflict: 'festival_key' })
  if (error) throw new Error(`festival_meta upsert failed: ${error.message}`)
}

/**
 * Give the new rows the ids of the present ones. The same artist and day keeps
 * its id, so no step of the write meets the unique key of another row.
 */
export function planReplacement(present, wanted) {
  const free = new Map()
  const spare = []
  for (const row of present) {
    if (free.has(slotKey(row))) spare.push(row.id)
    else free.set(slotKey(row), row.id)
  }
  const kept = wanted.map(row => {
    const id = free.get(slotKey(row))
    free.delete(slotKey(row))
    return id
  })
  spare.push(...free.values())
  const rows = wanted.map((row, i) => {
    const id = kept[i] ?? spare.shift()
    return id === undefined ? row : { id, ...row }
  })
  return { rows, leftover: spare }
}

/**
 * Injected Supabase-compatible client lets tests assert the exact sequence of
 * writes with no credentials or network access.
 */
export async function seedFestival(input, supabase, {
  log = console.log,
} = {}) {
  const festival = validateFestival(input)
  const festKey = festival.id
  const metadataOnly = festival.lineup.length === 0
  const untimedLineup = festival.stages.length === 0 && festival.lineup.length > 0

  log(`\n🎪  Seeding: ${festival.name}`)
  log(`    festival_key : ${festKey}`)
  log(`    days         : ${festival.days.length} (${festival.days.join(', ')})`)
  log(`    stages       : ${festival.stages.length}`)
  log(`    lineup slots : ${festival.lineup.length}\n`)

  const metaRow = {
    festival_key: festKey,
    name: festival.name,
    location: festival.location,
    emoji: festival.emoji ?? '🎵',
    accent_color: festival.accentColor ?? null,
    days: festival.days,
    stages: festival.stages,
    start_date: festival.startDate ?? null,
    end_date: festival.endDate ?? null,
    updated_at: new Date().toISOString(),
  }

  if (metadataOnly) {
    // Never delete, insert, or even query timetable_slots in this mode.
    await upsertMeta(supabase, metaRow)
    log('✅  festival_meta  — upserted 1 row')
    log('✅  timetable_slots — untouched (metadata-only edition)')
    return { mode: 'metadata-only', inserted: 0 }
  }

  const { data: previousMeta, error: readErr } = await supabase
    .from('festival_meta').select('*').eq('festival_key', festKey).maybeSingle()
  if (readErr) throw new Error(`festival_meta read failed: ${readErr.message}`)
  const present = await readSlots(supabase, festKey)

  const wanted = festival.lineup.map(slot => ({
    festival_key: festKey,
    artist: slot.artist,
    stage: untimedLineup ? null : (slot.stage ?? null),
    day_index: slot.day,
    start_time: untimedLineup ? null : slot.start,
    end_time: untimedLineup ? null : slot.end,
  }))
  const { rows, leftover } = planReplacement(present, wanted)

  await upsertMeta(supabase, metaRow)
  log('✅  festival_meta  — upserted 1 row')

  try {
    await writeSlots(supabase, rows, 'write')
    await deleteSlots(supabase, leftover, 'delete')
    const now = await readSlots(supabase, festKey)
    if (JSON.stringify(now.map(slotValues).sort()) !== JSON.stringify(wanted.map(slotValues).sort())) {
      throw new Error(`timetable_slots check failed: ${now.length} rows in the database are not the ${wanted.length} of the file`)
    }
  } catch (err) {
    // Put the previous edition back: its rows first, then what was added.
    try {
      if (present.length) await writeSlots(supabase, present, 'restore')
      const before = new Set(present.map(row => row.id))
      const added = (await readSlots(supabase, festKey)).map(row => row.id).filter(id => !before.has(id))
      await deleteSlots(supabase, added, 'restore')
      if (previousMeta) await upsertMeta(supabase, previousMeta)
    } catch (restoreErr) {
      throw new Error(`${err.message}. Putting the previous lineup back failed too: ${restoreErr.message}. Run the same file again.`, { cause: err })
    }
    throw new Error(`${err.message}. ${previousMeta
      ? `The previous edition is back (${present.length} slots).`
      : 'This is a new edition: only its festival details are saved, without a lineup.'}`, { cause: err })
  }
  const inserted = rows.length

  const mode = untimedLineup ? 'untimed-lineup' : 'full-lineup'
  log(untimedLineup
    ? `✅  timetable_slots — replaced with ${inserted} untimed lineup rows`
    : `✅  timetable_slots — replaced with ${inserted} rows`)
  if (!untimedLineup) log(`\n🎉  Done — "${festival.name}" is live in Supabase.\n`)
  return { mode, inserted }
}

async function runCli() {
  const jsonPath = process.argv[2]
  if (!jsonPath) {
    throw new Error('No JSON file specified. Usage: node --env-file=.env scripts/seed-festival.mjs <path-to-json>')
  }

  const festival = JSON.parse(readFileSync(resolve(jsonPath), 'utf8'))
  validateFestival(festival)

  const url = process.env.SUPABASE_URL?.replace(/\/$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the operator environment')
  }

  // Dynamic import keeps pure validation and mock-client tests independent
  // from service-role credentials and any network connection.
  const { createClient } = await import('@supabase/supabase-js')
  const supabase = createClient(url, key, { auth: { persistSession: false } })
  await seedFestival(festival, supabase)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli().catch(err => {
    console.error(`\n❌  ${err.message}\n`)
    process.exitCode = 1
  })
}
