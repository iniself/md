interface NativeVaultEntry {
  name: string
  kind: `file` | `directory`
}

interface NativeVaultDirectoryDescriptor {
  name: string
  path: string
}

interface DesktopVaultBridge {
  pickDirectory: () => Promise<NativeVaultDirectoryDescriptor | null>
  exists: (path: string) => Promise<`file` | `directory` | null>
  list: (path: string) => Promise<NativeVaultEntry[]>
  readBase64: (path: string) => Promise<string>
  writeBase64: (path: string, contentBase64: string) => Promise<boolean>
  ensureFile: (path: string) => Promise<boolean>
  mkdir: (path: string) => Promise<boolean>
  remove: (path: string, recursive: boolean) => Promise<boolean>
}

function isElectronBridgeAvailable() {
  return typeof window !== `undefined` && !!(window as any).electronAPI?.vaultFs?.pickDirectory
}

function isTauriBridgeAvailable() {
  return typeof window !== `undefined` && !!(window as any).__TAURI__?.core?.invoke
}

function invokeTauri<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return (window as any).__TAURI__.core.invoke(command, args)
}

function getDesktopBridge(): DesktopVaultBridge | null {
  if (isElectronBridgeAvailable()) {
    const api = (window as any).electronAPI.vaultFs
    return {
      pickDirectory: () => api.pickDirectory(),
      exists: path => api.exists(path),
      list: path => api.list(path),
      readBase64: path => api.readBase64(path),
      writeBase64: (path, content) => api.writeBase64(path, content),
      ensureFile: path => api.ensureFile(path),
      mkdir: path => api.mkdir(path),
      remove: (path, recursive) => api.remove(path, recursive),
    }
  }
  if (isTauriBridgeAvailable()) {
    return {
      pickDirectory: () => invokeTauri(`vault_fs_pick_directory`),
      exists: path => invokeTauri(`vault_fs_exists`, { path }),
      list: path => invokeTauri(`vault_fs_list`, { path }),
      readBase64: path => invokeTauri(`vault_fs_read`, { path }),
      writeBase64: (path, contentBase64) => invokeTauri(`vault_fs_write`, { path, contentBase64 }),
      ensureFile: path => invokeTauri(`vault_fs_ensure_file`, { path }),
      mkdir: path => invokeTauri(`vault_fs_mkdir`, { path }),
      remove: (path, recursive) => invokeTauri(`vault_fs_remove`, { path, recursive }),
    }
  }
  return null
}

export function isDesktopVaultFsSupported() {
  return isElectronBridgeAvailable() || isTauriBridgeAvailable()
}

export async function getLegacyLocalImageDir(): Promise<string | null> {
  if (isElectronBridgeAvailable()) {
    return await (window as any).electronAPI.vaultFs.legacyImageDir?.() ?? null
  }
  if (isTauriBridgeAvailable()) {
    return await invokeTauri<string>(`vault_fs_legacy_image_dir`)
  }
  return null
}

export async function getDraftAssetsDir(): Promise<string | null> {
  if (isElectronBridgeAvailable()) {
    return await (window as any).electronAPI.vaultFs.draftAssetsDir?.() ?? null
  }
  if (isTauriBridgeAvailable()) {
    return await invokeTauri<string>(`vault_fs_draft_assets_dir`)
  }
  return null
}

export async function openDesktopPath(targetPath: string): Promise<boolean> {
  if (isElectronBridgeAvailable()) {
    return await (window as any).electronAPI.vaultFs.openPath(targetPath)
  }
  if (isTauriBridgeAvailable()) {
    return await invokeTauri<boolean>(`vault_fs_open_path`, { path: targetPath })
  }
  return false
}

export async function writeDesktopBinaryFile(targetPath: string, bytes: Uint8Array): Promise<boolean> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    return false
  }
  return await bridge.writeBase64(targetPath, bytesToBase64(bytes))
}

export async function desktopPathExists(targetPath: string): Promise<boolean> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    return false
  }
  try {
    return !!(await bridge.exists(targetPath))
  }
  catch {
    return false
  }
}

export async function listDesktopDirectory(targetPath: string): Promise<Array<{ name: string, kind: `file` | `directory` }>> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    return []
  }
  try {
    return await bridge.list(targetPath)
  }
  catch {
    return []
  }
}

export async function removeDesktopPath(targetPath: string, recursive = false): Promise<boolean> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    return false
  }
  try {
    return await bridge.remove(targetPath, recursive)
  }
  catch {
    return false
  }
}

