/**
 * In-memory stand-in for the Supabase client of the seed script: no env vars,
 * credentials or network. One request behaves as one statement (all of it or
 * nothing), and (festival_key, artist, day_index) is unique as in migration 0009.
 *
 * failOn: (operation, n) => message | undefined, n counting that operation from
 * 1. An operation is 'meta-read', 'meta-upsert', 'read', 'upsert' or 'delete'.
 */
export function fakeFestivalDb(initialSlots = [], { failOn = () => undefined } = {}) {
  let nextId = 1
  let rows = initialSlots.map(row => ({ id: nextId++, ...row }))
  const metadata = new Map()
  const operations = []
  const counts = {}

  const run = (name, detail, work) => {
    counts[name] = (counts[name] || 0) + 1
    const message = failOn(name, counts[name])
    operations.push({ name, ...detail, ...(message && { failed: true }) })
    if (message) return { data: null, error: { message } }
    try {
      return { data: work() ?? null, error: null }
    } catch (err) {
      return { data: null, error: { message: err.message } }
    }
  }
  const key = row => JSON.stringify([row.festival_key, row.artist, row.day_index])

  const slotsTable = {
    select: () => ({
      eq: (column, value) => ({
        order: by => ({
          range: async (from, to) => run('read', {}, () => rows
            .filter(row => row[column] === value)
            .sort((a, b) => a[by] - b[by])
            .slice(from, to + 1)
            .map(row => ({ ...row }))),
        }),
      }),
    }),
    upsert: async (batch, opts) => run('upsert', { batch, opts }, () => {
      const next = rows.map(row => ({ ...row }))
      for (const row of batch) {
        if (next.some(other => other.id !== row.id && key(other) === key(row))) {
          throw new Error(`duplicate key ${key(row)}`)
        }
        const at = next.findIndex(other => other.id === row.id)
        if (at >= 0) next[at] = { ...next[at], ...row }
        else next.push({ id: nextId++, ...row })
      }
      rows = next
    }),
    delete: () => ({
      in: async (column, values) => run('delete', { column, values }, () => {
        rows = rows.filter(row => !values.includes(row[column]))
      }),
    }),
  }
  const metaTable = {
    select: () => ({
      eq: (_column, value) => ({
        maybeSingle: async () => run('meta-read', {}, () => metadata.get(value)),
      }),
    }),
    upsert: async (row, opts) => run('meta-upsert', { row, opts }, () => { metadata.set(row.festival_key, { ...row }) }),
  }

  return {
    metadata,
    operations,
    names: () => operations.map(op => op.name),
    /** Stored slots by id, without the id. */
    slots: festKey => [...rows].sort((a, b) => a.id - b.id)
      .filter(row => !festKey || row.festival_key === festKey)
      .map(row => Object.fromEntries(Object.entries(row).filter(([column]) => column !== 'id'))),
    from(table) {
      if (table === 'festival_meta') return metaTable
      if (table === 'timetable_slots') return slotsTable
      throw new Error(`Unexpected table: ${table}`)
    },
  }
}
