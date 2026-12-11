import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { resolveProductionAlias } from '../../scripts/vercel-production-deployments.mjs'

describe('production host alias lookup', () => {
  it('resolves a configured host even when v6 listing entries have no alias array', async () => {
    const calls = []
    const result = await resolveProductionAlias({
      host: 'https://FESTPLAN.example.com/',
      lookup: async host => {
        calls.push(host)
        return { alias: 'festplan.example.com', deploymentId: 'dpl-live' }
      },
      read: async id => {
        calls.push(id)
        return { uid: 'dpl-live', readyState: 'READY', ready: 1733700000000,
          gitSource: { sha: 'a'.repeat(40) } }
      },
    })
    assert.deepEqual(calls, ['festplan.example.com', 'dpl-live'])
    assert.equal(result.uid, 'dpl-live')
    assert.equal(result.readyState, 'READY')
  })

  it('preserves a missing alias as a distinct actionable error', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'wrong.example.com',
      lookup: async () => { const error = new Error('HTTP 404 Not Found'); error.status = 404; throw error },
      read: async () => { throw new Error('must not fetch deployment after 404') },
    }), /Production alias wrong\.example\.com not found: HTTP 404 Not Found/)
  })

  it('rejects a host lookup without a deployment id instead of guessing', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      lookup: async () => ({ alias: 'festplan.example.com' }),
      read: async () => { throw new Error('must not read') },
    }), /missing deploymentId/)
  })

  it('rejects an alias whose deployment is not READY', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      lookup: async () => ({ deploymentId: 'dpl-building' }),
      read: async () => ({ uid: 'dpl-building', readyState: 'BUILDING' }),
    }), /not READY.*BUILDING/)
  })

  it('does not silently use a different deployment when the alias points elsewhere', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      lookup: async () => ({ deploymentId: 'dpl-live' }),
      read: async () => ({ uid: 'dpl-other', readyState: 'READY' }),
    }), /ID mismatch/)
  })
})
