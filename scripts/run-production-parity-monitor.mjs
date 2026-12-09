import { spawnSync } from 'node:child_process'
import { planMonitorAction, ledgerFromObservation } from './production-parity-monitor.mjs'

const repo = 'LPStruiksma/festplan'
const issueNumber = 1
const githubToken = process.env.GITHUB_TOKEN
const operator = process.env.FESTPLAN_DEPLOY_OPERATOR ?? 'festplan-deploy-operator'
const journalHeader = '<!-- festplan-production-parity-ledger -->'
const errorText = error => error?.stack ?? String(error)

async function github(path, method = 'GET', body) {
  const response = await fetch('https://api.github.com' + path, {
    method,
    headers: {
      authorization: `Bearer ${githubToken}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  })
  const raw = await response.text()
  if (!response.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${response.status} ${response.statusText}\n${raw}`)
  return raw ? JSON.parse(raw) : null
}
function parseLedger(body) {
  if (!body?.startsWith(journalHeader)) return null
  const rest = body.slice(journalHeader.length).trim()
  try { return JSON.parse(rest) } catch { return null }
}
async function loadJournal() {
  const comments = []
  for (let page = 1; ; page++) {
    const batch = await github(`/repos/${repo}/issues/${issueNumber}/comments?per_page=100&page=${page}`)
    comments.push(...batch)
    if (batch.length < 100) break
  }
  return comments.filter(c => c.body?.startsWith(journalHeader)).at(-1) ?? null
}
async function writeJournal(comment, payload) {
  const body = `${journalHeader}\n${JSON.stringify(payload, null, 2)}`
  if (comment) {
    await github(`/repos/${repo}/issues/comments/${comment.id}`, 'PATCH', { body })
  } else {
    await github(`/repos/${repo}/issues/${issueNumber}/comments`, 'POST', { body })
  }
}
async function addComment(message) {
  await github(`/repos/${repo}/issues/${issueNumber}/comments`, 'POST', { body: message })
}
async function setLabels(names) {
  await github(`/repos/${repo}/issues/${issueNumber}/labels`, 'POST', { labels: names })
}
async function main() {
  if (!githubToken) throw new Error('Missing GITHUB_TOKEN (GitHub issue write permission required for monitor installation)')
  const child = spawnSync(process.execPath, ['scripts/check-production-parity.mjs'], {
    env: process.env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  })
  if (child.error) throw child.error
  if (child.signal) throw new Error(`Observer terminated by signal ${child.signal}: ${child.stderr}`)
  const lines = child.stdout.trim().split('\n')
  let record
  try { record = JSON.parse(lines.at(-1)) }
  catch { throw new Error(`Observer did not emit JSON (exit ${child.status}):\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`) }
  if (![0, 2, 3].includes(child.status)) throw new Error(`Observer failed (exit ${child.status}):\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`)
  if (record.type !== 'festplan-production-parity') throw new Error(`Unexpected observer record type: ${record.type}`)
  if (child.status === 3 && !record.lagAlert || child.status === 2 && record.parity !== 'UNKNOWN' ||
      child.status === 0 && (record.parity === 'UNKNOWN' || record.lagAlert)) {
    throw new Error(`Observer exit/status disagreement: exit ${child.status}; ${JSON.stringify(record)}`)
  }
  const journal = await loadJournal()
  const prior = parseLedger(journal?.body) ?? {}
  const decision = planMonitorAction(record, prior.activeFingerprint)
  const next = {
    ...ledgerFromObservation(record),
    operator,
    activeFingerprint: prior.activeFingerprint ?? null,
    lastAlertAt: prior.lastAlertAt ?? null,
  }
  // An UNKNOWN observation must not overwrite previously evidenced live progress.
  if (!next.lastLiveProgressAt) next.lastLiveProgressAt = prior.lastLiveProgressAt ?? null
  if (decision.action === 'alert') {
    // At-least-once delivery: issue comment before checkpoint, so a failed checkpoint can retry.
    await setLabels(decision.labels)
    await addComment(`Production parity lag >2 h confirmed.\nOwner: ${operator}\nRoute: next:strategy\nMain: ${record.mainSha}\nProduction: ${record.productionSha}\nLast live progress: ${record.lastLiveProgressAt}\nChecked: ${record.checkedAt}\nEvidence: read-only FestPlan Vercel production-alias observer; no promotion performed.\nFollow-up: https://github.com/${repo}/issues/${issueNumber}`)
    next.activeFingerprint = decision.fingerprint
    next.lastAlertAt = record.checkedAt
  } else if (decision.action === 'clear') {
    next.activeFingerprint = null
  }
  await writeJournal(journal, next)
  // UNKNOWN is separately recorded and never treated as success.
  if (decision.action === 'unknown') process.exitCode = 2
  console.log(JSON.stringify({ type: 'festplan-production-parity-monitor-result', action: decision.action, ...next }))
}
main().catch(error => {
  // Raw diagnostics retained in authorized runner logs, not replaced by generic UNKNOWN.
  console.error(errorText(error))
  process.exitCode = 1
})
