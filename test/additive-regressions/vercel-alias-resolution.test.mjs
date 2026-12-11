import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { resolveProductionAlias } from '../../scripts/vercel-production-deployments.mjs'

const projectId = 'prj_expected'

describe('production host alias lookup', () => {
  it('resolves a configured host even when v6 listing entries have no alias array', async () => {
    const calls = []
    const result = await resolveProductionAlias({
      host: 'https://FESTPLAN.example.com/',
      projectId,
      lookup: async host => {
        calls.push(host)
        return { alias: 'festplan.example.com', projectId, deploymentId: 'dpl-live' }
      },
      read: async id => {
        calls.push(id)
        return { uid: 'dpl-live', projectId, readyState: 'READY', ready: 1733700000000,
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
      projectId,
      lookup: async () => { const error = new Error('HTTP 404 Not Found'); error.status = 404; throw error },
      read: async () => { throw new Error('must not fetch deployment after 404') },
    }), /Production alias wrong\.example\.com not found: HTTP 404 Not Found/)
  })

  it('rejects a host lookup without a deployment id instead of guessing', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ alias: 'festplan.example.com', projectId }),
      read: async () => { throw new Error('must not read') },
    }), /missing deploymentId/)
  })

  it('rejects an alias whose deployment is not READY', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ deploymentId: 'dpl-building', projectId }),
      read: async () => ({ uid: 'dpl-building', projectId, readyState: 'BUILDING' }),
    }), /not READY.*BUILDING/)
  })

  it('does not silently use a different deployment when the alias points elsewhere', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ deploymentId: 'dpl-live', projectId }),
      read: async () => ({ uid: 'dpl-other', projectId, readyState: 'READY' }),
    }), /ID mismatch/)
  })

  it('rejects an alias bound to another Vercel project before reading a deployment', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ deploymentId: 'dpl-other', projectId: 'prj_other' }),
      read: async () => { throw new Error('must not read a foreign project deployment') },
    }), /project ID mismatch: expected prj_expected, received prj_other/)
  })

  it('rejects a READY deployment whose project differs from the alias project', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ deploymentId: 'dpl-live', projectId }),
      read: async () => ({ uid: 'dpl-live', projectId: 'prj_other', readyState: 'READY' }),
    }), /deployment project ID mismatch: expected prj_expected, received prj_other/)
  })

  it('rejects missing project identity instead of trusting an unverified alias', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ deploymentId: 'dpl-live' }),
      read: async () => { throw new Error('must not read unverified project') },
    }), /project ID mismatch: expected prj_expected, received undefined/)
  })

  it('rejects missing deployment project identity instead of trusting READY alone', async () => {
    await assert.rejects(() => resolveProductionAlias({
      host: 'festplan.example.com',
      projectId,
      lookup: async () => ({ deploymentId: 'dpl-live', projectId }),
      read: async () => ({ uid: 'dpl-live', readyState: 'READY' }),
    }), /deployment project ID mismatch: expected prj_expected, received undefined/)
  })
})
