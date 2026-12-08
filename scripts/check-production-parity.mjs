import { evaluateDeployment } from './deployment-parity.mjs'

// Read-only observer. Requires VERCEL_TOKEN and VERCEL_PROJECT_ID as runtime
// environment, not CLI arguments or repository values. Never prints the token.
const token = process.env.VERCEL_TOKEN
const project = process.env.VERCEL_PROJECT_ID
const team = process.env.VERCEL_TEAM_ID
const host = process.env.FESTPLAN_PRODUCTION_HOST
const githubToken = process.env.GITHUB_TOKEN

async function json(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  if (!response.ok) throw new Error(`GET ${new URL(url).pathname}: HTTP ${response.status} ${response.statusText}`)
  return response.json()
}
const sha = value => /^[a-f0-9]{40}$/i.test(value ?? '') ? value : null
const started = new Date().toISOString()
let main = { sha: null, committedAt: null }
let production = null
let productionError = null
try {
  const git = await json('https://api.github.com/repos/LPStruiksma/festplan/commits/main', {
    accept: 'application/vnd.github+json',
    ...(githubToken ? { authorization: `Bearer ${githubToken}` } : {}),
  })
  main = { sha: sha(git.sha), committedAt: git.commit?.committer?.date ?? null }
} catch (error) {
  // A stale event SHA is not a trusted stand-in for current main.
  main = { sha: null, committedAt: null }
  productionError = `Main read failed: ${error.message}`
}

if (!token || !project || !host) {
  productionError = [productionError, 'Missing VERCEL_TOKEN, VERCEL_PROJECT_ID or FESTPLAN_PRODUCTION_HOST'].filter(Boolean).join('; ')
} else {
  try {
    const url = new URL('https://api.vercel.com/v6/deployments')
    url.searchParams.set('projectId', project)
    url.searchParams.set('target', 'production')
    url.searchParams.set('limit', '30')
    if (team) url.searchParams.set('teamId', team)
    const result = await json(url.toString(), { authorization: `Bearer ${token}` })
    // An observed READY deployment proves promotion only when its alias matches
    // the configured public host. A deployment list alone is not live proof.
    const normalizedHost = host.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase()
    const matchesHost = d => (Array.isArray(d.alias) ? d.alias : []).some(a => typeof a === 'string' && a.toLowerCase() === normalizedHost)
    const deployments = (result.deployments ?? []).filter(d => d.state === 'READY' && matchesHost(d))
    deployments.sort((a, b) => (b.ready ?? b.created ?? 0) - (a.ready ?? a.created ?? 0))
    const observed = deployments[0]
    if (observed) {
      const details = await json(`https://api.vercel.com/v13/deployments/${encodeURIComponent(observed.uid)}${team ? `?teamId=${encodeURIComponent(team)}` : ''}`, { authorization: `Bearer ${token}` })
      production = {
        sha: sha(details.gitSource?.sha ?? details.meta?.githubCommitSha),
        deployedAt: Number.isFinite(details.ready) ? new Date(details.ready).toISOString() : null,
      }
    } else {
      productionError = [productionError, 'No READY production deployment matching the configured host in the returned deployment window'].filter(Boolean).join('; ')
    }
  } catch (error) {
    productionError = [productionError, `Vercel read failed: ${error.message}`].filter(Boolean).join('; ')
  }
}

const verdict = evaluateDeployment({ main, production, now: started, productionError })
console.log(JSON.stringify({ type: 'festplan-production-parity', ...verdict }))
// Consumer/monitor owns durable progress timestamps, GitHub routing and alert
// delivery. This observer emits a machine-readable record, not a fake alert.
if (verdict.parity === 'UNKNOWN') process.exitCode = 2
else if (verdict.lagAlert) process.exitCode = 3
