import type { VaultFileMeta, VaultFsNode } from '@/types/vault'

export const VAULT_META_DIR = `.docsplus`
export const VAULT_META_FILE = `vault.json`
export const VAULT_META_SCHEMA_VERSION = 1

export function generateVaultId(): string {
  if (typeof crypto !== `undefined` && `randomUUID` in crypto) {
    return crypto.randomUUID()
  }
  return `vault_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

export function normalizeVaultPath(input: string): string {
  const parts = input
    .replace(/\\/g, `/`)
    .split(`/`)
    .map(part => part.trim())
    .filter(Boolean)

  if (parts.some(part => part === `.` || part === `..`)) {
    throw new Error(`Invalid path`)
  }
  return parts.join(`/`)
}

export function splitVaultPath(input: string): { parent: string, name: string } {
  const normalized = normalizeVaultPath(input)
  const idx = normalized.lastIndexOf(`/`)
  if (idx === -1) {
    return { parent: ``, name: normalized }
  }
  return {
    parent: normalized.slice(0, idx),
    name: normalized.slice(idx + 1),
  }
}

export function joinVaultPath(...parts: string[]): string {
  return normalizeVaultPath(parts.filter(Boolean).join(`/`))
}

export function ensureMarkdownExtension(name: string): string {
  const trimmed = name.trim()
  return /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`
}

export function getMarkdownTitle(fileName: string): string {
  return fileName.replace(/\.md$/i, ``)
}

export async function getDirectoryByPath(
  root: FileSystemDirectoryHandle,
  dirPath: string,
  create = false,
): Promise<FileSystemDirectoryHandle> {
  const normalized = normalizeVaultPath(dirPath)
  if (!normalized) {
    return root
  }
  let current = root
  for (const part of normalized.split(`/`)) {
    current = await current.getDirectoryHandle(part, { create })
  }
  return current
}

export async function getParentDirectory(
  root: FileSystemDirectoryHandle,
  path: string,
  createParents = false,
): Promise<{ parent: FileSystemDirectoryHandle, name: string }> {
  const { parent, name } = splitVaultPath(path)
  if (!name) {
    throw new Error(`Invalid path`)
  }
  return {
    parent: await getDirectoryByPath(root, parent, createParents),
    name,
  }
}

export async function vaultPathExists(
  root: FileSystemDirectoryHandle,
  path: string,
  type?: `file` | `directory`,
): Promise<boolean> {
  try {
    const { parent, name } = await getParentDirectory(root, path)
    if (type === `file`) {
      await parent.getFileHandle(name)
      return true
    }
    if (type === `directory`) {
      await parent.getDirectoryHandle(name)
      return true
    }
    try {
      await parent.getFileHandle(name)
      return true
    }
    catch {
      await parent.getDirectoryHandle(name)
      return true
    }
  }
  catch {
    return false
  }
}

export async function readVaultFile(
  root: FileSystemDirectoryHandle,
  filePath: string,
): Promise<string> {
  const { parent, name } = await getParentDirectory(root, filePath)
  const handle = await parent.getFileHandle(name)
  const file = await handle.getFile()
  return file.text()
}

export async function writeVaultFile(
  root: FileSystemDirectoryHandle,
  filePath: string,
  content: string,
): Promise<void> {
  const { parent, name } = await getParentDirectory(root, filePath, true)
  const handle = await parent.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  await writable.write(content)
  await writable.close()
}

export async function writeVaultBinaryFile(
  root: FileSystemDirectoryHandle,
  filePath: string,
  content: Uint8Array | ArrayBuffer,
): Promise<void> {
  const { parent, name } = await getParentDirectory(root, filePath, true)
  const handle = await parent.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  await writable.write(content as any)
  await writable.close()
}

export async function readVaultBinaryFile(
  root: FileSystemDirectoryHandle,
  filePath: string,
): Promise<ArrayBuffer> {
  const { parent, name } = await getParentDirectory(root, filePath)
  const handle = await parent.getFileHandle(name)
  const file = await handle.getFile()
  return await file.arrayBuffer()
}

export async function createVaultDirectory(
  root: FileSystemDirectoryHandle,
  dirPath: string,
): Promise<void> {
  await getDirectoryByPath(root, dirPath, true)
}

export async function removeVaultPath(
  root: FileSystemDirectoryHandle,
  path: string,
  type: `file` | `directory`,
): Promise<void> {
  const { parent, name } = await getParentDirectory(root, path)
  await parent.removeEntry(name, { recursive: type === `directory` })
}

async function copyFileHandle(
  source: FileSystemFileHandle,
  targetDir: FileSystemDirectoryHandle,
  targetName: string,
): Promise<void> {
  const file = await source.getFile()
  const buffer = await file.arrayBuffer()
  const target = await targetDir.getFileHandle(targetName, { create: true })
  const writable = await target.createWritable()
  await writable.write(buffer)
  await writable.close()
}

