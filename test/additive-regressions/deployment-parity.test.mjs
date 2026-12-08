import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { evaluateDeployment } from '../../scripts/deployment-parity.mjs'
import { findLiveDeployment } from '../../scripts/vercel-production-deployments.mjs'

const now = Date.parse('2026-12-08T22:00:00Z')
const main = { sha: 'a'.repeat(40), committedAt: '2026-12-08T18:00:00Z' }
const live = { sha: 'b'.repeat(40), deployedAt: '2026-12-08T17:00:00Z' }

describe('production deployment parity', () => {
  it('reports MATCH only for matching full SHAs', () => {
    const r = evaluateDeployment({ main, production: { ...live, sha: main.sha }, now })
    assert.equal(r.parity, 'MATCH')
    assert.equal(r.lagAlert, false)
  })
  it('reports DIFFERENT and alarms a confirmed >2h lag with a named route', () => {
    const r = evaluateDeployment({ main, production: live, now, owner: 'festplan-deploy-operator' })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, true)
    assert.equal(r.route, 'next:strategy')
    assert.equal(r.owner, 'festplan-deploy-operator')
    assert.equal(r.priority, 'priority:max')
  })
  it('does not reset a stale live promotion clock when main has a recent commit', () => {
    const r = evaluateDeployment({ main: { ...main, committedAt: '2026-12-08T21:30:00Z' }, production: live, now })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, true)
    assert.equal(r.lastLiveProgressAt, '2026-12-08T17:00:00.000Z')
  })
  it('keeps UNKNOWN distinct when production evidence is unavailable', () => {
    const r = evaluateDeployment({ main, production: null, now, productionError: 'HTTP 503 from deployment API' })
    assert.equal(r.parity, 'UNKNOWN')
    assert.equal(r.reason, 'HTTP 503 from deployment API')
    assert.equal(r.lagAlert, false)
  })
  it('never promotes an invalid SHA into proof', () => {
    const r = evaluateDeployment({ main, production: { sha: 'unknown', deployedAt: live.deployedAt }, now })
    assert.equal(r.parity, 'UNKNOWN')
  })
  it('records last progress from a verified deployment event', () => {
    const r = evaluateDeployment({ main, production: live, now })
    assert.equal(r.lastLiveProgressAt, '2026-12-08T17:00:00.000Z')
  })
  it('does not alarm without deployment chronology, even with old main', () => {
    const r = evaluateDeployment({ main, production: { sha: live.sha }, now })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, false)
  })
  it('alarms after two hours of stalled live progress even when production READY is newer than main', () => {
    const r = evaluateDeployment({
      main: { ...main, committedAt: '2026-12-08T10:00:00Z' },
      production: { ...live, deployedAt: '2026-12-08T11:00:00Z' },
      now: '2026-12-08T13:15:00Z',
    })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, true)
    assert.equal(r.lastLiveProgressAt, '2026-12-08T11:00:00.000Z')
  })
  it('does not alarm a recent live promotion even if main is old', () => {
    const r = evaluateDeployment({
      main,
      production: { ...live, deployedAt: '2026-12-08T21:00:00Z' },
      now,
    })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, false)
  })
  it('does not alarm when an older main commit follows a newer live deployment', () => {
    const r = evaluateDeployment({
      main,
      production: { ...live, deployedAt: '2026-12-08T19:00:00Z' },
      now,
    })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, true)
  })
  it('uses the trusted current observation time rather than the event SHA', () => {
    const r = evaluateDeployment({ main, production: live, now: 'invalid' })
    assert.equal(r.parity, 'DIFFERENT')
    assert.equal(r.lagAlert, false)
    assert.equal(r.checkedAt, null)
  })
})

describe('production deployment host discovery', () => {
  it('paginates past 30 unrelated deployments to the actual live host', async () => {
    let calls = 0
    const observed = await findLiveDeployment({
      host: 'festplan.example.com',
      list: async cursor => {
        calls++
        if (!cursor) return { deployments: Array.from({ length: 30 }, (_, i) => ({ uid: `other-${i}`, alias: ['other.example.com'], state: 'READY' })), pagination: { next: 1234 } }
        assert.equal(cursor, 1234)
        return { deployments: [{ uid: 'actual', alias: ['festplan.example.com'], state: 'READY', ready: 100 }], pagination: { next: null } }
      },
    })
    assert.equal(observed.uid, 'actual')
    assert.equal(calls, 2)
  })
  it('rejects repeated pagination cursors instead of silently reporting no live deployment', async () => {
    await assert.rejects(() => findLiveDeployment({
      host: 'festplan.example.com',
      list: async () => ({ deployments: [{ uid: 'other', alias: ['elsewhere.example.com'], state: 'READY' }], pagination: { next: 4 } }),
    }), /pagination cursor repeated/)
  })
  it('returns null only after the listing is exhausted', async () => {
    const observed = await findLiveDeployment({
      host: 'festplan.example.com',
      list: async () => ({ deployments: [{ uid: 'other', alias: ['elsewhere.example.com'], state: 'READY' }], pagination: { next: null } }),
    })
    assert.equal(observed, null)
  })
})
