import React from 'react'
import { T } from '../../lib/ui'
import { norm } from '../../lib/festivals'
import { useIsMobile } from '../../lib/use-is-mobile'
import DaySelector from './DaySelector'
import ViewToggle from './ViewToggle'
import ListView from './ListView'
import GridView from './GridView'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December']

function isoParts(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return { y, m, d }
}

/**
 * "11–13 June 2027" from verified ISO start/end dates; null when either date is
 * missing, malformed or reversed. Never derived from the device's clock.
 */
function formatFestivalDates(startDate, endDate) {
  const a = isoParts(startDate)
  const b = isoParts(endDate)
  if (!a || !b || startDate > endDate) return null
  if (a.y !== b.y) return `${a.d} ${MONTHS[a.m - 1]} ${a.y} – ${b.d} ${MONTHS[b.m - 1]} ${b.y}`
  if (a.m !== b.m) return `${a.d} ${MONTHS[a.m - 1]} – ${b.d} ${MONTHS[b.m - 1]} ${a.y}`
  if (a.d === b.d) return `${a.d} ${MONTHS[a.m - 1]} ${a.y}`
  return `${a.d}–${b.d} ${MONTHS[a.m - 1]} ${a.y}`
}

/**
 * "My Schedule" tab content.
 *
 * Props:
 *   isLineupOnly  — boolean — switches layout between timetable and lineup-only modes;
 *                   with an empty lineup it shows only the "Lineup not announced yet"
 *                   card (no timetable banner, no act filter, no invented acts)
 *   fa            — festival accent colour
 *   fest          — festival object
 *   day           — selected day index
 *   setDay        — (index) => void
 *   viewMode      — 'list' | 'grid'
 *   setViewMode   — (mode) => void
 *   dayMatched    — conflict-resolved slots for the selected day (or all for lineup-only)
 *   dayLineup     — all slots for the selected day (full lineup, not just mine)
 *   hasDays       — acts belong to announced days, so show the day selector; false
 *                   for a lineup without any day (default: the full timetable)
 *   undatedLineup — acts of a lineup with days whose own day is not announced yet
 *   myArtists     — user's saved artist list
 *   ratings       — { [artistName]: 1–5 }
 *   onRate        — (artist, stars) => void
 *   friends       — current friends array (used to decide whether to show group dots)
 *   allParticipants — [{ name, artists, color }] incl. "Me"
 *   finalSchedule — full conflict-resolved list (passed to DaySelector for counts)
 */
