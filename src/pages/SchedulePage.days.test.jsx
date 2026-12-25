// @vitest-environment jsdom
// The schedule page with its real tabs, banner and stores; only the network is
// synthetic. An answer counts for one set on one day (festplan#7).
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter } from 'react-router-dom'

const server = vi.hoisted(() => ({ resolutions: [], meta: null, slots: [], fail: false }))

vi.mock('../lib/supabase', () => {
  const answer = table => {
    if (server.fail) return { data: null, error: { message: 'synthetic outage' } }
    if (table === 'festival_meta') return { data: server.meta, error: null }
    if (table === 'timetable_slots') return { data: server.slots, error: null }
    if (table === 'schedule_resolutions') return { data: server.resolutions, error: null }
    return { data: [], error: null }
  }
  const from = table => {
    const q = {
      select: () => q, eq: () => q, order: () => q, abortSignal: () => q, maybeSingle: () => q, delete: () => q,
      upsert: async row => {
        if (server.fail) return { error: { message: 'synthetic outage' } }
        if (table === 'schedule_resolutions') {
          server.resolutions = [
            ...server.resolutions.filter(r => r.artist_a !== row.artist_a || r.artist_b !== row.artist_b),
            { ...row, updated_at: new Date().toISOString() },
          ]
        }
        return { error: null }
      },
      then: (ok, err) => Promise.resolve(answer(table)).then(ok, err),
    }
    return q
  }
  const channel = { on: () => channel, subscribe: () => channel }
  return { supabase: { from, channel: () => channel, removeChannel: () => {}, auth: {} } }
})
vi.mock('../lib/spotify-auth', () => ({ getValidSpotifyToken: vi.fn(async () => null) }))
vi.mock('../components/schedule/HeaderBar', () => ({ default: ({ fest }) => <h1>{fest.name}</h1> }))

import SchedulePage from './SchedulePage'

const slot = (artist, day_index, start_time = '22:00', end_time = '23:00') =>
  ({ artist, stage: start_time && 'Park', day_index, start_time, end_time, created_at: '2027-05-01T00:00:00Z' })

const open = () => render(<MemoryRouter><SchedulePage session={{ user: { id: 'u1' } }} /></MemoryRouter>)
const reopen = () => { cleanup(); return open() }
const pickDay = name => fireEvent.click(within(screen.getByRole('group', { name: 'Festival days' })).getByRole('button', { name }))
const picksOnly = () => fireEvent.click(screen.getByRole('button', { name: 'My picks only' }))
const banner = () => screen.queryAllByRole('group', { name: /^Scheduling conflict/ })

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('festplan_festival', 'synth')
  localStorage.setItem('festplan_artists', JSON.stringify(['Artist A', 'Artist B']))
  Object.assign(server, {
    fail: false,
    resolutions: [],
    meta: { festival_key: 'synth', name: 'Synthfest', days: ['Sat', 'Sun', 'Mon'], stages: ['Park'], updated_at: '2027-05-01T00:00:00Z' },
    slots: [slot('Artist A', 0), slot('Artist B', 0), slot('Artist A', 1)],
  })
})

describe('one answer, one set, one day', () => {
  test('choosing B over A on Saturday keeps A on Sunday, also after reopening', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: /^Choose Artist B instead of Artist A/ }))
    expect(banner()).toHaveLength(0)
    for (const again of [false, true]) {
      if (again) {
        await waitFor(() => expect(server.resolutions).toHaveLength(1), { timeout: 2000 })
        reopen()
      }
      await screen.findByRole('group', { name: 'Festival days' })
      picksOnly()
      expect(screen.getByRole('button', { name: 'Sat, 1 pick' })).toBeInTheDocument()
      expect(screen.getByText('Artist B')).toBeInTheDocument()
      expect(screen.queryByText('Artist A')).not.toBeInTheDocument()
      pickDay('Sun, 1 pick')
      expect(screen.getByText('Artist A')).toBeInTheDocument()
      expect(banner()).toHaveLength(0)
    }
  })

  test('the banner names the day the choice counts for', async () => {
    open()
    expect(await screen.findByText(/This choice counts for Sat only/)).toBeInTheDocument()
  })

  test('a pick made without a connection is still there after reopening', async () => {
    open()
    const choose = await screen.findByRole('button', { name: /^Choose Artist B instead/ })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    server.fail = true
    fireEvent.click(choose)
    reopen()
    expect(await screen.findByRole('button', { name: 'Sat, 1 pick' })).toBeInTheDocument()
    expect(banner()).toHaveLength(0)
    pickDay('Sun, 1 pick')
    vi.restoreAllMocks()
  })
})

