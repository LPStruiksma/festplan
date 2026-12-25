import { trackRead } from './cache-source'
import { supabase } from './supabase'
import { isPerformanceKey } from './festivals'
import { withSync, registerWriteHandler } from './sync-state'

// ─────────────────────────────────────────────────────────────────────────────
// localStorage key helpers
// Using festival-scoped keys so returning to a different festival doesn't
// bleed state from the previous one.
// ─────────────────────────────────────────────────────────────────────────────

export const LS_FESTIVAL_KEY  = 'festplan_festival'
// Answers to clashes. v2 keys them by performance; the key without a version holds
// answers from older builds by artist name and is only read, never written.
const PICKS_VERSION  = 2
const lsPicksKey    = festKey => `festplan_picks_v${PICKS_VERSION}_${festKey}`
const lsLegacyKey   = festKey => `festplan_resolved_${festKey}`
const lsRatingsKey  = festKey => `festplan_ratings_${festKey}`
const lsFriendsKey  = festKey => `festplan_friends_${festKey}`

// ─────────────────────────────────────────────────────────────────────────────
// Cache accessors — synchronous, used for lazy useState initialisation so
// the UI paints instantly from the last session before any network call.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Read this user's clash picks for a festival from localStorage.
 * Returns {} if nothing is cached, the cache is corrupt, or it is another
 * user's (localStorage survives a sign-out).
 *
 * @param {string} festKey
 * @param {string} [userId]
 * @returns {{ [clashKey: string]: string }}  clash key → chosen performance id
 */
export function loadPicksFromCache(festKey, userId) {
  try {
    const saved = JSON.parse(localStorage.getItem(lsPicksKey(festKey)) || 'null')
    return saved?.version === PICKS_VERSION && saved.userId === (userId ?? null) ? saved.picks || {} : {}
  } catch {
    return {}
  }
}

/** Keep this user's clash picks for a festival on this device. */
export function cachePicks(festKey, userId, picks) {
  localStorage.setItem(lsPicksKey(festKey),
    JSON.stringify({ version: PICKS_VERSION, userId: userId ?? null, picks }))
}

/**
 * Answers an older build kept on this device, by artist pair. They have no
 * time, so they are only a hint: see migrateLegacyPicks in festivals.js.
 *
 * @param {string} festKey
 * @returns {{ [pairKey: string]: { chosen: string, at: null } }}
 */
export function loadLegacyPicksFromCache(festKey) {
  try {
    const saved = JSON.parse(localStorage.getItem(lsLegacyKey(festKey)) || '{}') || {}
    return Object.fromEntries(Object.entries(saved).map(([key, chosen]) => [key, { chosen, at: null }]))
  } catch {
    return {}
  }
}

/**
 * Read the artist-ratings map for a festival from localStorage.
 * Returns {} if nothing is cached or the cache is corrupt.
 *
 * @param {string} festKey
 * @returns {{ [artistName: string]: number }}
 */
export function loadRatingsFromCache(festKey) {
  try {
    return JSON.parse(localStorage.getItem(lsRatingsKey(festKey)) || '{}')
  } catch {
    return {}
  }
}

/**
 * Read the friends list for a festival from localStorage.
 * Returns [] if nothing is cached or the cache is corrupt.
 *
 * @param {string} festKey
 * @returns {Array<{ name: string, artists: string[] }>}
 */
export function loadFriendsFromCache(festKey) {
  try {
    return JSON.parse(localStorage.getItem(lsFriendsKey(festKey)) || '[]')
  } catch {
    return []
  }
}

// Internal write helpers — not exported; components write through the
// handler functions (handleRate and the friends handlers) which call these directly.
function cacheRatings(festKey, ratings) {
  localStorage.setItem(lsRatingsKey(festKey), JSON.stringify(ratings))
}

function cacheFriends(festKey, friends) {
  localStorage.setItem(lsFriendsKey(festKey), JSON.stringify(friends))
}

// ─────────────────────────────────────────────────────────────────────────────
// Supabase reads
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Load the user's full schedule state for a given festival from Supabase.
 * Runs the resolutions and ratings fetches in parallel.
 *
 * Returns:
 *   resolved — { [clashKey]: performanceId }        | null (null = fetch failed)
 *   legacy   — { [pairKey]: { chosen, at } }        | null (null = fetch failed)
 *              answers of older builds, by artist pair without a day
 *   ratings  — { [artistName]: stars }         | null (null = fetch failed)
 *
 * On success the results are also written back into localStorage so the
 * cache is always as fresh as the last successful Supabase read.
 *
 * @param {string} userId
 * @param {string} festKey
 * @returns {Promise<{ resolved: object|null, legacy: object|null, ratings: object|null }>}
 */
