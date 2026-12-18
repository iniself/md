import { prefix } from '@/config/prefix'
import type { VaultRecord } from '@/types/vault'
import { runtime_folder_info } from '@/utils/IndexedDB'
import { getAllVaultRecords, putVaultRecord } from '@/utils/vaultDb'

const MIGRATION_KEY = `${prefix}__vault_migration_v1`
const REPAIR_MIGRATION_KEY = `${prefix}__vault_migration_v2`
const LEGACY_POSTS_KEY = `${prefix}__posts`
const LEGACY_CURRENT_POST_KEY = `${prefix}__current_post_id`
const LEGACY_RECENT_KEY = `recentPosts`
const DRAFTS_NS = `drafts`

function addPrefix(str: string) {
  return `${prefix}__${str}`
}

function nsStorageKey(namespace: string, name: string) {
  return addPrefix(`${namespace}__${name}`)
}

function backupLegacyKey(key: string, backupName: string) {
  const value = localStorage.getItem(key)
  const backupKey = `${prefix}__${backupName}`
  if (value !== null && localStorage.getItem(backupKey) === null) {
    localStorage.setItem(backupKey, value)
  }
}

function parseStoredString(raw: string | null): string {
  if (!raw) {
    return ``
  }
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed === `string` ? parsed : raw
  }
  catch {
    return raw
  }
}

function parseStoredArray<T>(raw: string | null): T[] {
  if (!raw) {
    return []
  }
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed as T[] : []
  }
  catch {
    return []
  }
}

function stripLegacyRoot(path: string, folderName?: string): string {
  const normalized = path.replace(/\\/g, `/`).replace(/^\/+|\/+$/g, ``)
  const parts = normalized.split(`/`).filter(Boolean)
  if (parts.length <= 1) {
    return normalized
  }
  if (!folderName || parts[0] === folderName) {
    return parts.slice(1).join(`/`)
  }
  return normalized
}

