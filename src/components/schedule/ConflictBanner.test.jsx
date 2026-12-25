// @vitest-environment jsdom
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom'
import ConflictBanner from './ConflictBanner'

// ── Fixtures ──────────────────────────────────────────────────────────────────

const FEST = {
  days: ['Fri Apr 10', 'Sat Apr 11', 'Sun Apr 12'],
}

/**
 * Build a conflict object that matches the shape SchedulePage produces:
 *   { key, a: slot, b: slot }
 * where key = [artistA, artistB].sort().join('|||')
 */
function makeConflict(artistA, slotA, artistB, slotB) {
  const key = [artistA, artistB].sort().join('|||')
  return {
    key,
    a: { performanceId: `set of ${artistA}`, artist: artistA, stage: slotA.stage, start: slotA.start, end: slotA.end, day: slotA.day ?? 0 },
    b: { performanceId: `set of ${artistB}`, artist: artistB, stage: slotB.stage, start: slotB.start, end: slotB.end, day: slotB.day ?? 0 },
  }
}

// A pair of genuinely overlapping Friday slots
const C1 = makeConflict(
  'Radiohead',  { stage: 'Pyramid Stage', start: '21:00', end: '22:30', day: 0 },
  'Bicep',      { stage: 'Other Stage',   start: '21:30', end: '23:00', day: 0 },
)

