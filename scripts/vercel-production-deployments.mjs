// Find an explicitly aliased READY deployment without a bounded search window.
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
