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
  const nowMs = typeof now === 'number' ? now : dateMs(now)
  // Evidence of lag means the newer main commit predates our window, and
  // production's observed promotion is older than that commit.
  const provableLag = parity === 'DIFFERENT' && committedAt && deployedAt &&
    nowMs !== null && nowMs - Date.parse(committedAt) > 2 * 60 * 60 * 1000 &&
    Date.parse(deployedAt) < Date.parse(committedAt)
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
