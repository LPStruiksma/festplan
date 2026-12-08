// Pure, read-only deployment comparison. Caller supplies trusted host observations;
// an absent or malformed observation is UNKNOWN, never evidence of deployed parity.
const SHA = /^[a-f0-9]{40}$/i
const dateMs = value => {
  const ms = Date.parse(value ?? '')
  return Number.isFinite(ms) ? ms : null
}
const iso = value => {
  const ms = dateMs(value)
  return ms === null ? null : new Date(ms).toISOString()
}

export function evaluateDeployment({ main, production, now = Date.now(), owner = 'festplan-deploy-operator', productionError = null }) {
  const mainSha = SHA.test(main?.sha ?? '') ? main.sha.toLowerCase() : null
  const productionSha = SHA.test(production?.sha ?? '') ? production.sha.toLowerCase() : null
  const deployedAt = iso(production?.deployedAt)
  const committedAt = iso(main?.committedAt)
  const parity = !mainSha || !productionSha ? 'UNKNOWN' : mainSha === productionSha ? 'MATCH' : 'DIFFERENT'
  const nowMs = typeof now === 'number' && Number.isFinite(now) ? now : dateMs(now)
  const deployedMs = deployedAt === null ? null : Date.parse(deployedAt)
  const committedMs = committedAt === null ? null : Date.parse(committedAt)
  // A different live SHA and elapsed time since the last observed READY promotion
  // prove stale production only after valid chronology. A main commit may predate
  // the latest production promotion without implying that parity was restored.
  const provableLag = parity === 'DIFFERENT' &&
    deployedMs !== null && committedMs !== null && nowMs !== null &&
    committedMs <= nowMs && deployedMs <= nowMs &&
    nowMs - deployedMs > 2 * 60 * 60 * 1000
  return {
    parity,
    mainSha,
    productionSha,
    lastLiveProgressAt: deployedAt,
    committedAt,
    checkedAt: nowMs === null ? null : new Date(nowMs).toISOString(),
    lagAlert: Boolean(provableLag),
    route: provableLag ? 'next:strategy' : null,
    priority: provableLag ? 'priority:max' : null,
    owner: provableLag ? owner : null,
    reason: productionError ?? (!mainSha ? 'Main SHA unavailable' : !productionSha ? 'Production SHA unavailable or invalid' : null),
  }
}