describe('answers from an older build', () => {
  const old = { artist_a: 'Artist A', artist_b: 'Artist B', chosen_artist: 'Artist B', updated_at: '2027-05-02T00:00:00Z' }
  // What the older build kept of the timetable on this device.
  const seenBefore = () => localStorage.setItem('festplan_timetable_synth', JSON.stringify({
    savedAt: 1,
    festival: {
      id: 'synth', days: server.meta.days,
      lineup: server.slots.map(s => ({ artist: s.artist, stage: s.stage, day: s.day_index, start: s.start_time, end: s.end_time })),
    },
  }))

  test('with one possible set and the same timetable it is carried over and saved in the new format', async () => {
    seenBefore()
    server.resolutions = [old]
    open()
    expect(await screen.findByRole('button', { name: 'Sat, 1 pick' })).toBeInTheDocument()
    await waitFor(() => expect(banner()).toHaveLength(0))
    await waitFor(() => expect(server.resolutions).toHaveLength(2))
    expect(server.resolutions[0]).toEqual(old)
    expect(server.resolutions[1].chosen_artist).toBe('v2:["Sat","Artist B"]')
  })

  test('with two possible sets each day is asked again, never applied', async () => {
    server.slots.push(slot('Artist B', 1))
    seenBefore()
    server.resolutions = [old]
    open()
    await waitFor(() => expect(banner()).toHaveLength(2))
    expect(await screen.findAllByText(/You chose/)).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Sat, 2 picks' })).toBeInTheDocument()
    expect(server.resolutions).toEqual([old])
  })

  test('without proof that the timetable is the same it is asked again', async () => {
    server.resolutions = [old]
    open()
    expect(await screen.findByText(/You chose/)).toBeInTheDocument()
    expect(server.resolutions).toEqual([old])
  })
})

describe('announced days without times', () => {
  beforeEach(() => {
    server.meta.stages = []
    server.slots = [slot('Artist A', 0, null, null), slot('Artist A', 1, null, null), slot('Artist B', 1, null, null), slot('Act C', 0, null, null)]
  })

  test('the lineup is grouped by day before any time is known', async () => {
    open()
    expect(await screen.findByText('Timetable Coming Soon')).toBeInTheDocument()
    expect(screen.getByText('Act C')).toBeInTheDocument()
    expect(screen.queryByText('Artist B')).not.toBeInTheDocument()
    pickDay('Sun, 2 picks')
    expect(screen.getByText('Artist A')).toBeInTheDocument()
    expect(screen.getByText('Artist B')).toBeInTheDocument()
    expect(screen.queryByText('Act C')).not.toBeInTheDocument()
    pickDay('Mon, 0 picks')
    expect(screen.getByText('No acts are scheduled for this day yet.')).toBeInTheDocument()
    expect(screen.queryByText('Lineup not announced yet')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /grid/i })).not.toBeInTheDocument()
  })

  test('an act whose day is not known stays in view under every day', async () => {
    server.slots.push(slot('Act D', null, null, null))
    open()
    expect(await screen.findByRole('heading', { name: 'Day not announced yet' })).toBeInTheDocument()
    pickDay('Mon, 0 picks')
    expect(screen.getByText('Act D')).toBeInTheDocument()
    picksOnly()
    expect(screen.queryByText('Act D')).not.toBeInTheDocument()
  })

  test('a lineup without any day is one list without a day selector', async () => {
    server.meta.days = []
    server.slots = [slot('Artist A', null, null, null), slot('Act C', null, null, null)]
    open()
    expect(await screen.findByText('Act C')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Festival days' })).not.toBeInTheDocument()
  })
})
