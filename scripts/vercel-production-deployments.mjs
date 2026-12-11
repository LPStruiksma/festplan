// Legacy list helper retained for existing regression fixtures; production uses resolveProductionAlias.
// Vercel v6 deployments pagination.next is the cursor for the next older page.
export async function findLiveDeployment({ host, list }) {
  const normalizedHost = host.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase()
  const matchesHost = d => (Array.isArray(d.alias) ? d.alias : []).some(a =>
    typeof a === 'string' && a.toLowerCase() === normalizedHost)
  const seen = new Set()
  let cursor
  let latest = null
  for (;;) {
    const page = await list(cursor)
    if (!Array.isArray(page?.deployments)) throw new Error('Vercel deployment listing missing deployments array')
    for (const deployment of page.deployments) {
      if (deployment.state !== 'READY' || !matchesHost(deployment)) continue
      if (!latest || (deployment.ready ?? deployment.created ?? 0) > (latest.ready ?? latest.created ?? 0)) latest = deployment
    }
    const next = page.pagination?.next
    if (next === null || next === undefined) {
      if (!page.pagination || !Object.hasOwn(page.pagination, 'next')) {
        throw new Error('Vercel deployment listing missing pagination.next; cannot prove exhaustion')
      }
      return latest
    }
    if (typeof next !== 'number' && typeof next !== 'string') throw new Error('Invalid Vercel pagination.next cursor')
    if (seen.has(String(next)) || String(next) === String(cursor)) throw new Error('Vercel deployment pagination cursor repeated')
    seen.add(String(next))
    cursor = next
  }
}

// Vercel's deployment-list summaries need not include aliases. Resolve the
// configured production hostname itself; never infer production from recency.
export async function resolveProductionAlias({ host, projectId, lookup, read }) {
  const normalizedHost = host.replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase()
  if (!projectId || typeof projectId !== 'string') {
    throw new Error('Production alias lookup missing configured Vercel project ID')
  }
  let alias
  try {
    alias = await lookup(normalizedHost)
  } catch (error) {
    if (error?.status === 404) {
      throw new Error(`Production alias ${normalizedHost} not found: ${error.message}`, { cause: error })
    }
    throw error
  }
  if (!alias || typeof alias.deploymentId !== 'string' || !alias.deploymentId) {
    throw new Error(`Production alias ${normalizedHost} missing deploymentId: ${JSON.stringify(alias)}`)
  }
  if (alias.projectId !== projectId) {
    throw new Error(`Production alias ${normalizedHost} project ID mismatch: expected ${projectId}, received ${alias.projectId}`)
  }
  const deployment = await read(alias.deploymentId)
  if ((deployment?.uid ?? deployment?.id) !== alias.deploymentId) {
    throw new Error(`Production alias ${normalizedHost} deployment ID mismatch: expected ${alias.deploymentId}, received ${deployment?.uid ?? deployment?.id}`)
  }
  if (deployment.projectId !== projectId) {
    throw new Error(`Production alias ${normalizedHost} deployment project ID mismatch: expected ${projectId}, received ${deployment.projectId}`)
  }
  const state = deployment.readyState ?? deployment.state
  if (state !== 'READY') {
    throw new Error(`Production alias ${normalizedHost} deployment not READY: ${state}`)
  }
  return deployment
}