function createFallbackId(index: number) {
  if (typeof crypto !== `undefined` && `randomUUID` in crypto) {
    return crypto.randomUUID()
  }
  return `legacy_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * Draft trees only allow folders as parents. Legacy data could have files as
 * parents, parents moved into vaults, or missing parents; normalize all of
 * those into a visible forest under the root.
 */
function normalizeDraftPosts(input: any[], excludedIds: Set<string> = new Set<string>()): any[] {
  const sanitized: any[] = []
  const seenIds = new Set<string>()

  input.forEach((rawPost, index) => {
    if (!rawPost || typeof rawPost !== `object`) {
      return
    }
    if (rawPost.id && excludedIds.has(rawPost.id)) {
      return
    }
    const id = rawPost.id || createFallbackId(index)
    if (seenIds.has(id)) {
      return
    }
    seenIds.add(id)
    const next = { ...rawPost, id }
    delete next.localFile
    delete next.nodePath
    next.vaultId = null
    next.filePath = null
    sanitized.push(next)
  })

  const byId = new Map(sanitized.map(post => [post.id, post]))
  const resolveValidFolderParent = (parentId: string | null | undefined, selfId: string): string | null => {
    let cursor = parentId ?? null
    const visited = new Set<string>([selfId])
    while (cursor) {
      if (visited.has(cursor)) {
        return null
      }
      visited.add(cursor)
      const parent = byId.get(cursor)
      if (!parent) {
        return null
      }
      if (parent.isFolder) {
        return parent.id
      }
      cursor = parent.parentId ?? null
    }
    return null
  }

  for (const post of sanitized) {
    post.parentId = resolveValidFolderParent(post.parentId, post.id)
  }

  // Break any folder cycles that survived the parent resolution.
  for (const post of sanitized) {
    const visited = new Set<string>([post.id])
    let cursor = post.parentId ?? null
    while (cursor) {
      if (visited.has(cursor)) {
        post.parentId = null
        break
      }
      visited.add(cursor)
      cursor = byId.get(cursor)?.parentId ?? null
    }
  }

  const computedPaths = new Map<string, string>()
  const computePath = (post: any): string => {
    const cached = computedPaths.get(post.id)
    if (cached) {
      return cached
    }
    const parent = post.parentId ? byId.get(post.parentId) : null
    const path = parent ? `${computePath(parent)}/${post.title ?? ``}` : (post.title ?? ``)
    computedPaths.set(post.id, path)
    return path
  }
  for (const post of sanitized) {
    post.path = computePath(post)
  }

  return sanitized
}

function ensureAtLeastOnePage(posts: any[]): string | null {
  const page = posts.find(post => !post.isFolder && post.id)
  return page?.id ?? posts.find(post => post.id)?.id ?? null
}

function isVaultBoundFolder(post: any, vaultIdSet: Set<string>): boolean {
  return !!post?.isFolder && !!post.localFile && vaultIdSet.has(post.localFile)
}

function isVaultBoundFile(post: any, vaultIdSet: Set<string>): boolean {
  return !!post
    && !post.isFolder
    && !!post.localFile
    && vaultIdSet.has(post.localFile)
    && !!post.nodePath
}

async function migrateLegacyV1(): Promise<void> {
  if (localStorage.getItem(MIGRATION_KEY) === `done`) {
    return
  }

  try {
    backupLegacyKey(LEGACY_POSTS_KEY, `legacy_v1_backup_posts`)
    backupLegacyKey(LEGACY_CURRENT_POST_KEY, `legacy_v1_backup_current_post_id`)
    backupLegacyKey(LEGACY_RECENT_KEY, `legacy_v1_backup_recent_posts`)

    const existingVaults = await getAllVaultRecords().catch(() => [] as VaultRecord[])
    const vaultIdSet = new Set(existingVaults.map(vault => vault.id))

    const legacyFolders = await runtime_folder_info.getAll().catch(() => [])
    const legacyFolderNames = new Map<string, string>()

    for (const { key, value } of legacyFolders) {
      if (!value?.handle) {
        continue
      }
      const id = value.id || String(key)
      legacyFolderNames.set(id, value.name)
      if (vaultIdSet.has(id)) {
        continue
      }
      let duplicate = false
      for (const vault of existingVaults) {
        try {
          if (await vault.handle.isSameEntry(value.handle)) {
            duplicate = true
            break
          }
        }
        catch {
          // Ignore handles that can no longer be compared.
        }
      }
      if (duplicate) {
        continue
      }
      const now = Date.now()
      const record: VaultRecord = {
        schemaVersion: 1,
        id,
        name: value.name || value.handle.name || `Vault`,
        createdAt: now,
        lastOpenedAt: now,
        handle: value.handle,
      }
      await putVaultRecord(record)
      existingVaults.push(record)
      vaultIdSet.add(id)
    }

    const legacyPosts = parseStoredArray<any>(localStorage.getItem(LEGACY_POSTS_KEY))
    const legacyCurrentId = parseStoredString(localStorage.getItem(LEGACY_CURRENT_POST_KEY))
    const legacyRecent = parseStoredArray<any>(localStorage.getItem(LEGACY_RECENT_KEY))

    const vaultPostGroups = new Map<string, any[]>()
    const draftPosts: any[] = []

    for (const post of legacyPosts) {
      if (isVaultBoundFolder(post, vaultIdSet)) {
        // Vault folders are rebuilt from disk; never put them in drafts.
        continue
      }
      if (isVaultBoundFile(post, vaultIdSet)) {
        const vaultId = post.localFile as string
        const relativePath = stripLegacyRoot(post.nodePath, legacyFolderNames.get(vaultId))
        const group = vaultPostGroups.get(vaultId) ?? []
        group.push({
          ...post,
          vaultId,
          filePath: relativePath,
          localFile: undefined,
          nodePath: undefined,
        })
        vaultPostGroups.set(vaultId, group)
      }
      else {
        draftPosts.push(post)
      }
    }

    const normalizedDrafts = normalizeDraftPosts(draftPosts)
    if (normalizedDrafts.length > 0) {
      localStorage.setItem(nsStorageKey(DRAFTS_NS, `posts`), JSON.stringify(normalizedDrafts))
      const draftIds = new Set(normalizedDrafts.map(post => post.id))
      const draftCurrent = draftIds.has(legacyCurrentId)
        ? legacyCurrentId
        : ensureAtLeastOnePage(normalizedDrafts)
      if (draftCurrent) {
        localStorage.setItem(nsStorageKey(DRAFTS_NS, `current_post_id`), draftCurrent)
      }
      const draftRecent = legacyRecent.filter(item => draftIds.has(item?.id))
      if (draftRecent.length > 0) {
        localStorage.setItem(nsStorageKey(DRAFTS_NS, `recent_posts`), JSON.stringify(draftRecent))
      }
    }

    let activeVaultId = ``
    for (const [vaultId, posts] of vaultPostGroups) {
      const existingStored = parseStoredArray<any>(localStorage.getItem(nsStorageKey(`vault__${vaultId}`, `posts`)))
      const merged = existingStored.length > 0 ? existingStored : posts
      localStorage.setItem(nsStorageKey(`vault__${vaultId}`, `posts`), JSON.stringify(merged))
      if (legacyCurrentId && posts.some(post => post.id === legacyCurrentId)) {
        activeVaultId = vaultId
        localStorage.setItem(nsStorageKey(`vault__${vaultId}`, `current_post_id`), legacyCurrentId)
      }
    }

    if (!activeVaultId && existingVaults.length === 1) {
      activeVaultId = existingVaults[0].id
    }
    if (activeVaultId && !localStorage.getItem(addPrefix(`vault_active_id`))) {
      localStorage.setItem(addPrefix(`vault_active_id`), activeVaultId)
    }

    localStorage.setItem(MIGRATION_KEY, `done`)
  }
  catch (error) {
    console.error(`Failed to migrate legacy docs+ data:`, error)
  }
}

/**
 * v2 repairs drafts that were migrated by v1:
 * - vault virtual folder nodes were mistakenly left in drafts;
 * - non-local drafts under those folders became orphan nodes;
 * - non-local posts missing from the drafts snapshot are restored from legacy data.
 */
async function repairDraftsV2(): Promise<void> {
  if (localStorage.getItem(REPAIR_MIGRATION_KEY) === `done`) {
    return
  }

  try {
    backupLegacyKey(LEGACY_POSTS_KEY, `legacy_v1_backup_posts`)
    backupLegacyKey(LEGACY_CURRENT_POST_KEY, `legacy_v1_backup_current_post_id`)
    backupLegacyKey(LEGACY_RECENT_KEY, `legacy_v1_backup_recent_posts`)

    const existingVaults = await getAllVaultRecords().catch(() => [] as VaultRecord[])
    const vaultIdSet = new Set(existingVaults.map(vault => vault.id))

    const legacyRaw = localStorage.getItem(LEGACY_POSTS_KEY)
      ?? localStorage.getItem(`${prefix}__legacy_v1_backup_posts`)
    const legacyPosts = parseStoredArray<any>(legacyRaw)
    const legacyCurrentId = parseStoredString(
      localStorage.getItem(LEGACY_CURRENT_POST_KEY)
      ?? localStorage.getItem(`${prefix}__legacy_v1_backup_current_post_id`),
    )
    const legacyRecent = parseStoredArray<any>(
      localStorage.getItem(LEGACY_RECENT_KEY)
      ?? localStorage.getItem(`${prefix}__legacy_v1_backup_recent_posts`),
    )

    const excludedIds = new Set<string>()
    const legacyDraftsRaw: any[] = []
    for (const post of legacyPosts) {
      if (!post || typeof post !== `object`) {
        continue
      }
      if (isVaultBoundFolder(post, vaultIdSet) || isVaultBoundFile(post, vaultIdSet)) {
        if (post.id) {
          excludedIds.add(post.id)
        }
        continue
      }
      legacyDraftsRaw.push(post)
    }
    const normalizedLegacyDrafts = normalizeDraftPosts(legacyDraftsRaw, excludedIds)

    const currentDrafts = parseStoredArray<any>(localStorage.getItem(nsStorageKey(DRAFTS_NS, `posts`)))
      .filter(post => post?.id && !excludedIds.has(post.id))
    const currentById = new Map(currentDrafts.map(post => [post.id, post]))

    const merged = [...currentDrafts]
    for (const legacyDraft of normalizedLegacyDrafts) {
      if (!currentById.has(legacyDraft.id)) {
        merged.push(legacyDraft)
      }
    }

    const finalDrafts = normalizeDraftPosts(merged, excludedIds)
    if (finalDrafts.length > 0) {
      localStorage.setItem(nsStorageKey(DRAFTS_NS, `posts`), JSON.stringify(finalDrafts))
      const finalIds = new Set(finalDrafts.map(post => post.id))
      const storedCurrent = parseStoredString(localStorage.getItem(nsStorageKey(DRAFTS_NS, `current_post_id`)))
      const draftCurrent = finalIds.has(storedCurrent)
        ? storedCurrent
        : finalIds.has(legacyCurrentId)
          ? legacyCurrentId
          : ensureAtLeastOnePage(finalDrafts)
      if (draftCurrent) {
        localStorage.setItem(nsStorageKey(DRAFTS_NS, `current_post_id`), draftCurrent)
      }
      const storedRecent = parseStoredArray<any>(localStorage.getItem(nsStorageKey(DRAFTS_NS, `recent_posts`)))
      const recentCandidates = storedRecent.length > 0 ? storedRecent : legacyRecent
      const draftRecent = recentCandidates.filter(item => item?.id && finalIds.has(item.id))
      if (draftRecent.length > 0) {
        localStorage.setItem(nsStorageKey(DRAFTS_NS, `recent_posts`), JSON.stringify(draftRecent))
      }
    }
    else if (currentDrafts.length > 0) {
      // Keep an explicit empty drafts snapshot when there are no valid posts left.
      localStorage.setItem(nsStorageKey(DRAFTS_NS, `posts`), JSON.stringify([]))
      localStorage.setItem(nsStorageKey(DRAFTS_NS, `current_post_id`), ``)
    }

    localStorage.setItem(REPAIR_MIGRATION_KEY, `done`)
  }
  catch (error) {
    console.error(`Failed to repair migrated drafts:`, error)
  }
}

export async function migrateLegacyData(): Promise<void> {
  await migrateLegacyV1()
  await repairDraftsV2()
}
