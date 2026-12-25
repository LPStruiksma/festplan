// API client for FestPlan backend.
// All festival data is now sourced exclusively from Supabase
// (festival_meta + timetable_slots). Seed festivals with:
//   node --env-file=.env scripts/seed-festival.mjs scripts/festivals/<id>-2026.json

import { trackRead } from './cache-source'
import { supabase } from './supabase'
import { FEST_COLORS, norm } from './festivals'

const EDGE_FN_BASE = import.meta.env.VITE_SUPABASE_URL + '/functions/v1'

// ── ARTIST AUTOCOMPLETE CACHE ─────────────────────────────────────────────────
// Starts empty; populated on the first fetchAllFestivals() or fallbackDiscover()
// call so that SetupPage's manual-add input has artist name hints available.
export let artistCache = []

// A lineup row is a published timetable slot only when both wall-clock times
// exist. Untimed artist/day rows still belong to the lineup and artist cache.
function hasPublishedTimes(slot) {
  return slot.start_time != null && slot.end_time != null
}

// ── FETCH ALL FESTIVALS ───────────────────────────────────────────────────────
// Fetch all seeded festivals from Supabase for the Plan-mode picker.
// Also hydrates artistCache from timetable_slots so the autocomplete input
// works without a separate round-trip.

export async function fetchAllFestivals() {
  // A failed query must reject: Plan mode uses rejection to show Retry,
  // while a successful empty festival_meta result means no seeded festivals.
  const [metaRes, slotsRes] = await Promise.all([
    supabase
      .from('festival_meta')
      .select('festival_key, name, location, emoji, accent_color, days, stages, start_date, end_date')
      .order('start_date'),
    supabase
      .from('timetable_slots')
      .select('festival_key, artist, day_index, start_time, end_time'),
  ])

  if (metaRes.error) throw metaRes.error
  if (slotsRes.error) throw slotsRes.error

  const data = metaRes.data
  const slotData = slotsRes.data
  if (!Array.isArray(data) || !Array.isArray(slotData)) {
    throw new Error('fetchAllFestivals: invalid Supabase query response')
  }

  // Only actual slots establish that an edition has a published timetable.
  // An edition with confirmed dates but no slots remains selectable.
  artistCache = [...new Set(slotData.map(s => s.artist).filter(Boolean))].sort()
  const editionsWithSlots = new Set(slotData.filter(hasPublishedTimes).map(s => s.festival_key))

  return data.map(f => {
    const festivalSlots = slotData.filter(s => s.festival_key === f.festival_key)
    return {
      id:          f.festival_key,
      name:        f.name,
      location:    f.location || '',
      emoji:       f.emoji || '🎵',
      days:        f.days || [],
      startDate:   f.start_date,
      endDate:     f.end_date,
      accentColor: f.accent_color || FEST_COLORS[f.festival_key] || null,
      stages:      f.stages || [],
      lineup: festivalSlots.map(s => ({
        artist: s.artist,
        stage: s.stage ?? null,
        day: s.day_index,
        start: s.start_time ?? null,
        end: s.end_time ?? null,
      })),
      hasTimetable: editionsWithSlots.has(f.festival_key),
    }
  })
}

// ── FETCH TIMETABLE ───────────────────────────────────────────────────────────
// Get full stage + time data for a specific festival from Supabase.

export async function fetchTimetable(festivalId) {
  // A successful missing row is distinct from an unavailable backend.
  // maybeSingle() returns { data: null, error: null } for zero rows.
  // Tracked per request so the caller can tell a service-worker cache answer
  // (offline or slow network) from fresh server data (see cache-source.js).
  const metaRead = trackRead()
  const slotsRead = trackRead()
  const { data: meta, error: metaErr } = await supabase
    .from('festival_meta')
    .select('*')
    .eq('festival_key', festivalId)
    .abortSignal(metaRead.signal)
    .maybeSingle()

  if (metaErr) throw metaErr
  if (!meta) return null

  const { data: slots, error: slotsErr } = await supabase
    .from('timetable_slots')
    .select('artist, stage, day_index, start_time, end_time, created_at')
    .eq('festival_key', festivalId)
    .abortSignal(slotsRead.signal)

  if (slotsErr) throw slotsErr
  if (!Array.isArray(slots)) {
    throw new Error('fetchTimetable: invalid Supabase query response')
  }

  const hasTimetable = slots.some(hasPublishedTimes)
  // The last timetable change the server has a time for: a seed or an edit of the
  // festival, or a slot that was added. (An edited or deleted slot leaves none.)
  const changes = [meta.updated_at, ...slots.map(s => s.created_at)].map(t => Date.parse(t ?? '')).filter(t => !Number.isNaN(t))

  return {
    source: 'supabase',
    // True when either part came from the service-worker cache.
    fromCache: metaRead.fromCache() || slotsRead.fromCache(),
    festival: {
      id:          festivalId,
      name:        meta.name,
      location:    meta.location || '',
      emoji:       meta.emoji || '🎵',
      accentColor: meta.accent_color || FEST_COLORS[festivalId] || null,
      startDate:   meta.start_date || null,
      endDate:     meta.end_date   || null,
      days:        meta.days   || [],
      stages:      meta.stages || (hasTimetable
        ? [...new Set(slots.map(s => s.stage).filter(Boolean))]
        : []),
      // Preserve every announced artist and day, including lineup-only
      // rows whose stage and wall-clock times are intentionally null.
      lineup: slots.map(s => ({
        artist: s.artist,
        stage:  s.stage,
        day:    s.day_index,
        start:  s.start_time,
        end:    s.end_time,
      })),
      hasTimetable,
      updatedAt: changes.length ? new Date(changes.reduce((a, b) => Math.max(a, b))).toISOString() : null,
    },
  }
}

