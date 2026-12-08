import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { planMonitorAction, ledgerFromObservation } from '../../scripts/production-parity-monitor.mjs'

const now = '2026-12-09T00:00:00.000Z'
const mainSha = 'a'.repeat(40)
const liveSha = 'b'.repeat(40)
const report = (parity, lagAlert = false) => ({
  type: 'festplan-production-parity', parity, lagAlert,
  mainSha, productionSha: parity === 'MATCH' ? mainSha : liveSha,
  checkedAt: now, lastLiveProgressAt: '2026-12-08T20:00:00.000Z',
  route: lagAlert ? 'next:strategy' : null,
  owner: lagAlert ? 'festplan-deploy-operator' : null,
  priority: lagAlert ? 'priority:max' : null,
})

describe('production monitor alert handling', () => {
  it('records an evidenced live progress timestamp on MATCH without paging', () => {
    const row = ledgerFromObservation(report('MATCH'))
    assert.equal(row.lastLiveProgressAt, '2026-12-08T20:00:00.000Z')
    assert.equal(planMonitorAction(report('MATCH'), null).action, 'clear')
  })
  it('routes proven >2 h divergence once and names the operator', () => {
    const result = planMonitorAction(report('DIFFERENT', true), null)
    assert.equal(result.action, 'alert')
    assert.equal(result.labels.includes('next:strategy'), true)
    assert.equal(result.labels.includes('priority:max'), true)
    assert.equal(result.owner, 'festplan-deploy-operator')
    const again = planMonitorAction(report('DIFFERENT', true), result.fingerprint)
    assert.equal(again.action, 'unchanged')
  })
  it('does not silently clear an existing alert on UNKNOWN', () => {
    const result = planMonitorAction({ ...report('UNKNOWN'), reason: 'Vercel HTTP 503' }, 'previous')
    assert.equal(result.action, 'unknown')
    assert.equal(result.reason, 'Vercel HTTP 503')
  })
  it('rejects spoofed alert flags and ill-formed timestamps', () => {
    assert.equal(planMonitorAction({ ...report('MATCH'), lagAlert: true }, null).action, 'unknown')
    assert.equal(ledgerFromObservation({ ...report('DIFFERENT'), lastLiveProgressAt: 'not-a-time' }).lastLiveProgressAt, null)
  })
  it('does not alert for unconfirmed DIFFERENT', () => {
    assert.equal(planMonitorAction(report('DIFFERENT'), null).action, 'observe')
  })
})