export async function loadSchedule(userId, festKey) {
  if (!userId || !festKey) return { resolved: null, legacy: null, ratings: null }

  const resRead = trackRead()
  const ratRead = trackRead()
  const [resResult, ratResult] = await Promise.allSettled([
    supabase
      .from('schedule_resolutions')
      .select('artist_a, artist_b, chosen_artist, updated_at')
      .eq('user_id', userId)
      .eq('festival_key', festKey)
      .abortSignal(resRead.signal),
    supabase
      .from('artist_ratings')
      .select('artist_name, rating')
      .eq('user_id', userId)
      .eq('festival_key', festKey)
      .abortSignal(ratRead.signal),
  ])

  // Reconstruct the frontend key: "a|||b". artist_a < artist_b is guaranteed by
  // the DB CHECK constraint so the join order matches what the frontend produces
  // with .sort().join('|||'). A row holds two performance ids (v2) or, from an
  // older build, two artist names.
  // A read the service worker served from its cache (offline or slow
  // network) is never newer than this device's own localStorage copy, which
  // every local change updates at once: report it as "no server data" (null)
  // so callers keep local state and the local cache isn't overwritten.
  const resFromCache = resRead.fromCache()
  const ratFromCache = ratRead.fromCache()

  const rows = resResult.status === 'fulfilled' && !resResult.value.error && !resFromCache
    ? resResult.value.data
    : null
  // A pick only this device has is one that has not reached the server yet:
  // picks are never deleted there. Keep it.
  const resolved = rows && {
    ...loadPicksFromCache(festKey, userId),
    ...Object.fromEntries(rows.filter(r => isPerformanceKey(r.artist_a))
      .map(r => [`${r.artist_a}|||${r.artist_b}`, r.chosen_artist])),
  }
  const legacy = rows && Object.fromEntries(rows.filter(r => !isPerformanceKey(r.artist_a))
    .map(r => [`${r.artist_a}|||${r.artist_b}`, { chosen: r.chosen_artist, at: r.updated_at ?? null }]))

  const ratings = ratResult.status === 'fulfilled' && !ratResult.value.error && !ratFromCache
    ? Object.fromEntries(
        ratResult.value.data.map(r => [r.artist_name, r.rating])
      )
    : null

  if (resolved !== null) cachePicks(festKey, userId, resolved)
  if (ratings  !== null) cacheRatings(festKey, ratings)

  if (resResult.status === 'fulfilled' && resResult.value.error)
    console.warn('[festplan] loadSchedule resolutions:', resResult.value.error.message)
  if (ratResult.status === 'fulfilled' && ratResult.value.error)
    console.warn('[festplan] loadSchedule ratings:', ratResult.value.error.message)

  return { resolved, legacy, ratings }
}

// ─────────────────────────────────────────────────────────────────────────────
// Supabase writes
//
// Each write is split into:
//   _raw*  — private, throws on error, used by withSync() and the drain handler
//   public — exported, wraps _raw* in withSync() so failures are retried and
//            surfaced via the SyncProvider state machine
//
// The _raw* functions are also registered with registerWriteHandler() so
// drainPendingWrites() can replay any writes that were queued in localStorage
// after a failed session.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Record which festival the user is actively planning.
 * Not wrapped in withSync — this is a lightweight housekeeping write that
 * doesn't affect user data if it fails; the localStorage key is the source
 * of truth for SchedulePage's first paint anyway.
 *
 * @param {string} userId
 * @param {string} festKey  e.g. "lowlands", "coachella"
 */
export async function saveFestivalKey(userId, festKey) {
  if (!userId || !festKey) return
  localStorage.setItem(LS_FESTIVAL_KEY, festKey)
  const { error } = await supabase
    .from('user_schedules')
    .upsert(
      { user_id: userId, festival_key: festKey },
      { onConflict: 'user_id,festival_key' }
    )
  if (error) console.warn('[festplan] saveFestivalKey:', error.message)
}

// ── Clash picks ──────────────────────────────────────────────────────────────

// Replays answers that an older build queued on this device, in that build's
// own format (artist names). Nothing in this build queues one.
async function _rawSaveResolution(userId, festKey, conflictKey, chosenArtist) {
  const [artist_a, artist_b] = conflictKey.split('|||')
  const { error } = await supabase
    .from('schedule_resolutions')
    .upsert(
      {
        user_id:       userId,
        festival_key:  festKey,
        artist_a,
        artist_b,
        chosen_artist: chosenArtist,
      },
      { onConflict: 'user_id,festival_key,artist_a,artist_b' }
    )
  if (error) throw new Error(error.message)
}

registerWriteHandler('resolution', _rawSaveResolution)