// ── FALLBACK DISCOVER ─────────────────────────────────────────────────────────
// When the edge function is unavailable, query Supabase festival_meta and
// timetable_slots directly to compute match scores.
// Exported so it can be unit-tested independently of the network layer.

export async function fallbackDiscover(artists) {
  try {
    const [metaRes, slotsRes] = await Promise.all([
      supabase
        .from('festival_meta')
        .select('festival_key, name, location, emoji, accent_color, days, stages, start_date, end_date')
        .order('start_date'),
      supabase
        .from('timetable_slots')
        .select('festival_key, artist, day_index, start_time, end_time'),
    ])

    const { data: metas, error: metaErr } = metaRes
    const { data: slots, error: slotsErr } = slotsRes

    if (metaErr) throw metaErr
    if (slotsErr) throw slotsErr
    if (!Array.isArray(metas) || !Array.isArray(slots)) {
      throw new Error('fallbackDiscover: invalid Supabase query response')
    }
    if (!metas.length) return []

    artistCache = [...new Set(slots.map(s => s.artist).filter(Boolean))].sort()

    return metas.map(f => {
      const festSlots = slots.filter(s => s.festival_key === f.festival_key)
      const festArtists = [...new Set(festSlots.map(s => s.artist).filter(Boolean))]
      const matched = artists.filter(a => festArtists.some(b => norm(b) === norm(a)))
      return {
        id:                f.festival_key,
        name:              f.name,
        location:          f.location || '',
        emoji:             f.emoji || '🎵',
        days:              f.days || [],
        startDate:         f.start_date || null,
        endDate:           f.end_date   || null,
        matchedArtists:    matched,
        totalKnownArtists: festArtists.length,
        matchCount:        matched.length,
        hasTimetable:      festSlots.some(hasPublishedTimes),
        lineup:             festSlots.map(s => ({
          artist: s.artist,
          stage: s.stage,
          day: s.day_index,
          start: s.start_time,
          end: s.end_time,
        })),
        accentColor:       f.accent_color || FEST_COLORS[f.festival_key] || null,
        stages:            f.stages || [],
      }
    }).sort((a, b) => b.matchCount - a.matchCount)
  } catch (e) {
    console.warn('fallbackDiscover: Supabase unavailable:', e?.message || e)
    throw e
  }
}

// ── DISCOVER FESTIVALS ────────────────────────────────────────────────────────
// Send the user's Spotify artists to the Edge Function.
// Returns a ranked list of festivals with match counts.

export async function discoverFestivals(artists) {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(`${EDGE_FN_BASE}/discover-festivals`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
        'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ artists }),
    })

    if (res.ok) {
      const { festivals } = await res.json()
      if (festivals && festivals.length > 0) {
        return { source: 'live', festivals }
      }
    }
  } catch (e) {
    console.warn('Live discovery unavailable, using fallback:', e.message)
  }

  // Fallback: match against Supabase-stored timetable data directly.
  const festivals = await fallbackDiscover(artists)
  return { source: 'fallback', festivals }
}

// ── ENSURE FESTIVAL INGESTED ──────────────────────────────────────────────────
// Called by SetupPage when a user picks a live-discovered festival that isn't
// already in festival_meta.  Triggers ingest-festival-timetable (multi-day
// shape) so SchedulePage gets a real lineup instead of lineup-only mode.
//
// Returns true  — festival already existed OR ingest succeeded.
// Returns false — ingest failed (network error, non-admin user, etc.).
// Never throws  — callers can navigate regardless of the outcome.

export async function ensureFestivalIngested(festivalKey, tmEventIds) {
  try {
    // (a) Already seeded — nothing to do.
    const { data } = await supabase
      .from('festival_meta')
      .select('festival_key')
      .eq('festival_key', festivalKey)
      .maybeSingle()
    if (data) return true

    // (b) Not seeded — trigger multi-day ingest via the edge function.
    if (!tmEventIds?.length) return false

    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(`${EDGE_FN_BASE}/ingest-festival-timetable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token || ''}`,
        'apikey': import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ eventIds: tmEventIds, festivalSlug: festivalKey }),
    })
    return res.ok
  } catch {
    return false
  }
}

// ── HELPERS ───────────────────────────────────────────────────────────────────

// Get the accent color for a festival, with fallback.
export function getFestivalColor(festivalId) {
  return FEST_COLORS[festivalId] || '#c8f400'
}

// Merge live-discovered festivals with the Supabase-stored set.
// Live discoveries extend the Supabase list for any not-yet-seeded festivals.
export async function mergeFestivals(liveFestivals, artists) {
  const fallbackResults = await fallbackDiscover(artists)
  const seen = new Set(fallbackResults.map(f => f.id))
  const extras = (liveFestivals || []).filter(f => !seen.has(f.id))
  return [...fallbackResults, ...extras]
    .sort((a, b) => b.matchCount - a.matchCount)
}