// A second conflict on Saturday
const C2 = makeConflict(
  'The xx',     { stage: 'Main Stage',    start: '20:00', end: '21:30', day: 1 },
  'FKA twigs',  { stage: 'West Holts',    start: '20:30', end: '22:00', day: 1 },
)

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('ConflictBanner', () => {

  // ── Empty state ─────────────────────────────────────────────────────────────

  test('renders nothing when the conflicts array is empty', () => {
    const { container } = render(
      <ConflictBanner conflicts={[]} fest={FEST} fa="#c8f400" onResolve={() => {}} />
    )
    expect(container.firstChild).toBeNull()
  })

  // ── Single conflict ─────────────────────────────────────────────────────────

  test('shows both artist names for a single conflict', () => {
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={() => {}} />)

    // Each artist name appears in two places (description <strong> + button label).
    // Use getAllByText to allow multiple matches.
    expect(screen.getAllByText('Radiohead').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Bicep').length).toBeGreaterThan(0)
  })

  test('displays start, end and stage for each option button', () => {
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={() => {}} />)

    // The component renders "{start}–{end} · {stage}" inside each button
    expect(screen.getByText(/21:00.+22:30.+Pyramid Stage/)).toBeInTheDocument()
    expect(screen.getByText(/21:30.+23:00.+Other Stage/)).toBeInTheDocument()
  })

  test('shows the correct day label in the prompt text', () => {
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={() => {}} />)

    // "overlap on Fri Apr 10" — day index 0 → FEST.days[0]
    expect(screen.getByText(/overlap on Fri Apr 10/)).toBeInTheDocument()
  })

  // ── Click → onResolve ───────────────────────────────────────────────────────

  test('clicking the first option calls onResolve with (conflictKey, performanceId)', () => {
    const onResolve = vi.fn()
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={onResolve} />)

    // Use getByRole so we target the button directly even though the artist name
    // also appears in the description text above the buttons.
    fireEvent.click(screen.getByRole('button', { name: /^Choose Radiohead instead of Bicep/ }))

    expect(onResolve).toHaveBeenCalledTimes(1)
    expect(onResolve).toHaveBeenCalledWith(C1.key, 'set of Radiohead')
  })

  test('clicking the second option calls onResolve with that performance instead', () => {
    const onResolve = vi.fn()
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={onResolve} />)

    fireEvent.click(screen.getByRole('button', { name: /^Choose Bicep instead of Radiohead/ }))

    expect(onResolve).toHaveBeenCalledWith(C1.key, 'set of Bicep')
  })

  test('onResolve is not called before any button is clicked', () => {
    const onResolve = vi.fn()
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={onResolve} />)

    expect(onResolve).not.toHaveBeenCalled()
  })

  // ── Multiple conflicts ──────────────────────────────────────────────────────

  test('renders a card for each conflict when there are two', () => {
    render(<ConflictBanner conflicts={[C1, C2]} fest={FEST} fa="#c8f400" onResolve={() => {}} />)

    expect(screen.getAllByText('Radiohead').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Bicep').length).toBeGreaterThan(0)
    expect(screen.getAllByText('The xx').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FKA twigs').length).toBeGreaterThan(0)
  })

  test('shows the count in the section heading', () => {
    render(<ConflictBanner conflicts={[C1, C2]} fest={FEST} fa="#c8f400" onResolve={() => {}} />)

    expect(screen.getByText(/2 Scheduling Conflicts/)).toBeInTheDocument()
  })

  test('uses the singular label for exactly one conflict', () => {
    render(<ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={() => {}} />)

    // The heading text "1 Scheduling Conflict" is split across sibling text nodes,
    // so we check it via the container's text content instead of a single-element query.
    // We verify the plural 's' is absent and the singular label is present.
    expect(screen.queryByText(/Scheduling Conflicts/)).not.toBeInTheDocument()
    expect(screen.getByText(/Scheduling Conflict/)).toBeInTheDocument()
  })

  // ── Resolving one of two conflicts ─────────────────────────────────────────
  //
  // The parent (SchedulePage) filters `unresolvedConflicts` before passing
  // them down.  We simulate that by rerendering with the resolved conflict
  // removed from the array.

  test('removing a resolved conflict from the array unmounts only its card', () => {
    const { rerender } = render(
      <ConflictBanner conflicts={[C1, C2]} fest={FEST} fa="#c8f400" onResolve={() => {}} />
    )

    // Both cards are initially present (artist names appear in description + buttons)
    expect(screen.getAllByText('Radiohead').length).toBeGreaterThan(0)
    expect(screen.getAllByText('The xx').length).toBeGreaterThan(0)

    // Parent resolves C1 → passes only C2
    rerender(
      <ConflictBanner conflicts={[C2]} fest={FEST} fa="#c8f400" onResolve={() => {}} />
    )

    expect(screen.queryByText('Radiohead')).not.toBeInTheDocument()
    expect(screen.queryByText('Bicep')).not.toBeInTheDocument()
    // C2 is still rendered
    expect(screen.getAllByText('The xx').length).toBeGreaterThan(0)
    expect(screen.getAllByText('FKA twigs').length).toBeGreaterThan(0)
  })

  test('resolving the last conflict collapses the banner entirely', () => {
    const { rerender, container } = render(
      <ConflictBanner conflicts={[C1]} fest={FEST} fa="#c8f400" onResolve={() => {}} />
    )

    expect(container.firstChild).not.toBeNull()

    rerender(
      <ConflictBanner conflicts={[]} fest={FEST} fa="#c8f400" onResolve={() => {}} />
    )

    expect(container.firstChild).toBeNull()
  })

  // ── Dropped picks: "pick again?" ───────────────────────────────────────────
  //
  // A pick whose winner lost another clash leaves its slot empty. The parent
  // passes those as droppedPicks: [{ conflict, picked, other }].

  const DROPPED = { conflict: C1, picked: C1.a, other: C1.b }

  test('shows a pick-again prompt for a dropped pick even with no open conflicts', () => {
    render(<ConflictBanner conflicts={[]} droppedPicks={[DROPPED]} fest={FEST} onResolve={() => {}} onDismissDropped={() => {}} />)

    expect(screen.getByText(/Pick again\?/)).toBeInTheDocument()
    expect(screen.getByText(/Radiohead lost another clash/)).toBeInTheDocument()
    expect(screen.queryByText(/Scheduling Conflict/)).not.toBeInTheDocument()
  })

  test('choosing the other artist re-resolves that clash', () => {
    const onResolve = vi.fn()
    render(<ConflictBanner conflicts={[]} droppedPicks={[DROPPED]} fest={FEST} onResolve={onResolve} onDismissDropped={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: /See Bicep instead/ }))

    expect(onResolve).toHaveBeenCalledWith(C1.key, 'set of Bicep')
  })

  test('"Leave it" dismisses the prompt without changing the pick', () => {
    const onResolve = vi.fn()
    const onDismissDropped = vi.fn()
    render(<ConflictBanner conflicts={[]} droppedPicks={[DROPPED]} fest={FEST} onResolve={onResolve} onDismissDropped={onDismissDropped} />)

    fireEvent.click(screen.getByRole('button', { name: /Leave it/ }))

    expect(onDismissDropped).toHaveBeenCalledWith(C1.key)
    expect(onResolve).not.toHaveBeenCalled()
  })

  test('open conflicts and dropped picks render together', () => {
    render(<ConflictBanner conflicts={[C2]} droppedPicks={[DROPPED]} fest={FEST} onResolve={() => {}} onDismissDropped={() => {}} />)

    expect(screen.getByText(/1 Scheduling Conflict/)).toBeInTheDocument()
    expect(screen.getByText(/Pick again\?/)).toBeInTheDocument()
  })

  // ── Accessible decisions: explicit choices, context and native keyboard use ──

  test('labels each conflict group and both choices with their actual day, time and stage', () => {
    render(<ConflictBanner conflicts={[C1, C2]} fest={FEST} onResolve={() => {}} />)

    expect(screen.getByRole('group', { name: /Scheduling conflict: Radiohead and Bicep on Fri Apr 10/ })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: /Scheduling conflict: The xx and FKA twigs on Sat Apr 11/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Choose Radiohead instead of Bicep, Fri Apr 10, 21:00–22:30, Pyramid Stage/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Choose Bicep instead of Radiohead, Fri Apr 10, 21:30–23:00, Other Stage/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Choose The xx instead of FKA twigs, Sat Apr 11, 20:00–21:30, Main Stage/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Choose FKA twigs instead of The xx, Sat Apr 11, 20:30–22:00, West Holts/ })).toBeInTheDocument()
  })

  test('native choice buttons can be focused and keyboard-activated independently', () => {
    const onResolve = vi.fn()
    render(<ConflictBanner conflicts={[C1, C2]} fest={FEST} onResolve={onResolve} />)

    const first = screen.getByRole('button', { name: /Choose Bicep instead of Radiohead/ })
    const second = screen.getByRole('button', { name: /Choose FKA twigs instead of The xx/ })
    for (const [button, key] of [[first, 'Enter'], [second, ' ']]) {
      button.focus()
      expect(button).toHaveFocus()
      fireEvent.keyDown(button, { key })
      fireEvent.keyUp(button, { key })
      // jsdom does not synthesize the native button click following a key press.
      fireEvent.click(button)
    }
    expect(onResolve).toHaveBeenNthCalledWith(1, C1.key, 'set of Bicep')
    expect(onResolve).toHaveBeenNthCalledWith(2, C2.key, 'set of FKA twigs')
    expect(onResolve).toHaveBeenCalledTimes(2)
  })

  test('dropped pick recovery and dismissal retain distinct keyboard-operable actions', () => {
    const onResolve = vi.fn()
    const onDismissDropped = vi.fn()
    render(<ConflictBanner conflicts={[]} droppedPicks={[DROPPED]} fest={FEST}
      onResolve={onResolve} onDismissDropped={onDismissDropped} />)

    expect(screen.getByRole('group', { name: /Pick again for Radiohead/ })).toBeInTheDocument()
    const recover = screen.getByRole('button', { name: /See Bicep instead of Radiohead/ })
    const dismiss = screen.getByRole('button', { name: /Leave it.*Radiohead/ })
    for (const [button, key] of [[recover, 'Enter'], [dismiss, ' ']]) {
      button.focus()
      expect(button).toHaveFocus()
      fireEvent.keyDown(button, { key })
      fireEvent.keyUp(button, { key })
      // Simulate the browser-generated click on native keyboard activation.
      fireEvent.click(button)
    }
    expect(onResolve).toHaveBeenCalledTimes(1)
    expect(onResolve).toHaveBeenCalledWith(C1.key, 'set of Bicep')
    expect(onDismissDropped).toHaveBeenCalledTimes(1)
    expect(onDismissDropped).toHaveBeenCalledWith(C1.key)
  })

  test('missing day and stage information is omitted rather than fabricated', () => {
    const partial = {
      key: 'Partial|||Unknown',
      a: { artist: 'Partial', start: '19:00' },
      b: { artist: 'Unknown', end: '20:00', stage: '' },
    }
    const { container } = render(<ConflictBanner conflicts={[partial]}
      droppedPicks={[{ conflict: partial, picked: partial.a, other: partial.b }]}
      fest={{ days: [] }} onResolve={() => {}} onDismissDropped={() => {}} />)

    expect(screen.getByRole('group', { name: 'Scheduling conflict: Partial and Unknown' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose Partial instead of Unknown, Starts 19:00' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose Unknown instead of Partial, Ends 20:00' })).toBeInTheDocument()
    expect(screen.getByText(/Partial lost another clash, leaving this slot empty/)).toBeInTheDocument()
    expect(container).not.toHaveTextContent(/undefined|null|Invalid Date|NaN/)
    expect(container).not.toHaveTextContent(/on\s+\./)
  })

  test('a missing festival day list does not prevent rendering real slot details', () => {
    const { container } = render(
      <ConflictBanner conflicts={[C1]} fest={{}} onResolve={() => {}} />
    )
    expect(screen.getByRole('button', { name: 'Choose Radiohead instead of Bicep, 21:00–22:30, Pyramid Stage' })).toBeInTheDocument()
    expect(container).not.toHaveTextContent('undefined')
  })


  // ── What an answer covers (festplan#7) ──────────────────────────────────────

  test('says which day the choice counts for when an artist plays again', () => {
    const { rerender } = render(<ConflictBanner conflicts={[{ ...C1, dayOnly: true }]} fest={FEST} onResolve={() => {}} />)
    expect(screen.getByText(/This choice counts for Fri Apr 10 only/)).toBeInTheDocument()
    rerender(<ConflictBanner conflicts={[C1]} fest={FEST} onResolve={() => {}} />)
    expect(screen.queryByText(/This choice counts for/)).not.toBeInTheDocument()
  })

  test('an answer without a day is shown as a hint and still asked', () => {
    render(<ConflictBanner conflicts={[{ ...C1, earlierPick: 'Bicep' }]} fest={FEST} onResolve={() => {}} />)
    expect(screen.getByText(/before, but that answer did not say for which set/)).toHaveTextContent('You chose Bicep before')
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })
})
