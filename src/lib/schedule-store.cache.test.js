// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('./supabase', () => ({ supabase: { from: vi.fn() } }))
vi.mock('./sync-state', () => ({ withSync: vi.fn(fn => fn()), registerWriteHandler: vi.fn() }))
const cached = vi.hoisted(() => ({ tables: [] }))
// trackRead is called once per query, in order: resolutions, then ratings.
vi.mock('./cache-source', () => {
  const order = ['schedule_resolutions', 'artist_ratings']
  let n = 0
  return {
    trackRead: () => {
      const table = order[n++ % 2]
      return { signal: {}, fromCache: () => cached.tables.includes(table) }
    },
  }
})

import { supabase } from './supabase'
import { cachePicks, loadLegacyPicksFromCache, loadPicksFromCache, loadSchedule, savePick } from './schedule-store'

const ROWS = {
  schedule_resolutions: [{ artist_a: 'v2:A', artist_b: 'v2:B', chosen_artist: 'v2:B' }],
  artist_ratings: [{ artist_name: 'A', rating: 4 }],
}

function chain(table) {
  const c = {
    select: () => c,
    eq: () => c,
    abortSignal: () => c,
    then: (ok, err) => Promise.resolve({ data: ROWS[table], error: null }).then(ok, err),
  }
  return c
}

beforeEach(() => {
  localStorage.clear()
  supabase.from.mockImplementation(chain)
  cached.tables = []
})

describe('loadSchedule and the service-worker cache (festplan#82)', () => {
  it('returns and caches fresh server data', async () => {
    const r = await loadSchedule('u1', 'f')
    expect(r).toEqual({ resolved: { 'v2:A|||v2:B': 'v2:B' }, legacy: {}, ratings: { A: 4 } })
    expect(JSON.parse(localStorage.getItem('festplan_ratings_f'))).toEqual({ A: 4 })
  })

  it('treats cache-served ratings as no server data and keeps the local copy', async () => {
    localStorage.setItem('festplan_ratings_f', JSON.stringify({ A: 5 }))
    cached.tables = ['artist_ratings']
    const r = await loadSchedule('u1', 'f')
    expect(r.ratings).toBeNull()
    expect(r.resolved).toEqual({ 'v2:A|||v2:B': 'v2:B' })
    expect(JSON.parse(localStorage.getItem('festplan_ratings_f'))).toEqual({ A: 5 })
  })
})

describe('clash picks by performance (festplan#7)', () => {
  it('keeps a pick that has not reached the server yet; the server wins for the rest', async () => {
    cachePicks('f', 'u1', { 'v2:A|||v2:B': 'v2:A', 'v2:C|||v2:D': 'v2:C' })
    const { resolved } = await loadSchedule('u1', 'f')
    expect(resolved).toEqual({ 'v2:A|||v2:B': 'v2:B', 'v2:C|||v2:D': 'v2:C' })
    expect(loadPicksFromCache('f', 'u1')).toEqual(resolved)
  })

  it('does not hand one user the picks of another on the same device', () => {
    cachePicks('f', 'u1', { 'v2:A|||v2:B': 'v2:A' })
    expect(loadPicksFromCache('f', 'u2')).toEqual({})
    expect(loadPicksFromCache('g', 'u1')).toEqual({})
  })

  it('reads the older copy as answers without a time and leaves it in place', async () => {
    const old = JSON.stringify({ 'A|||B': 'B' })
    localStorage.setItem('festplan_resolved_f', old)
    expect(loadPicksFromCache('f', 'u1')).toEqual({})
    expect(loadLegacyPicksFromCache('f')).toEqual({ 'A|||B': { chosen: 'B', at: null } })
    await loadSchedule('u1', 'f')
    expect(localStorage.getItem('festplan_resolved_f')).toBe(old)
  })

  it.each(['{broken', 'null', '[]', '{"version":3,"userId":"u1","picks":{"a":"b"}}'])('treats an unreadable copy as empty: %s', raw => {
    localStorage.setItem('festplan_picks_v2_f', raw)
    localStorage.setItem('festplan_resolved_f', raw === '{broken' ? raw : 'null')
    expect(loadPicksFromCache('f', 'u1')).toEqual({})
    expect(loadLegacyPicksFromCache('f')).toEqual({})
  })

  it('writes the two ids and the chosen one, and refuses artist names', async () => {
    const upsert = vi.fn(async () => ({ error: null }))
    supabase.from.mockImplementation(() => ({ upsert }))
    await savePick('u1', 'f', 'v2:A|||v2:B', 'v2:B')
    expect(upsert).toHaveBeenCalledWith(
      { user_id: 'u1', festival_key: 'f', artist_a: 'v2:A', artist_b: 'v2:B', chosen_artist: 'v2:B' },
      { onConflict: 'user_id,festival_key,artist_a,artist_b' })
    await expect(savePick('u1', 'f', 'A|||B', 'B')).rejects.toThrow('not a performance pick')
    expect(upsert).toHaveBeenCalledTimes(1)
  })
})