async function copyDirectoryRecursive(
  source: FileSystemDirectoryHandle,
  targetDir: FileSystemDirectoryHandle,
): Promise<void> {
  for await (const entry of source.values()) {
    if (entry.kind === `directory`) {
      const childTarget = await targetDir.getDirectoryHandle(entry.name, { create: true })
      await copyDirectoryRecursive(entry as FileSystemDirectoryHandle, childTarget)
    }
    else {
      await copyFileHandle(entry as FileSystemFileHandle, targetDir, entry.name)
    }
  }
}

export async function copyVaultPath(
  root: FileSystemDirectoryHandle,
  sourcePath: string,
  targetPath: string,
  type: `file` | `directory`,
): Promise<void> {
  const { parent: sourceParent, name: sourceName } = await getParentDirectory(root, sourcePath)
  const { parent: targetParent, name: targetName } = await getParentDirectory(root, targetPath, true)

  if (type === `directory`) {
    if (sourcePath === targetPath) {
      return
    }
    const sourceDir = await sourceParent.getDirectoryHandle(sourceName)
    const targetDir = await targetParent.getDirectoryHandle(targetName, { create: true })
    await copyDirectoryRecursive(sourceDir, targetDir)
    return
  }

  const sourceFile = await sourceParent.getFileHandle(sourceName)
  await copyFileHandle(sourceFile, targetParent, targetName)
}

export async function moveVaultPath(
  root: FileSystemDirectoryHandle,
  sourcePath: string,
  targetPath: string,
  type: `file` | `directory`,
): Promise<void> {
  const normalizedSource = normalizeVaultPath(sourcePath)
  const normalizedTarget = normalizeVaultPath(targetPath)
  if (normalizedSource === normalizedTarget) {
    return
  }
  if (type === `directory` && normalizedTarget.startsWith(`${normalizedSource}/`)) {
    throw new Error(`Cannot move a folder into itself`)
  }
  if (await vaultPathExists(root, normalizedTarget)) {
    throw new Error(`Target already exists`)
  }
  await copyVaultPath(root, normalizedSource, normalizedTarget, type)
  await removeVaultPath(root, normalizedSource, type)
}

export async function scanVaultTree(root: FileSystemDirectoryHandle, isRoot = true): Promise<VaultFsNode[]> {
  const nodes: VaultFsNode[] = []

  for await (const entry of root.values()) {
    // Hide metadata directories, hidden files and the reserved assets directory from the workspace tree.
    if (entry.name.startsWith(`.`) || (isRoot && entry.kind === `directory` && entry.name === `assets`)) {
      continue
    }

    if (entry.kind === `directory`) {
      const childNodes = await scanVaultTree(entry as FileSystemDirectoryHandle, false)
      nodes.push({
        name: entry.name,
        path: entry.name,
        type: `directory`,
        children: childNodes,
      })
    }
    else if (/\.md$/i.test(entry.name)) {
      nodes.push({
        name: entry.name,
        path: entry.name,
        type: `file`,
      })
    }
  }

  const assignPaths = (list: VaultFsNode[], prefix: string) => {
    for (const node of list) {
      node.path = prefix ? `${prefix}/${node.name}` : node.name
      if (node.children) {
        assignPaths(node.children, node.path)
      }
    }
  }
  assignPaths(nodes, ``)

  const sortNodes = (list: VaultFsNode[]) => {
    list.sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === `directory` ? -1 : 1
      }
      return a.name.localeCompare(b.name, `zh-CN`)
    })
    for (const node of list) {
      if (node.children) {
        sortNodes(node.children)
      }
    }
  }
  sortNodes(nodes)

  return nodes
}

function isValidVaultMeta(value: unknown): value is VaultFileMeta {
  if (!value || typeof value !== `object`) {
    return false
  }
  const meta = value as Partial<VaultFileMeta>
  return typeof meta.id === `string`
    && meta.id.length > 0
    && typeof meta.name === `string`
    && typeof meta.createdAt === `number`
}

export async function readVaultMeta(
  root: FileSystemDirectoryHandle,
): Promise<VaultFileMeta | null> {
  try {
    const metaDir = await root.getDirectoryHandle(VAULT_META_DIR)
    const metaHandle = await metaDir.getFileHandle(VAULT_META_FILE)
    const file = await metaHandle.getFile()
    const parsed = JSON.parse(await file.text())
    if (!isValidVaultMeta(parsed)) {
      return null
    }
    return {
      schemaVersion: parsed.schemaVersion ?? VAULT_META_SCHEMA_VERSION,
      id: parsed.id,
      name: parsed.name,
      createdAt: parsed.createdAt,
    }
  }
  catch (error: any) {
    if (error?.name === `NotFoundError` || error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

export async function writeVaultMeta(
  root: FileSystemDirectoryHandle,
  meta: VaultFileMeta,
): Promise<void> {
  const metaDir = await root.getDirectoryHandle(VAULT_META_DIR, { create: true })
  const metaHandle = await metaDir.getFileHandle(VAULT_META_FILE, { create: true })
  const writable = await metaHandle.createWritable()
  await writable.write(`${JSON.stringify({
    schemaVersion: VAULT_META_SCHEMA_VERSION,
    id: meta.id,
    name: meta.name,
    createdAt: meta.createdAt,
  }, null, 2)}\n`)
  await writable.close()
}