export default function MyScheduleTab({
  isLineupOnly, fa, fest,
  day, setDay, viewMode, setViewMode,
  dayMatched, dayLineup, hasDays = !isLineupOnly, undatedLineup = [], myArtists,
  ratings, onRate,
  friends, allParticipants, finalSchedule,
}) {
  const isMobile = useIsMobile()
  // Keep the local focus preference across day changes; SchedulePage already
  // supplies the conflict-resolved selection for the current day.
  const [picksOnly, setPicksOnly] = React.useState(false)
  const visibleLineup = picksOnly ? dayMatched : dayLineup
  const visibleUndated = picksOnly
    ? undatedLineup.filter(s => myArtists.some(a => norm(a) === norm(s.artist)))
    : undatedLineup
  // A lineup-only festival with no returned acts has not announced anyone yet.
  // This is a festival-level state, distinct from "timetable coming soon".
  const lineupNotAnnounced = isLineupOnly && !hasDays && dayLineup.length === 0

  if (lineupNotAnnounced) {
    const dates = formatFestivalDates(fest?.startDate, fest?.endDate)
    const where = typeof fest?.location === 'string' ? fest.location.trim() : ''
    return (
      <section aria-labelledby="fp-lineup-status" className="fp-animate-in" style={{
        background: `${fa}0a`,
        border: `1px solid ${fa}55`,
        borderRadius: 'var(--fp-radius-md)',
        padding: '18px 18px 20px',
        marginBottom: 18,
        animation: 'fp-fadeIn 0.4s ease both',
        overflowWrap: 'break-word',
      }}>
        {(dates || where) && (
          <p style={{
            margin: '0 0 12px', fontSize: 13, fontWeight: 700,
            color: 'var(--fp-text)', lineHeight: 1.4,
          }}>
            {[dates, where].filter(Boolean).join(' · ')}
          </p>
        )}
        <h2 id="fp-lineup-status" style={{
          margin: '0 0 6px',
          fontFamily: T.body, fontSize: 12, fontWeight: 800, letterSpacing: 1.5,
          textTransform: 'uppercase', color: 'var(--fp-text)', lineHeight: 1.4,
        }}>
          <span aria-hidden="true" style={{ fontSize: 16, letterSpacing: 0, color: fa, marginRight: 8 }}>◌</span>
          Lineup not announced yet
        </h2>
        <p style={{ margin: 0, fontSize: 14, color: 'var(--fp-text-dim)', lineHeight: 1.5 }}>
          No artists have been announced for this festival in FestPlan. Check back for lineup updates.
        </p>
      </section>
    )
  }

  return (
    <>
      {/* Timetable coming soon banner — only for lineup-only festivals */}
      {isLineupOnly && (
        <div className="fp-animate-in" style={{
          display: 'flex', alignItems: 'center', gap: 12,
          background: `${fa}0a`,
          border: `1px solid ${fa}30`,
          borderRadius: 'var(--fp-radius-md)',
          padding: '12px 16px',
          marginBottom: 18,
          animation: 'fp-fadeIn 0.4s ease both',
        }}>
          <span style={{ fontSize: 18, flexShrink: 0 }}>🕐</span>
          <div>
            <div style={{
              fontFamily: T.body,
              fontSize: 10, fontWeight: 800, letterSpacing: 2,
              textTransform: 'uppercase', color: fa, marginBottom: 2,
            }}>Timetable Coming Soon</div>
            <div style={{ fontSize: 12, color: 'var(--fp-text-dim)' }}>
              The full stage schedule hasn't been published yet. {picksOnly
                ? 'Your matched artists are listed below'
                : 'The announced lineup is listed below'} — ratings and group matching already work.
            </div>
          </div>
        </div>
      )}

      {/* Day selector as soon as days are announced; the grid needs times */}
      {hasDays && (
        <div className="fp-animate-in fp-stagger-2" style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 16,
          flexWrap: 'wrap',
          gap: 10,
        }}>
          <DaySelector
            days={fest.days}
            day={day}
            onDayChange={setDay}
            finalSchedule={finalSchedule}
            fa={fa}
          />
          {!isLineupOnly && <ViewToggle viewMode={viewMode} onViewChange={setViewMode} />}
        </div>
      )}

      {/* The focus mode is local to this tab, not a change to saved picks. */}
      <div role="group" aria-label="Schedule acts filter" style={{
        display: 'flex', gap: 3, width: 'fit-content', maxWidth: '100%',
        flexWrap: 'wrap',
        background: 'var(--fp-s2)', border: '1px solid var(--fp-border)',
        borderRadius: 'var(--fp-radius-md)', padding: 3, marginBottom: 16,
      }}>
        {[
          { label: 'All acts', value: false },
          { label: 'My picks only', value: true },
        ].map(({ label, value }) => (
          <button key={label} type="button" aria-pressed={picksOnly === value}
            onClick={() => setPicksOnly(value)}
            style={{
              minHeight: 44, padding: '8px 14px',
              borderRadius: 'var(--fp-radius-sm)', border: 'none',
              cursor: 'pointer', fontFamily: T.body, fontSize: 11,
              fontWeight: 800, letterSpacing: 0.6,
              background: picksOnly === value ? fa : 'transparent',
              color: picksOnly === value ? '#000' : 'var(--fp-text-dim)',
            }}
          >{label}</button>
        ))}
      </div>

      {/* No picks is different from an empty published lineup. */}
      {(dayLineup.length === 0 || dayMatched.length === 0) && (
        <div style={{
          textAlign: 'center', padding: '52px 20px',
          color: 'var(--fp-text-mute)',
          animation: 'fp-fadeIn 0.4s ease both',
        }}>
          <div style={{ fontSize: 36, marginBottom: 10, opacity: 0.4 }}>—</div>
          <div style={{
            fontFamily: T.body,
            fontSize: 11, letterSpacing: 2, textTransform: 'uppercase',
          }}>
            {dayLineup.length === 0
              ? 'No acts are scheduled for this day yet.'
              : (!hasDays
                  ? 'None of your artists are on this lineup.'
                  : 'None of your artists play on this day.')}
          </div>
        </div>
      )}

      {/* Lineup-only: always list view; mobile: always list view; timetable: honour viewMode */}
      {visibleLineup.length > 0 && ((isLineupOnly || viewMode === 'list' || isMobile)
        ? <ListView
            dayLineup={visibleLineup}
            myArtists={myArtists}
            fa={fa}
            ratings={ratings}
            onRate={onRate}
            groupPeople={friends.length > 0 ? allParticipants : null}
          />
        : <GridView
            dayLineup={visibleLineup}
            stages={fest.stages}
            myArtists={myArtists}
            fa={fa}
          />
      )}

      {visibleUndated.length > 0 && (
        <section aria-labelledby="fp-undated" style={{ marginTop: 22 }}>
          <h2 id="fp-undated" style={{
            margin: '0 0 10px', fontFamily: T.body, fontSize: 11, fontWeight: 800,
            letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--fp-text-dim)',
          }}>Day not announced yet</h2>
          <ListView
            dayLineup={visibleUndated}
            myArtists={myArtists}
            fa={fa}
            ratings={ratings}
            onRate={onRate}
            groupPeople={friends.length > 0 ? allParticipants : null}
          />
        </section>
      )}

      {dayMatched.length > 0 && (
        <p style={{
          fontSize: 11, color: 'var(--fp-text-mute)', marginTop: 16,
          animation: 'fp-fadeIn 0.5s ease 0.3s both',
        }}>
          ★ Click stars on your picks to rate acts after the festival.
        </p>
      )}
    </>
  )
}
