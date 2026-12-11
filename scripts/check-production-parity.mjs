import { evaluateDeployment } from './deployment-parity.mjs'
import { resolveProductionAlias } from './vercel-production-deployments.mjs'

// Read-only observer. Requires VERCEL_TOKEN and VERCEL_PROJECT_ID as runtime
// environment, not CLI arguments or repository values. Never prints the token.
const token = process.env.VERCEL_TOKEN
const project = process.env.VERCEL_PROJECT_ID
const team = process.env.VERCEL_TEAM_ID
const host = process.env.FESTPLAN_PRODUCTION_HOST
const githubToken = process.env.GITHUB_TOKEN

async function json(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  if (!response.ok) {
    const error = new Error(`GET ${new URL(url).pathname}: HTTP ${response.status} ${response.statusText}`)
    error.status = response.status
    throw error
  }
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
    const headers = { authorization: `Bearer ${token}` }
    const teamQuery = team ? `teamId=${encodeURIComponent(team)}&` : ''
    const details = await resolveProductionAlias({
      host,
      projectId: project,
      lookup: normalizedHost => json(`https://api.vercel.com/v4/aliases/${encodeURIComponent(normalizedHost)}?${teamQuery}projectId=${encodeURIComponent(project)}`, headers),
      read: deploymentId => json(`https://api.vercel.com/v13/deployments/${encodeURIComponent(deploymentId)}${team ? `?teamId=${encodeURIComponent(team)}` : ''}`, headers),
    })
    production = {
      sha: sha(details.gitSource?.sha ?? details.meta?.githubCommitSha),
      deployedAt: Number.isFinite(details.ready) ? new Date(details.ready).toISOString() : null,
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
