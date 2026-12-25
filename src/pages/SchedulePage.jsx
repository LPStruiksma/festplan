import React, { useState, useMemo, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { FEST_COLORS, FRIEND_COLORS, norm, toMins, withPerformanceIds, findConflicts, chosenIn, buildFinalSchedule, findDroppedPicks, isPerformanceKey, earlierPick, migrateLegacyPicks } from '../lib/festivals'
import { fetchTimetable } from '../lib/api'
import {
  loadSchedule, savePick, saveRating, saveFestivalKey,
  loadPicksFromCache, loadLegacyPicksFromCache, cachePicks, loadRatingsFromCache,
  loadFriends, saveFriends, loadFriendsFromCache,
} from '../lib/schedule-store'
import { createInvite } from '../lib/invites'
import { useGroupSync, useFriendsSync } from '../lib/realtime'
import { T } from '../lib/ui'
import { getValidSpotifyToken } from '../lib/spotify-auth'
import { buildIcs, normalizeReminder, DEFAULT_REMINDER_MINS } from '../lib/ical'
import { isOffline, markSynced, saveTimetableSnapshot, loadTimetableSnapshot } from '../lib/sync-state'

// ── Sub-components ────────────────────────────────────────────────────────────
import HeaderBar      from '../components/schedule/HeaderBar'
import ConflictBanner from '../components/schedule/ConflictBanner'
import NowNext        from '../components/schedule/NowNext'
import ReminderSetting from '../components/schedule/ReminderSetting'
import OfflineBadge   from '../components/OfflineBadge'
import MyScheduleTab  from '../components/schedule/MyScheduleTab'
import GroupTab       from '../components/schedule/GroupTab'


// ── Spotify playlist builder (pure, testable) ────────────────────────────────
// Uses only endpoints still open to Development Mode apps after Spotify's
// February 2026 changes: POST /me/playlists (not /users/{id}/playlists),
// POST /playlists/{id}/items (not /tracks) and a track search instead of
// /artists/{id}/top-tracks. Search `limit` stays at 1 (Spotify caps it at 10).

class SpotifyApiError extends Error {
  constructor(status, path) {
    super(`Spotify ${status}: ${path}`)
    this.status = status
    this.path = path
  }
}

/** Plain-language toast text for a failed Spotify call. */
function spotifyErrorMessage(err) {
  switch (err?.status) {
    case 401:
      return 'Your Spotify session expired. Sign out and reconnect Spotify, then try again.'
    case 403:
      return "Spotify refused this request (403). FestPlan's Spotify app is in Development Mode, so only accounts the app owner has approved can build playlists. Your schedule is unchanged."
    case 429:
      return 'Spotify is rate-limiting requests right now. Wait a minute and try again.'
    default:
      return err?.status
        ? `Spotify returned an error (${err.status}), so no playlist was created.`
        : "Couldn't reach Spotify, so no playlist was created. Check your connection and try again."
  }
}

/**
 * Builds a private playlist with one track per scheduled artist.
 * Resolves to { ok: true, message, url, count } or { ok: false, message, error }.
 * Never throws.
 */
// eslint-disable-next-line react-refresh/only-export-components
export async function createSchedulePlaylist({ token, fest, schedule, fetchImpl = fetch, now = new Date() }) {
  const sp = async (path, opts = {}) => {
    const r = await fetchImpl(`https://api.spotify.com/v1${path}`, {
      ...opts,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
    })
    if (!r.ok) throw new SpotifyApiError(r.status, path)
    return r.json()
  }

  const seen = new Set()
  const uniqueArtists = schedule
    .slice()
    .sort((a, b) => a.day - b.day || toMins(a.start) - toMins(b.start))
    .map(s => s.artist)
    .filter(a => {
      if (seen.has(a)) return false
      seen.add(a); return true
    })

  try {
    const searches = await Promise.allSettled(
      uniqueArtists.map(name =>
        sp(`/search?q=${encodeURIComponent(`artist:"${name.replace(/"/g, '')}"`)}&type=track&limit=1`)
          .then(r => r.tracks?.items?.[0]?.uri ?? null)
      )
    )
    const uris = searches.map(s => (s.status === 'fulfilled' ? s.value : null)).filter(Boolean)

    if (!uris.length) {
      const failed = searches.find(s => s.status === 'rejected')
      if (failed) throw failed.reason
      return {
        ok: false,
        message: uniqueArtists.length
          ? `Spotify found no tracks for any of your ${uniqueArtists.length} scheduled artists, so no playlist was created.`
          : 'Your schedule has no artists yet, so there is nothing to add to a playlist.',
      }
    }

    const playlist = await sp('/me/playlists', {
      method: 'POST',
      body: JSON.stringify({
        name: `${fest.name} — My Picks`,
        public: false,
        description: `My festival schedule built with Festplan · ${now.toLocaleDateString()}`,
      }),
    })

    await sp(`/playlists/${playlist.id}/items`, {
      method: 'POST',
      body: JSON.stringify({ uris }),
    })

    const missing = uniqueArtists.length - uris.length
    return {
      ok: true,
      count: uris.length,
      url: playlist.external_urls?.spotify,
      message: missing
        ? `Playlist created — ${uris.length} tracks added (no match for ${missing} artist${missing === 1 ? '' : 's'}).`
        : `Playlist created — ${uris.length} tracks added!`,
    }
  } catch (err) {
    return { ok: false, error: err, message: spotifyErrorMessage(err) }
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   SCHEDULE PAGE — Festival Noir
   Thin orchestrator: all state + derived data lives here;
   rendering is delegated to components/schedule/*.
   ═══════════════════════════════════════════════════════════════════════════ */

const LS_REMINDER_KEY = 'festplan_reminder_mins'
// Show the saved timetable if the server takes longer than this.
const SLOW_NETWORK_MS = 6000

export default function SchedulePage({ session }) {
  const navigate = useNavigate()
  const userId = session?.user?.id

  // ── Stable derived data from localStorage ────────────────────────────────
  const myArtists = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('festplan_artists') || '[]') } catch { return [] }
  }, [])
  const festId = useMemo(() => localStorage.getItem('festplan_festival'), [])
  const festMeta = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('festplan_festival_meta') || 'null') } catch { return null }
  }, [])

  // ── Festival data — keep a transient fetch error distinct from absence ──
  const [fest, setFest] = useState(null)
  const [festLoad, setFestLoad] = useState(festId ? 'loading' : 'missing')
  const [retryAttempt, setRetryAttempt] = useState(0)
  // True when the timetable on screen is the copy saved on this device.
  const [fromCache, setFromCache] = useState(false)
  const [reminderMins, setReminderMins] = useState(() => {
    try {
      const saved = localStorage.getItem(LS_REMINDER_KEY)
      return saved === null ? DEFAULT_REMINDER_MINS : normalizeReminder(saved)
    } catch { return DEFAULT_REMINDER_MINS }
  })

  useEffect(() => {
    if (!festId) return

    let active = true
    // The timetable saved on this device the last time it loaded. On the
    // festival ground it is what keeps the schedule usable without signal.
    const snap = loadTimetableSnapshot(festId)
    const showSnapshot = () => {
      setFest(snap.festival)
      setFromCache(true)
      setFestLoad('loaded')
    }
    // Offline: don't wait on the network at all. (supabase-js would first
    // retry an expired token's refresh for up to ~30 s before each query.)
    if (snap && isOffline()) {
      showSnapshot()
      return () => { active = false }
    }
    // Patchy signal: show the saved copy if the server is slow, and swap in
    // the fresh timetable when it arrives.
    let settled = false
    const slowTimer = snap
      ? setTimeout(() => { if (active && !settled) showSnapshot() }, SLOW_NETWORK_MS)
      : null

    fetchTimetable(festId)
      .then(result => {
        settled = true
        clearTimeout(slowTimer)
        if (!active) return
        if (result?.festival) {
          // The service worker may have answered from its cache (offline, or
          // the server slower than its timeout): show it as saved data and
          // don't count it as a sync.
          const servedFromCache = isOffline() || result.fromCache === true
          setFest(result.festival)
          setFestLoad('loaded')
          setFromCache(servedFromCache && !isOffline())
          saveTimetableSnapshot(festId, result.festival)
          if (!servedFromCache) markSynced()
        } else if (festMeta && festMeta.id === festId) {
          // Saved discovery metadata is a valid lineup-only fallback for an
          // unseeded festival; a failed request never counts as absence.
          setFest({
            id: festMeta.id,
            name: festMeta.name,
            location: festMeta.location || '',
            startDate: festMeta.startDate || null,
            endDate: festMeta.endDate || null,
            emoji: festMeta.emoji || '🎵',
            days: [],
            stages: [],
            lineup: (festMeta.matchedArtists || []).map(artist => ({
              artist, stage: null, day: null, start: null, end: null,
            })),
            hasTimetable: false,
            accentColor: festMeta.accentColor || null,
          })
          setFestLoad('loaded')
        } else {
          setFest(null)
          setFestLoad('missing')
        }
      })
      .catch(() => {
        settled = true
        clearTimeout(slowTimer)
        if (!active) return
        // No network and no service-worker copy: fall back to the saved copy.
        if (snap) {
          showSnapshot()
          return
        }
        // Deliberately do not surface backend details or discard the festival
        // choice. Only the Retry button starts another request.
        setFestLoad('error')
      })

    return () => { active = false; clearTimeout(slowTimer) }
  }, [festId, festMeta, retryAttempt])

  const isLineupOnly = fest ? fest.hasTimetable === false : false
  const fa = fest ? (FEST_COLORS[fest.id] || fest.accentColor || '#c8f400') : '#c8f400'

  // Invalid selection, no saved artists, or genuinely missing festival still
  // returns to setup; network failures leave the selected Plan festival intact.
  useEffect(() => {
    if (!festId || !myArtists.length || festLoad === 'missing') {
      navigate('/setup', { replace: true })
    }
  }, [festId, myArtists.length, festLoad, navigate])

  // ── UI state ──────────────────────────────────────────────────────────────
  const [day,          setDay]          = useState(0)
  const [viewMode,     setViewMode]     = useState('list')
  const [tab,          setTab]          = useState('mine')
  const [addingFriend, setAddingFriend] = useState(false)
  const [newFName,     setNewFName]     = useState('')
  const [newFArtists,  setNewFArtists]  = useState('')
  // 'idle' | 'loading' | 'copied' | 'manual' | 'error'
  const [inviteStatus, setInviteStatus] = useState('idle')
  // Once creation succeeds, keep the link visible even without clipboard permission.
  const [inviteUrl, setInviteUrl] = useState(null)
  // null | { type: 'loading'|'success'|'error', msg: string, url?: string }
  const [toast,        setToast]        = useState(null)
  const toastTimerRef = useRef(null)

  // ── Persisted state — lazy-init from localStorage cache ───────────────────
  const [resolved, setResolved] = useState(() => loadPicksFromCache(festId, userId))
  // Answers from builds that did not record the day (see migrateLegacyPicks).
  const [legacy, setLegacy] = useState(() => loadLegacyPicksFromCache(festId))
  // The timetable this device had before this visit, to compare the new one with.
  const [previousFest] = useState(() => loadTimetableSnapshot(festId)?.festival ?? null)
  // Pick-again prompts the user chose to leave, keyed by conflict → the pick then.
  const [dismissedDropped, setDismissedDropped] = useState({})
  const [friends,  setFriends]  = useState(() => loadFriendsFromCache(festId))
  const [ratings,  setRatings]  = useState(() => loadRatingsFromCache(festId))

  // ── Realtime group sync ───────────────────────────────────────────────────
  const groupUserIds = useMemo(() => {
    const ids = new Set(userId ? [userId] : [])
    friends.forEach(f => { if (f.source_user_id) ids.add(f.source_user_id) })
    return [...ids]
  }, [userId, friends])

  useGroupSync(groupUserIds, festId, ({ table, userId: srcId, payload }) => {
    if (table === 'artist_ratings') {
      const row = payload.new
      if (!row) return
      if (srcId === userId) setRatings(prev => ({ ...prev, [row.artist_name]: row.rating }))
    }
    if (table === 'schedule_resolutions') {
      const row = payload.new
      if (!row || srcId !== userId) return
      const key = `${row.artist_a}|||${row.artist_b}`
      if (isPerformanceKey(row.artist_a)) setResolved(prev => ({ ...prev, [key]: row.chosen_artist }))
      else if (row.artist_a) setLegacy(prev => ({ ...prev, [key]: { chosen: row.chosen_artist, at: row.updated_at ?? null } }))
    }
  })

  // ── Debounce timer maps ───────────────────────────────────────────────────
  const resolutionTimers = useRef({})
  const pickedNow        = useRef({})  // picks made since this page opened
  const ratingTimers     = useRef({})
  const friendsTimer     = useRef(null)

  // Friends edits made on another device: reload the list, but never while a
  // local friends save is still waiting in its debounce window.
  useFriendsSync(userId, festId, {
    load: loadFriends,
    onFriends: setFriends,
    isLocalSavePending: () => friendsTimer.current !== null,
  })

  // ── Mount: persist festival choice; pull authoritative state from Supabase ─
  useEffect(() => {
    if (!userId || !festId) return
    saveFestivalKey(userId, festId)
    loadSchedule(userId, festId).then(({ resolved: r, legacy: old, ratings: rt }) => {
      // A pick made while this read was under way is newer than its answer.
      if (r  !== null) setResolved({ ...r, ...pickedNow.current })
      if (old) setLegacy(old)
      if (rt !== null) setRatings(rt)
    })
    loadFriends(userId, festId).then(f => {
      if (f !== null) setFriends(f)
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Handlers ─────────────────────────────────────────────────────────────

  const handleResolve = (clashKey, performanceId) => {
    pickedNow.current = { ...pickedNow.current, [clashKey]: performanceId }
    setResolved(prev => {
      const next = { ...prev, [clashKey]: performanceId }
      cachePicks(festId, userId, next)
      return next
    })
    clearTimeout(resolutionTimers.current[clashKey])
    resolutionTimers.current[clashKey] = setTimeout(
      () => savePick(userId, festId, clashKey, performanceId), 500
    )
  }

  const handleRate = (artist, stars) => {
    setRatings(prev => {
      const next = { ...prev, [artist]: stars }
      localStorage.setItem(`festplan_ratings_${festId}`, JSON.stringify(next))
      return next
    })
    clearTimeout(ratingTimers.current[artist])
    ratingTimers.current[artist] = setTimeout(
      () => saveRating(userId, festId, artist, stars), 500
    )
  }

  const scheduleFriendsSave = (nextFriends) => {
    localStorage.setItem(`festplan_friends_${festId}`, JSON.stringify(nextFriends))
    clearTimeout(friendsTimer.current)
    friendsTimer.current = setTimeout(() => {
      friendsTimer.current = null
      saveFriends(userId, festId, nextFriends)
    }, 500)
  }

  const handleAddFriend = (name, artists) => {
    const next = [...friends, { name, artists }]
    setFriends(next)
    scheduleFriendsSave(next)
  }

  const handleRemoveFriend = (i) => {
    const next = friends.filter((_, j) => j !== i)
    setFriends(next)
    scheduleFriendsSave(next)
  }

  const handleInvite = async () => {
    // A ready link is already usable: never generate another slug just to copy it.
    if (inviteStatus === 'loading' || inviteUrl) return
    setInviteStatus('loading')
    let url
    try {
      const slug = await createInvite(userId, festId)
      url = `https://festplan.app/join/${slug}`
      setInviteUrl(url)
    } catch (err) {
      console.error('[festplan] handleInvite:', err)
      setInviteStatus('error')
      setTimeout(() => setInviteStatus('idle'), 3000)
      return
    }

    // Clipboard access may be denied or absent on mobile; invite creation still
    // succeeded, so expose the URL for manual selection instead of offering retry.
    try {
      if (typeof navigator.clipboard?.writeText !== 'function') {
        setInviteStatus('manual')
        return
      }
      await navigator.clipboard.writeText(url)
      setInviteStatus('copied')
      setTimeout(() => setInviteStatus('idle'), 3000)
    } catch {
      setInviteStatus('manual')
    }
  }

  // ── Toast helper ──────────────────────────────────────────────────────────
  const showToast = (type, msg, url) => {
    clearTimeout(toastTimerRef.current)
    setToast({ type, msg, url })
    if (type !== 'loading') {
      toastTimerRef.current = setTimeout(() => setToast(null), 6000)
    }
  }

  // ── Export: HTML poster ───────────────────────────────────────────────────
  const exportPoster = () => {
    const byDay = fest.days.map((d, di) => ({
      d, slots: finalSchedule.filter(s => s.day === di).sort((a, b) => toMins(a.start) - toMins(b.start))
    })).filter(x => x.slots.length > 0)

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>My ${fest.name} Schedule</title>
<style>@media print{body{margin:0}}body{font-family:'Outfit','Syne',system-ui,sans-serif;max-width:600px;margin:0 auto;padding:32px;background:#06060a;color:#eae6d8}h1{font-size:26px;font-weight:800;text-transform:uppercase;letter-spacing:-1px;color:${fa};margin:0 0 4px}p.sub{color:#555;font-size:13px;margin:0 0 28px}h2{font-size:9px;font-weight:800;letter-spacing:4px;text-transform:uppercase;color:${fa};margin:22px 0 8px;border-bottom:1px solid #1e1e28;padding-bottom:6px}.slot{display:flex;margin:4px 0;border:1px solid ${fa}30;border-radius:8px;overflow:hidden;background:${fa}08}.time{background:${fa};color:#000;padding:8px 10px;min-width:72px;text-align:center;font-size:12px;font-weight:800;display:flex;flex-direction:column;align-items:center;justify-content:center}.to{font-size:7px;opacity:.6;text-transform:uppercase;letter-spacing:1px;margin:1px 0}.info{padding:8px 12px}.name{font-weight:800;font-size:14px}.stage{font-size:10px;color:#555;text-transform:uppercase;letter-spacing:1px;margin-top:2px}.footer{margin-top:28px;font-size:10px;color:#2a2a2a;letter-spacing:3px;text-transform:uppercase;text-align:center}</style>
</head><body>
<h1>${fest.emoji} ${fest.name}</h1><p class="sub">${fest.location} · MY PICKS</p>
${byDay.map(({ d, slots }) => `<h2>${d}</h2>${slots.map(s => `<div class="slot"><div class="time">${s.start}<div class="to">to</div>${s.end}</div><div class="info"><div class="name">${s.artist}</div><div class="stage">${s.stage}</div>${ratings[s.artist] ? `<div style="color:${fa};font-size:11px">${'★'.repeat(ratings[s.artist])}</div>` : ''}</div></div>`).join('')}`).join('')}
<div class="footer">FESTPLAN.APP</div></body></html>`

    const blob = new Blob([html], { type: 'text/html' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `${fest.id}-schedule.html`; a.click()
    URL.revokeObjectURL(url)
  }

  // ── Export: iCal ─────────────────────────────────────────────────────────
  const exportCalendar = () => {
    const ics = buildIcs(fest, finalSchedule, new Date(), { reminderMins })

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `${fest.id}-schedule.ics`; a.click()
    URL.revokeObjectURL(url)
  }

  // ── Spotify playlist builder ───────────────────────────────────────────────
  const buildSpotifyPlaylist = async () => {
    let token
    try {
      token = await getValidSpotifyToken(userId)
    } catch (err) {
      console.error('[festplan] buildSpotifyPlaylist — token error:', err)
      showToast('error', err.message || 'Spotify session expired — please sign out and reconnect.')
      return
    }

    showToast('loading', `Building your ${fest.name} playlist…`)

    const result = await createSchedulePlaylist({ token, fest, schedule: finalSchedule })
    if (result.ok) {
      showToast('success', result.message, result.url)
    } else {
      if (result.error) console.error('[festplan] buildSpotifyPlaylist:', result.error)
      showToast('error', result.message)
    }
  }

  // ── Derived data (all useMemo must precede any conditional return) ─────────

  const lineup = useMemo(() => withPerformanceIds(fest), [fest])

  const matchedSlots = useMemo(() =>
    lineup.filter(s => myArtists.some(a => norm(a) === norm(s.artist)))
  , [lineup, myArtists])

  const conflicts = useMemo(() =>
    isLineupOnly ? [] : findConflicts(matchedSlots)
  , [isLineupOnly, matchedSlots])

  // Carry over the old answers that can mean only one performance, once, and
  // only against a timetable that came fresh from the server.
  useEffect(() => {
    if (!fest || fromCache || isOffline()) return
    const carried = migrateLegacyPicks(conflicts, resolved, legacy, { fest, previous: previousFest })
    const keys = Object.keys(carried)
    if (!keys.length) return
    const next = { ...resolved, ...carried }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setResolved(next)
    cachePicks(festId, userId, next)
    keys.forEach(key => savePick(userId, festId, key, carried[key]))
  }, [fest, fromCache, conflicts, resolved, legacy, previousFest, festId, userId])

  const finalSchedule = useMemo(() =>
    buildFinalSchedule(matchedSlots, conflicts, resolved)
  , [matchedSlots, conflicts, resolved])

  const unresolvedConflicts = conflicts
    .filter(c => !chosenIn(c, resolved))
    .map(c => ({
      ...c,
      earlierPick: earlierPick(c, legacy),
      // One of the two can be seen on another day too: say what the answer covers.
      dayOnly: lineup.some(s => s.day !== c.a.day && [c.a.artist, c.b.artist].includes(s.artist)),
    }))

  const droppedPicks = useMemo(() =>
    findDroppedPicks(finalSchedule, conflicts, resolved)
      .filter(d => dismissedDropped[d.conflict.key] !== resolved[d.conflict.key])
  , [finalSchedule, conflicts, resolved, dismissedDropped])

  const allParticipants = useMemo(() => [
    { name: 'Me', artists: myArtists, color: fa },
    ...friends.map((f, i) => ({ ...f, color: FRIEND_COLORS[i % FRIEND_COLORS.length] }))
  ], [myArtists, friends, fa])

  // Announced days work before any time is known. Acts without a day stay in
  // view under every day; without any day at all there is one plain list.
  const onADay = s => Number.isInteger(s.day) && s.day >= 0 && s.day < (fest?.days?.length || 0)
  const hasDays = !isLineupOnly || lineup.some(onADay)
  const dayLineup  = hasDays ? lineup.filter(s => s.day === day) : lineup
  const dayMatched = hasDays ? finalSchedule.filter(s => s.day === day) : finalSchedule
  const undatedLineup = isLineupOnly && hasDays ? lineup.filter(s => !onADay(s)) : []

  if (!fest) {
    if (festLoad === 'error') {
      return (
        <main style={{
          minHeight: '100vh', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 16,
          background: 'var(--fp-bg)', color: 'var(--fp-text)',
          fontFamily: T.body, padding: 24, textAlign: 'center',
        }}>
          <div role="alert" style={{ fontSize: 14 }}>
            Could not load this festival. Check your connection and try again.
          </div>
          <button type="button" onClick={() => { setFestLoad('loading'); setRetryAttempt(n => n + 1) }} style={{
            background: 'var(--fp-s1)', color: 'var(--fp-text)',
            border: '1px solid var(--fp-border)', borderRadius: 8,
            padding: '10px 18px', fontFamily: T.body, cursor: 'pointer',
          }}>
            Retry loading festival
          </button>
        </main>
      )
    }

    if (festLoad === 'loading') {
      return (
        <div role="status" style={{
          minHeight: '100vh', display: 'flex', alignItems: 'center',
          justifyContent: 'center', background: 'var(--fp-bg)',
          color: 'var(--fp-text)', fontFamily: T.body,
        }}>
          Loading festival…
        </div>
      )
    }

    return null
  }

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight: '100vh', background: 'var(--fp-bg)', color: 'var(--fp-text)' }}>

      <HeaderBar
        fa={fa}
        fest={fest}
        isLineupOnly={isLineupOnly}
        toast={toast}
        onBack={() => navigate('/setup')}
        onExportCalendar={exportCalendar}
        onExportPoster={exportPoster}
        onBuildPlaylist={buildSpotifyPlaylist}
        hasSpotifyToken={!!userId}
      />

      <div style={{ maxWidth: 940, margin: '0 auto', padding: '20px 16px' }}>

        <OfflineBadge fromCache={fromCache} />

        <NowNext fest={fest} schedule={finalSchedule} isLineupOnly={isLineupOnly} fa={fa} />

        {!isLineupOnly && (
          <ReminderSetting value={reminderMins} onChange={mins => {
            setReminderMins(mins)
            try { localStorage.setItem(LS_REMINDER_KEY, String(mins)) } catch { /* storage unavailable */ }
          }} />
        )}

        <ConflictBanner
          conflicts={unresolvedConflicts}
          fest={fest}
          fa={fa}
          onResolve={handleResolve}
          droppedPicks={droppedPicks}
          onDismissDropped={key => setDismissedDropped(prev => ({ ...prev, [key]: resolved[key] }))}
        />

        {/* ── Tab bar ──────────────────────────────────────────────────── */}
        <div className="fp-animate-in fp-stagger-1" style={{
          display: 'flex',
          borderBottom: '1px solid var(--fp-border)',
          marginBottom: 22,
        }}>
          {[
            ['mine',  isLineupOnly ? `My Picks (${finalSchedule.length})` : `My Schedule (${finalSchedule.length})`],
            ['group', `Group (${allParticipants.length})`],
          ].map(([t, l]) => (
            <button key={t} onClick={() => setTab(t)} style={{
              padding: '12px 16px',
              border: 'none',
              background: 'none',
              cursor: 'pointer',
              fontFamily: T.body,
              fontWeight: 800,
              fontSize: 10,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: tab === t ? fa : 'var(--fp-text-dim)',
              borderBottom: `2px solid ${tab === t ? fa : 'transparent'}`,
              marginBottom: -1,
              whiteSpace: 'nowrap',
              transition: 'all 0.2s ease',
            }}>
              {t === 'group' && '◎ '}{l}
            </button>
          ))}
        </div>

        {/* ── Tab content ──────────────────────────────────────────────── */}
        {tab === 'mine' && (
          <MyScheduleTab
            isLineupOnly={isLineupOnly}
            fa={fa}
            fest={fest}
            day={day}
            setDay={setDay}
            viewMode={viewMode}
            setViewMode={setViewMode}
            dayMatched={dayMatched}
            dayLineup={dayLineup}
            hasDays={hasDays}
            undatedLineup={undatedLineup}
            myArtists={myArtists}
            ratings={ratings}
            onRate={handleRate}
            friends={friends}
            allParticipants={allParticipants}
            finalSchedule={finalSchedule}
          />
        )}

        {tab === 'group' && (
          <GroupTab
            fa={fa}
            fest={fest}
            isLineupOnly={isLineupOnly}
            friends={friends}
            myArtists={myArtists}
            day={day}
            setDay={setDay}
            allParticipants={allParticipants}
            addingFriend={addingFriend}
            setAddingFriend={setAddingFriend}
            newFName={newFName}
            setNewFName={setNewFName}
            newFArtists={newFArtists}
            setNewFArtists={setNewFArtists}
            onAddFriend={handleAddFriend}
            onRemoveFriend={handleRemoveFriend}
            onInvite={handleInvite}
            inviteStatus={inviteStatus}
            inviteUrl={inviteUrl}
          />
        )}
      </div>

      {/* ── Toast ────────────────────────────────────────────────────────── */}
      {toast && (
        <div style={{
          position: 'fixed',
          bottom: 24, right: 24,
          zIndex: 9999, maxWidth: 340,
          background: toast.type === 'error'   ? '#2a0a0a'
                     : toast.type === 'success' ? '#0a1f0a'
                     : 'var(--fp-s2)',
          border: `1px solid ${
            toast.type === 'error'   ? '#ff4444'
            : toast.type === 'success' ? '#1DB954'
            : 'var(--fp-border)'
          }`,
          borderRadius: 'var(--fp-radius-lg)',
          padding: '14px 18px',
          boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
          animation: 'fp-fadeIn 0.25s ease both',
          display: 'flex', flexDirection: 'column', gap: 8,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {toast.type === 'loading' && (
              <div style={{
                width: 14, height: 14, borderRadius: '50%',
                border: '2px solid var(--fp-border)',
                borderTopColor: fa,
                animation: 'fp-spin 0.7s linear infinite',
                flexShrink: 0,
              }} />
            )}
            {toast.type === 'success' && (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#1DB954" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <polyline points="20 6 9 17 4 12"/>
              </svg>
            )}
            {toast.type === 'error' && (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ff4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>
              </svg>
            )}
            <span style={{
              fontFamily: T.body, fontSize: 12, fontWeight: 700,
              color: toast.type === 'error' ? '#ff6666' : 'var(--fp-text)',
              letterSpacing: 0.3,
            }}>{toast.msg}</span>
            {toast.type !== 'loading' && (
              <button onClick={() => setToast(null)} style={{
                marginLeft: 'auto', background: 'none', border: 'none',
                color: 'var(--fp-text-mute)', cursor: 'pointer', padding: 2, lineHeight: 1,
              }}>✕</button>
            )}
          </div>
          {toast.url && (
            <a href={toast.url} target="_blank" rel="noopener noreferrer" style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              fontFamily: T.body, fontSize: 11, fontWeight: 800,
              letterSpacing: 1.5, textTransform: 'uppercase',
              color: '#1DB954', textDecoration: 'none',
              border: '1px solid #1DB95440',
              borderRadius: 'var(--fp-radius-sm)',
              padding: '5px 10px',
              alignSelf: 'flex-start',
            }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.516 17.317a.75.75 0 01-1.032.25c-2.824-1.726-6.38-2.116-10.567-1.16a.75.75 0 01-.334-1.463c4.58-1.047 8.51-.597 11.683 1.34a.75.75 0 01.25 1.033zm1.472-3.276a.937.937 0 01-1.288.308c-3.23-1.986-8.153-2.562-11.977-1.402a.937.937 0 01-.545-1.791c4.363-1.325 9.786-.683 13.502 1.597a.937.937 0 01.308 1.288zm.126-3.41C15.37 8.39 9.278 8.19 5.748 9.27a1.125 1.125 0 01-.655-2.153c4.065-1.236 10.822-1 15.05 1.63a1.125 1.125 0 01-1.03 2.004z"/>
              </svg>
              Open in Spotify
            </a>
          )}
        </div>
      )}
    </div>
  )
}