export async function readDesktopBinaryFile(targetPath: string): Promise<ArrayBuffer | null> {
  const bridge = getDesktopBridge()
  if (!bridge) {
    return null
  }
  try {
    const base64 = await bridge.readBase64(targetPath)
    return base64ToBytes(base64).buffer
  }
  catch {
    return null
  }
}

export function isVaultFsSupported() {
  if (typeof window === `undefined`) {
    return false
  }
  return isDesktopVaultFsSupported() || `showDirectoryPicker` in window
}

function joinNativePath(base: string, name: string) {
  const separator = base.includes(`\\`) && !base.includes(`/`) ? `\\` : `/`
  return base.endsWith(`/`) || base.endsWith(`\\`)
    ? `${base}${name}`
    : `${base}${separator}${name}`
}

export function resolveDesktopChildPath(rootPath: string, relativePath: string) {
  const separator = rootPath.includes(`\\`) && !rootPath.includes(`/`) ? `\\` : `/`
  const normalized = relativePath.replace(/\\/g, `/`).replace(/^\/+/, ``)
  return joinNativePath(rootPath, normalized.split(`/`).join(separator))
}

export function toVaultAssetUrl(absolutePath: string): string | null {
  if (isElectronBridgeAvailable()) {
    return `docsplus-file://local/?path=${encodeURIComponent(absolutePath)}`
  }
  if (isTauriBridgeAvailable()) {
    const convertFileSrc = (window as any).__TAURI__?.core?.convertFileSrc
    if (typeof convertFileSrc === `function`) {
      try {
        return convertFileSrc(absolutePath, `docsplus`)
      }
      catch (error) {
        console.warn(`convertFileSrc failed:`, error)
      }
    }
    const isWindows = typeof navigator !== `undefined` && /windows/i.test(navigator.userAgent)
    const base = isWindows ? `http://docsplus.localhost` : `docsplus://localhost`
    return `${base}/${encodeURIComponent(absolutePath)}`
  }
  return null
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = ``
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function base64ToBytes(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

async function toUint8Array(data: any): Promise<Uint8Array> {
  if (typeof data === `string`) {
    return new TextEncoder().encode(data)
  }
  if (data instanceof Uint8Array) {
    return data
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (typeof Blob !== `undefined` && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer())
  }
  return new TextEncoder().encode(String(data ?? ``))
}

function throwDomError(name: string, message: string): never {
  throw new DOMException(message, name)
}

class DesktopFileHandle {
  kind = `file` as const
  name: string
  __docsplusPath: string

  constructor(path: string, name?: string) {
    this.__docsplusPath = path
    this.name = name || path.split(/[\\/]/).filter(Boolean).pop() || path
  }

  async queryPermission() {
    return `granted`
  }

  async requestPermission() {
    return `granted`
  }

  async getFile() {
    const bridge = getDesktopBridge()
    if (!bridge) {
      throw new Error(`Desktop filesystem bridge is unavailable`)
    }
    const bytes = base64ToBytes(await bridge.readBase64(this.__docsplusPath))
    return new File([bytes], this.name, { lastModified: Date.now() })
  }

  async createWritable() {
    const bridge = getDesktopBridge()
    if (!bridge) {
      throw new Error(`Desktop filesystem bridge is unavailable`)
    }
    const chunks: Uint8Array[] = []
    const path = this.__docsplusPath
    return {
      write: async (data: any) => {
        chunks.push(await toUint8Array(data))
      },
      close: async () => {
        const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
        const merged = new Uint8Array(totalLength)
        let offset = 0
        for (const chunk of chunks) {
          merged.set(chunk, offset)
          offset += chunk.length
        }
        await bridge.writeBase64(path, bytesToBase64(merged))
      },
      abort: async () => {
        chunks.length = 0
      },
    }
  }
}

export class DesktopDirectoryHandle {
  kind = `directory` as const
  name: string
  __docsplusPath: string

  constructor(path: string, name?: string) {
    this.__docsplusPath = path
    this.name = name || path.split(/[\\/]/).filter(Boolean).pop() || path
  }

  async queryPermission() {
    return `granted`
  }

  async requestPermission() {
    return `granted`
  }

  async isSameEntry(other: any) {
    return other?.__docsplusPath === this.__docsplusPath
  }

  async getDirectoryHandle(name: string, options: { create?: boolean } = {}) {
    const bridge = getDesktopBridge()
    if (!bridge) {
      throw new Error(`Desktop filesystem bridge is unavailable`)
    }
    const childPath = joinNativePath(this.__docsplusPath, name)
    const kind = await bridge.exists(childPath)
    if (kind === `directory`) {
      return new DesktopDirectoryHandle(childPath, name)
    }
    if (kind === `file`) {
      throwDomError(`TypeMismatchError`, `Path is a file: ${childPath}`)
    }
    if (!options.create) {
      throwDomError(`NotFoundError`, `Directory not found: ${childPath}`)
    }
    await bridge.mkdir(childPath)
    return new DesktopDirectoryHandle(childPath, name)
  }

  async getFileHandle(name: string, options: { create?: boolean } = {}) {
    const bridge = getDesktopBridge()
    if (!bridge) {
      throw new Error(`Desktop filesystem bridge is unavailable`)
    }
    const childPath = joinNativePath(this.__docsplusPath, name)
    const kind = await bridge.exists(childPath)
    if (kind === `file`) {
      return new DesktopFileHandle(childPath, name)
    }
    if (kind === `directory`) {
      throwDomError(`TypeMismatchError`, `Path is a directory: ${childPath}`)
    }
    if (!options.create) {
      throwDomError(`NotFoundError`, `File not found: ${childPath}`)
    }
    await bridge.ensureFile(childPath)
    return new DesktopFileHandle(childPath, name)
  }

  async removeEntry(name: string, options: { recursive?: boolean } = {}) {
    const bridge = getDesktopBridge()
    if (!bridge) {
      throw new Error(`Desktop filesystem bridge is unavailable`)
    }
    const childPath = joinNativePath(this.__docsplusPath, name)
    const kind = await bridge.exists(childPath)
    if (!kind) {
      throwDomError(`NotFoundError`, `Path not found: ${childPath}`)
    }
    await bridge.remove(childPath, !!options.recursive)
  }

  async *values() {
    const bridge = getDesktopBridge()
    if (!bridge) {
      throw new Error(`Desktop filesystem bridge is unavailable`)
    }
    const entries = await bridge.list(this.__docsplusPath)
    for (const entry of entries) {
      const childPath = joinNativePath(this.__docsplusPath, entry.name)
      if (entry.kind === `directory`) {
        yield new DesktopDirectoryHandle(childPath, entry.name) as unknown as any
      }
      else {
        yield new DesktopFileHandle(childPath, entry.name) as unknown as any
      }
    }
  }

  [Symbol.asyncIterator]() {
    return this.values()
  }
}

export function hydrateVaultHandle(handle: any): FileSystemDirectoryHandle {
  if (handle && typeof handle === `object` && typeof handle.__docsplusPath === `string`) {
    return new DesktopDirectoryHandle(handle.__docsplusPath, handle.name) as unknown as FileSystemDirectoryHandle
  }
  return handle as FileSystemDirectoryHandle
}

export async function subscribeVaultFsChanges(
  root: any,
  onChange: () => void,
): Promise<(() => void | Promise<void>) | null> {
  const path = root?.__docsplusPath
  if (typeof path !== `string` || !path) {
    return null
  }

  if (isElectronBridgeAvailable()) {
    const api = (window as any).electronAPI.vaultFs
    if (!api.onChanged || !api.watchDirectory) {
      return null
    }
    api.onChanged(onChange)
    const watching = await api.watchDirectory(path)
    if (!watching) {
      api.offChanged?.()
      return null
    }
    return () => {
      api.offChanged?.()
      void api.unwatchDirectory?.()
    }
  }

  if (isTauriBridgeAvailable()) {
    const eventApi = (window as any).__TAURI__?.event
    if (!eventApi?.listen) {
      return null
    }
    const unlisten = await eventApi.listen(`vault-fs-changed`, () => {
      onChange()
    })
    await invokeTauri(`vault_fs_watch`, { path })
    return async () => {
      await unlisten()
      await invokeTauri(`vault_fs_stop_watch`).catch(() => {})
    }
  }

  return null
}

export async function pickVaultDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  const bridge = getDesktopBridge()
  if (bridge) {
    const picked = await bridge.pickDirectory()
    if (!picked?.path) {
      return null
    }
    return new DesktopDirectoryHandle(picked.path, picked.name) as unknown as FileSystemDirectoryHandle
  }
  if (typeof window !== `undefined` && `showDirectoryPicker` in window) {
    return await window.showDirectoryPicker({
      mode: `readwrite`,
      id: `docsplus-vault`,
      startIn: `documents`,
    })
  }
  throw new Error(`File System Access API is not supported`)
}
