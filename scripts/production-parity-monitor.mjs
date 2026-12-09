// Pure monitor decisions. The runner persists observations and delivers alerts.
const SHA = /^[a-f0-9]{40}$/i
const timestamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value)) return null
  const n = Date.parse(value)
  return Number.isFinite(n) ? new Date(n).toISOString() : null
}
export function ledgerFromObservation(r) {
  return {
    type: 'festplan-production-parity-ledger',
    parity: ['MATCH', 'DIFFERENT', 'UNKNOWN'].includes(r?.parity) ? r.parity : 'UNKNOWN',
    mainSha: SHA.test(r?.mainSha ?? '') ? r.mainSha.toLowerCase() : null,
    productionSha: SHA.test(r?.productionSha ?? '') ? r.productionSha.toLowerCase() : null,
    checkedAt: timestamp(r?.checkedAt),
    lastLiveProgressAt: timestamp(r?.lastLiveProgressAt),
    reason: r?.reason ?? null,
  }
}
export function planMonitorAction(report, previousFingerprint = null) {
  const row = ledgerFromObservation(report)
  if (row.parity === 'UNKNOWN' || !row.checkedAt ||
    (report?.lagAlert && (row.parity !== 'DIFFERENT' ||
      report.route !== 'next:strategy' || report.priority !== 'priority:max' || !report.owner))) {
    return { action: 'unknown', reason: report?.reason ?? 'Incomplete or inconsistent parity observation' }
  }
  if (!report.lagAlert) return { action: row.parity === 'MATCH' ? 'clear' : 'observe' }
  const fingerprint = [row.mainSha, row.productionSha, row.lastLiveProgressAt].join(':')
  return {
    action: fingerprint === previousFingerprint ? 'unchanged' : 'alert',
    fingerprint, owner: report.owner,
    labels: ['priority:max', 'next:strategy'],
  }
}
