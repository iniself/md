import service from '@/utils/fetch'

const CACHE_KEY = `versionCheckCache`
const CACHE_TTL = 24 * 60 * 60 * 1000
const CHECK_TIMEOUT = 8000
const RELEASES_API = `https://api.github.com/repos/iniself/md/releases?per_page=20`

export interface MoreDetail {
  url?: string
  version?: string
  releaseUrl?: string
}

export interface ReleaseInfo {
  version: string
  releaseUrl: string
  source: `json` | `github` | `cache`
}

interface VersionCache extends ReleaseInfo {
  fetchedAt: number
}

interface GitHubRelease {
  tag_name?: string
  html_url?: string
  draft?: boolean
  prerelease?: boolean
}

function parseVersion(input?: string | null): [number, number, number] | null {
  if (!input)
    return null
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/i.exec(input.trim())
  if (!match)
    return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function normalizeVersion(input?: string | null): string | null {
  const parsed = parseVersion(input)
  return parsed ? parsed.join(`.`) : null
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb)
    return 0
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i])
      return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

function releaseUrlFor(version: string) {
  return `https://github.com/iniself/md/releases/tag/v${version}`
}

export async function fetchMoreDetail(): Promise<MoreDetail | null> {
  try {
    const data = await service.get(`https://docs.auiapps.top/moredetail.json?t=${Date.now()}`, {
      timeout: CHECK_TIMEOUT,
    })
    return data && typeof data === `object` ? data as MoreDetail : null
  }
  catch (error) {
    console.error(`请求失败:`, error)
    return null
  }
}

async function fetchGitHubLatest(): Promise<ReleaseInfo | null> {
  try {
    const data = await service.get(RELEASES_API, {
      timeout: CHECK_TIMEOUT,
      headers: { Accept: `application/vnd.github+json` },
    })
    if (!Array.isArray(data))
      return null

    let best: ReleaseInfo | null = null
    for (const release of data as GitHubRelease[]) {
      if (release.draft || release.prerelease)
        continue
      const version = normalizeVersion(release.tag_name)
      if (!version)
        continue
      if (!best || compareVersions(version, best.version) > 0) {
        best = {
          version,
          releaseUrl: release.html_url || releaseUrlFor(version),
          source: `github`,
        }
      }
    }
    return best
  }
  catch (error) {
    console.error(`请求失败:`, error)
    return null
  }
}

function readCache(): VersionCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw)
      return null
    const cache = JSON.parse(raw) as Partial<VersionCache>
    if (!cache.version || !cache.fetchedAt)
      return null
    if (Date.now() - cache.fetchedAt > CACHE_TTL)
      return null
    return {
      version: cache.version,
      releaseUrl: cache.releaseUrl || releaseUrlFor(cache.version),
      source: `cache`,
      fetchedAt: cache.fetchedAt,
    }
  }
  catch {
    return null
  }
}

function writeCache(info: ReleaseInfo) {
  try {
    const cache: VersionCache = {
      version: info.version,
      releaseUrl: info.releaseUrl,
      source: info.source,
      fetchedAt: Date.now(),
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
  }
  catch {
    // Ignore storage failures
  }
}

export async function checkVersion(options: {
  currentVersion: string
  detail: MoreDetail | null
  force?: boolean
}): Promise<ReleaseInfo> {
  const { currentVersion, detail, force = false } = options
  const current = normalizeVersion(currentVersion)
  const jsonVersion = normalizeVersion(detail?.version)

  // Trust the site JSON only when it is not older than the running app.
  if (jsonVersion && (!current || compareVersions(jsonVersion, current) >= 0)) {
    const info: ReleaseInfo = {
      version: jsonVersion,
      releaseUrl: detail?.releaseUrl || releaseUrlFor(jsonVersion),
      source: `json`,
    }
    writeCache(info)
    return info
  }

  // A stale JSON must be verified against GitHub instead of using the cache.
  const jsonOutdated = !!jsonVersion && !!current && compareVersions(jsonVersion, current) < 0
  if (!force && !jsonOutdated) {
    const cached = readCache()
    if (cached && (!current || compareVersions(cached.version, current) >= 0)) {
      return cached
    }
  }

  const latest = await fetchGitHubLatest()
  if (!latest) {
    throw new Error(`Failed to fetch latest version`)
  }
  writeCache(latest)
  return latest
}
