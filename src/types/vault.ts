export interface VaultFileMeta {
  schemaVersion: number
  id: string
  name: string
  createdAt: number
}

export interface VaultRecord extends VaultFileMeta {
  handle: FileSystemDirectoryHandle
  lastOpenedAt: number
}

export type VaultStatus = `ready` | `needs-permission` | `missing` | `error`

export interface VaultSummary extends VaultFileMeta {
  lastOpenedAt: number
  status: VaultStatus
}

export type VaultWorkspace =
  | { kind: `vault`, vaultId: string }
  | { kind: `drafts` }

export interface VaultFsNode {
  name: string
  path: string
  type: `directory` | `file`
  children?: VaultFsNode[]
}

export interface WorkspaceTreeNode {
  name: string
  path: string
  type: `directory` | `file`
  children?: WorkspaceTreeNode[]
}

export interface VaultFolderNode {
  name: string
  path: string
  children: VaultFolderNode[]
}