// v2 answers live in the same table, with performance ids where older builds
// put artist names. The ids start with "v2:", so neither format reads the other.
async function _rawSavePick(userId, festKey, clashKey, performanceId) {
  const ids = clashKey.split('|||')
  if (ids.length !== 2 || !ids.every(isPerformanceKey) || !ids.includes(performanceId))
    throw new Error(`not a performance pick: ${clashKey} → ${performanceId}`)
  const { error } = await supabase
    .from('schedule_resolutions')
    .upsert(
      {
        user_id:       userId,
        festival_key:  festKey,
        artist_a:      ids[0],
        artist_b:      ids[1],
        chosen_artist: performanceId,
      },
      { onConflict: 'user_id,festival_key,artist_a,artist_b' }
    )
  if (error) throw new Error(error.message)
}

registerWriteHandler('pick', _rawSavePick)

/**
 * Save the performance chosen in one clash.
 *
 * @param {string} userId
 * @param {string} festKey
 * @param {string} clashKey       key from findConflicts(): two ids, sorted
 * @param {string} performanceId  one of those two
 */
export function savePick(userId, festKey, clashKey, performanceId) {
  if (!userId || !festKey) return Promise.resolve()
  return withSync(
    () => _rawSavePick(userId, festKey, clashKey, performanceId),
    { type: 'pick', args: [userId, festKey, clashKey, performanceId] }
  )
}

// ── Rating ────────────────────────────────────────────────────────────────────

async function _rawSaveRating(userId, festKey, artistName, rating) {
  const { error } = await supabase
    .from('artist_ratings')
    .upsert(
      {
        user_id:      userId,
        festival_key: festKey,
        artist_name:  artistName,
        rating,
      },
      { onConflict: 'user_id,festival_key,artist_name' }
    )
  if (error) throw new Error(error.message)
}

registerWriteHandler('rating', _rawSaveRating)

/**
 * Upsert a single artist rating (1–5 stars).
 *
 * @param {string} userId
 * @param {string} festKey
 * @param {string} artistName
 * @param {number} rating   Integer 1–5
 */
export function saveRating(userId, festKey, artistName, rating) {
  if (!userId || !festKey) return Promise.resolve()
  return withSync(
    () => _rawSaveRating(userId, festKey, artistName, rating),
    { type: 'rating', args: [userId, festKey, artistName, rating] }
  )
}

// ── Friends ───────────────────────────────────────────────────────────────────

/**
 * Load the friends list for a festival from Supabase.
 *
 * Returns:
 *   Array<{ name: string, artists: string[] }>  ordered by position ASC
 *   null — if the fetch failed (caller keeps the localStorage cache)
 *
 * The `position` column is 0-based insertion order. Loading in position order
 * preserves the index-based FRIEND_COLORS assignment that the UI relies on:
 * friend at position 0 → FRIEND_COLORS[0], position 1 → FRIEND_COLORS[1].
 *
 * @param {string} userId
 * @param {string} festKey
 * @returns {Promise<Array<{ name: string, artists: string[] }> | null>}
 */
export async function loadFriends(userId, festKey) {
  if (!userId || !festKey) return null
  const { data, error } = await supabase
    .from('friends')
    .select('name, artists, source_user_id')
    .eq('user_id', userId)
    .eq('festival_key', festKey)
    .order('position', { ascending: true })
  if (error) {
    console.warn('[festplan] loadFriends:', error.message)
    return null
  }
  cacheFriends(festKey, data)
  return data   // [{ name, artists, source_user_id }]
}

async function _rawSaveFriends(userId, festKey, friends) {
  const { error: delErr } = await supabase
    .from('friends')
    .delete()
    .eq('user_id', userId)
    .eq('festival_key', festKey)

  if (delErr) throw new Error(delErr.message)
  if (!friends.length) return

  const { error: insErr } = await supabase
    .from('friends')
    .insert(
      friends.map(({ name, artists, source_user_id }, position) => ({
        user_id:        userId,
        festival_key:   festKey,
        name,
        artists,
        position,
        // Keep the invite link so useGroupSync keeps syncing this friend
        source_user_id: source_user_id ?? null,
      }))
    )
  if (insErr) throw new Error(insErr.message)
}

registerWriteHandler('friends', _rawSaveFriends)

/**
 * Replace the friends list for a festival in Supabase.
 *
 * Uses delete-then-insert to keep row ordering clean.
 * The whole operation is wrapped in withSync so a partial failure (delete OK,
 * insert fails) will retry the full delete+insert — safe because delete is
 * idempotent for an already-empty table.
 *
 * @param {string} userId
 * @param {string} festKey
 * @param {Array<{ name: string, artists: string[], source_user_id?: string|null }>} friends
 */
export function saveFriends(userId, festKey, friends) {
  if (!userId || !festKey) return Promise.resolve()
  return withSync(
    () => _rawSaveFriends(userId, festKey, friends),
    { type: 'friends', args: [userId, festKey, friends] }
  )
}
