import { createTwoFilesPatch } from 'diff'
import { v4 as uuid } from 'uuid'
import { toast } from 'vue-sonner'
import type { Post } from '@/stores'
import { useStore } from '@/stores'
import type {
  TrashEntryKind,
  TrashEntryView,
  VaultFileMeta,
  VaultFolderNode,
  VaultFsNode,
  VaultRecord,
  VaultStatus,
  VaultSummary,
  VaultWorkspace,
  WorkspaceTreeNode,
} from '@/types/vault'
import { addPrefix } from '@/utils'
import { decodeMarkdownAttachmentPath, encodeMarkdownAttachmentPath, splitFileName, validateAttachmentFileName } from '@/utils/attachments'
import { deleteVaultRecord, getAllVaultRecords, putVaultRecord } from '@/utils/vaultDb'
import {
  createVaultDirectory,
  ensureMarkdownExtension,
  generateVaultId,
  getMarkdownTitle,
  joinVaultPath,
  moveVaultPath,
  normalizeVaultPath,
  readVaultBinaryFile,
  readVaultFile,
  readVaultMeta,
  removeVaultPath,
  scanVaultTree,
  splitVaultPath,
  vaultPathExists,
  writeVaultBinaryFile,
  writeVaultFile,
  writeVaultMeta,
} from '@/utils/vaultFs'
import { desktopPathExists, getDraftAssetsDir, getLegacyLocalImageDir, hydrateVaultHandle, isDesktopVaultFsSupported, isVaultFsSupported, listDesktopDirectory, openDesktopPath, pickVaultDirectoryHandle, readDesktopBinaryFile, removeDesktopPath, resolveDesktopChildPath, subscribeVaultFsChanges, toVaultAssetUrl, writeDesktopBinaryFile } from '@/utils/vaultFsAdapter'
import { migrateLegacyData } from '@/utils/vaultMigration'

export interface VaultConflict {
  postId: string
  diffContent: string
  diskContent: string
}

export type VaultGateState = `loading` | `onboarding` | `needs-permission` | `chooser` | `ready`

const DRAFTS_NAMESPACE = `drafts`
const DRAFTS_TRASH_STORAGE_KEY = addPrefix(`drafts_trash_v1`)
const DRAFTS_ASSET_TRASH_STORAGE_KEY = addPrefix(`drafts_asset_trash_v1`)
const TRASH_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const VAULT_TRASH_INDEX_PATH = `.docsplus/trash/index.json`
const ACTIVE_VAULT_KEY = addPrefix(`vault_active_id`)
const ACTIVE_WORKSPACE_KEY = addPrefix(`active_workspace`)

interface VaultTrashRecord {
  id: string
  name: string
  kind: TrashEntryKind
  originalPath: string
  trashPath: string
  deletedAt: number
  batchId?: string
}

interface DraftTrashRecord {
  id: string
  name: string
  kind: `file` | `folder`
  rootId: string
  originalPath: string
  originalParentId: string | null
  deletedAt: number
  posts: Post[]
}

interface DraftAssetTrashRecord {
  id: string
  name: string
  originalPath: string
  trashRelativePath: string
  deletedAt: number
}
const IGNORED_NAME_CHARS = /[\\/:*?"<>|]/

function setActiveWorkspaceStorage(workspace: VaultWorkspace) {
  localStorage.setItem(
    ACTIVE_WORKSPACE_KEY,
    workspace.kind === `drafts` ? `drafts` : `vault:${workspace.vaultId}`,
  )
}

function vaultNamespace(id: string) {
  return `vault__${id}`
}

function sanitizeNodeTitle(value: string): string {
  return value.trim().replace(/\.md$/i, ``)
}

function validateNodeTitle(value: string): string | null {
  const title = sanitizeNodeTitle(value)
  if (!title) {
    return `名称不能为空`
  }
  if (title === `.` || title === `..` || title.startsWith(`.`) || IGNORED_NAME_CHARS.test(title)) {
    return `名称包含非法字符`
  }
  return null
}

function buildAliasedPosts(posts: Post[], aliases?: Map<string, string>): Post[] {
  if (!aliases || aliases.size === 0) {
    return posts
  }
  return posts.map((post) => {
    if (!post.filePath) {
      return post
    }
    let nextPath = post.filePath
    for (const [from, to] of aliases) {
      if (post.filePath === from) {
        nextPath = to
        break
      }
      if (post.filePath.startsWith(`${from}/`)) {
        nextPath = `${to}${post.filePath.slice(from.length)}`
        break
      }
    }
    return nextPath === post.filePath ? post : { ...post, filePath: nextPath }
  })
}

export const useVaultStore = defineStore(`vault`, () => {
  const gate = ref<VaultGateState>(`loading`)
  const workspace = ref<VaultWorkspace>({ kind: `drafts` })
  const vaults = ref<VaultSummary[]>([])
  const pendingVaultId = ref<string | null>(null)
  const gateError = ref(``)
  const isBusy = ref(false)
  const saveAsDialogOpen = ref(false)
  const saveDraftDialogOpen = ref(false)
  const saveDraftDialogDraftId = ref<string | null>(null)
  const createDialogRequest = ref<{ mode: 'file' | 'folder', parentId: string | null, nonce: number } | null>(null)
  const conflict = ref<VaultConflict | null>(null)
  const draftCount = ref(0)
  const legacyImageMigration = ref<{
    phase: `prompt` | `running` | `done`
    vaultId: string
    total: number
    processed: number
    failed: number
  } | null>(null)
  let legacyMigrationPlan: {
    vaultId: string
    oldRoot: string
    draftScanned: boolean
    entries: Array<{ source: `vault` | `draft`, filePath?: string, postId?: string, url: string, relPath: string }>
  } | null = null
  let draftAssetsDirCache: string | null | undefined
  const postSaveStates = ref<Record<string, `dirty` | `saving` | `error`>>({})
  const postSaveErrors = ref<Record<string, string>>({})
  const savedNoticePostId = ref<string | null>(null)
  let savedNoticeTimer: ReturnType<typeof setTimeout> | null = null

  const handles = new Map<string, FileSystemDirectoryHandle>()
  const diskBaselines = new Map<string, string>()
  const beforeSwitchHandlers = new Set<() => Promise<void> | void>()
  let initPromise: Promise<void> | null = null
  let stopVaultFsWatcher: (() => void | Promise<void>) | null = null
  let externalReconcileTimer: ReturnType<typeof setTimeout> | null = null
  let isReconcilingExternal = false
  let pendingExternalReconcile = false

  const isFileSystemAPISupported = computed(() => {
    return isVaultFsSupported()
  })

  const isVaultWorkspace = computed(() => workspace.value.kind === `vault`)
  const isDraftsWorkspace = computed(() => workspace.value.kind === `drafts`)

  const currentVault = computed<VaultSummary | null>(() => {
    if (workspace.value.kind !== `vault`) {
      return null
    }
    const vaultId = workspace.value.vaultId
    return vaults.value.find(vault => vault.id === vaultId) ?? null
  })

  const pendingVault = computed<VaultSummary | null>(() => {
    if (!pendingVaultId.value) {
      return null
    }
    return vaults.value.find(vault => vault.id === pendingVaultId.value) ?? null
  })

  const currentWorkspaceName = computed(() => {
    if (workspace.value.kind === `drafts`) {
      return `草稿区`
    }
    return currentVault.value?.name ?? `仓库`
  })

  const treeNodes = computed<WorkspaceTreeNode[]>(() => {
    const store = useStore()
    const build = (parentId: string | null): WorkspaceTreeNode[] => {
      return store.posts
        .filter(post => (post.parentId ?? null) === parentId)
        .map((post) => {
          const children = post.isFolder ? build(post.id) : undefined
          const name = post.isFolder
            ? post.title
            : (post.title.toLowerCase().endsWith(`.md`) ? post.title : `${post.title}.md`)
          return {
            name,
            path: post.filePath ?? post.path,
            type: post.isFolder ? `directory` : `file`,
            children,
          } satisfies WorkspaceTreeNode
        })
        .sort((a, b) => {
          if (a.type !== b.type) {
            return a.type === `directory` ? -1 : 1
          }
          return a.name.localeCompare(b.name, `zh-CN`)
        })
    }
    return build(null)
  })

  function getCurrentVaultHandle(): FileSystemDirectoryHandle | null {
    if (workspace.value.kind !== `vault`) {
      return null
    }
    return handles.get(workspace.value.vaultId) ?? null
  }

  function getAssetMime(fileName: string): string {
    const ext = fileName.split(`.`).pop()?.toLowerCase() ?? ``
    const map: Record<string, string> = {
      png: `image/png`,
      jpg: `image/jpeg`,
      jpeg: `image/jpeg`,
      gif: `image/gif`,
      webp: `image/webp`,
      svg: `image/svg+xml`,
      bmp: `image/bmp`,
      avif: `image/avif`,
      pdf: `application/pdf`,
      mp3: `audio/mpeg`,
      wav: `audio/wav`,
      ogg: `audio/ogg`,
      m4a: `audio/mp4`,
      aac: `audio/aac`,
      flac: `audio/flac`,
      mp4: `video/mp4`,
      webm: `video/webm`,
      mov: `video/quicktime`,
      m4v: `video/x-m4v`,
      ogv: `video/ogg`,
      zip: `application/zip`,
      json: `application/json`,
      txt: `text/plain`,
    }
    return map[ext] ?? `application/octet-stream`
  }

  function getDateDirName() {
    const now = new Date()
    const year = now.getFullYear()
    const month = String(now.getMonth() + 1).padStart(2, `0`)
    const day = String(now.getDate()).padStart(2, `0`)
    return `${year}-${month}-${day}`
  }

  function getImageExtension(file: File): string {
    const nameExt = file.name.split(`.`).pop()?.toLowerCase() ?? ``
    if (/^[a-z0-9]+$/.test(nameExt) && nameExt.length <= 6) {
      return nameExt === `jpeg` ? `jpg` : nameExt
    }
    const type = (file.type || ``).toLowerCase()
    const map: Record<string, string> = {
      'image/png': `png`,
      'image/jpeg': `jpg`,
      'image/gif': `gif`,
      'image/webp': `webp`,
      'image/svg+xml': `svg`,
      'image/avif': `avif`,
      'image/bmp': `bmp`,
    }
    return map[type] ?? `png`
  }

  async function resolveAvailableAttachmentFileName(fileName: string, kind: `vault` | `drafts`) {
    const dateDir = getDateDirName()
    const { base, ext } = splitFileName(fileName)
    let candidate = fileName
    let index = 0
    while (true) {
      const relativePath = kind === `vault`
        ? joinVaultPath(`assets`, dateDir, candidate)
        : normalizeVaultPath(`draft-assets/${dateDir}/${candidate}`)
      let exists = false
      if (kind === `vault`) {
        const handle = getCurrentVaultHandle()
        if (!handle) {
          throw new Error(`无法访问仓库目录`)
        }
        exists = await vaultPathExists(handle, relativePath, `file`)
      }
      else {
        const draftRoot = await getDraftAssetsRoot()
        if (!draftRoot) {
          throw new Error(`无法访问草稿附件目录`)
        }
        exists = await desktopPathExists(resolveDesktopChildPath(draftRoot, relativePath.replace(/^draft-assets\//, ``)))
      }
      if (!exists) {
        return relativePath
      }
      index++
      candidate = `${base}-${index}${ext}`
    }
  }

  async function saveVaultImage(file: File): Promise<string | null> {
    if (!isDesktopVaultFsSupported() || (workspace.value.kind !== `vault` && workspace.value.kind !== `drafts`)) {
      return null
    }
    let fileName = file.name || `image.${getImageExtension(file)}`
    const validationError = validateAttachmentFileName(fileName)
    if (validationError) {
      throw new Error(validationError)
    }
    const { ext } = splitFileName(fileName)
    if (!ext) {
      fileName = `${fileName}.${getImageExtension(file)}`
    }
    const kind = workspace.value.kind
    const relativePath = await resolveAvailableAttachmentFileName(fileName, kind)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (kind === `vault`) {
      const handle = getCurrentVaultHandle()
      if (!handle) {
        return null
      }
      await writeVaultBinaryFile(handle, relativePath, bytes)
      return relativePath
    }
    const draftRoot = await getDraftAssetsRoot()
    if (!draftRoot) {
      return null
    }
    await writeDesktopBinaryFile(resolveDesktopChildPath(draftRoot, relativePath.replace(/^draft-assets\//, ``)), bytes)
    return relativePath
  }

  async function saveVaultAttachment(file: File): Promise<string | null> {
    if (!isDesktopVaultFsSupported() || (workspace.value.kind !== `vault` && workspace.value.kind !== `drafts`)) {
      return null
    }
    const fileName = file.name || `attachment`
    const validationError = validateAttachmentFileName(fileName)
    if (validationError) {
      throw new Error(validationError)
    }
    const kind = workspace.value.kind
    const relativePath = await resolveAvailableAttachmentFileName(fileName, kind)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (kind === `vault`) {
      const handle = getCurrentVaultHandle()
      if (!handle) {
        return null
      }
      await writeVaultBinaryFile(handle, relativePath, bytes)
      return relativePath
    }
    const draftRoot = await getDraftAssetsRoot()
    if (!draftRoot) {
      return null
    }
    await writeDesktopBinaryFile(resolveDesktopChildPath(draftRoot, relativePath.replace(/^draft-assets\//, ``)), bytes)
    return relativePath
  }

  async function openAttachment(relativePath: string): Promise<boolean> {
    if (!isDesktopVaultFsSupported()) {
      return false
    }
    const cleanPath = relativePath.replace(/^\.\//, ``)
    try {
      if (cleanPath.startsWith(`draft-assets/`)) {
        const draftRoot = await getDraftAssetsRoot()
        if (!draftRoot) {
          return false
        }
        const target = resolveDesktopChildPath(draftRoot, decodeMarkdownAttachmentPath(cleanPath.replace(/^draft-assets\//, ``)))
        return await openDesktopPath(target)
      }
      const handle: any = getCurrentVaultHandle()
      if (!handle?.__docsplusPath) {
        return false
      }
      const target = resolveDesktopChildPath(handle.__docsplusPath, normalizeVaultPath(decodeMarkdownAttachmentPath(cleanPath)))
      return await openDesktopPath(target)
    }
    catch (error) {
      console.error(`Failed to open attachment: ${cleanPath}`, error)
      toast.error(`打开附件失败`)
      return false
    }
  }

  async function readVaultImageFile(relativePath: string): Promise<File | null> {
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return null
    }
    const cleanPath = normalizeVaultPath(decodeMarkdownAttachmentPath(relativePath).replace(/^\.\//, ``))
    const buffer = await readVaultBinaryFile(handle, cleanPath)
    const name = cleanPath.split(`/`).pop() || `image.png`
    return new File([buffer], name, { type: getAssetMime(name) })
  }

  async function inlineVaultImagesInHtml(
    html: string,
    options: { mode?: `data` | `protocol` } = {},
  ): Promise<string> {
    if (!isDesktopVaultFsSupported() || !html.includes(`<img`)) {
      return html
    }
    const mode = options.mode ?? `data`
    const doc = new DOMParser().parseFromString(html, `text/html`)
    const images = Array.from(doc.querySelectorAll(`img`))
    let draftRoot: string | null | undefined
    for (const img of images) {
      // Preview DOM may have been decorated with custom protocol URLs; prefer original path.
      const source = img.getAttribute(`data-vault-src`) || img.getAttribute(`src`) || ``
      if (!source) {
        continue
      }
      const isDraftAsset = source.startsWith(`draft-assets/`)
      if (!isDraftAsset && /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(source)) {
        continue
      }
      try {
        if (mode === `protocol`) {
          let protocolUrl: string | null = null
          if (isDraftAsset) {
            draftRoot = draftRoot === undefined ? await getDraftAssetsRoot() : draftRoot
            if (draftRoot) {
              const cleanPath = normalizeVaultPath(decodeMarkdownAttachmentPath(source).replace(/^draft-assets\//, ``))
              protocolUrl = toVaultAssetUrl(resolveDesktopChildPath(draftRoot, cleanPath))
            }
          }
          else {
            protocolUrl = getVaultImageDisplayUrl(source)
          }
          if (protocolUrl) {
            img.setAttribute(`src`, protocolUrl)
            img.removeAttribute(`data-vault-src`)
          }
          continue
        }
        const file = isDraftAsset
          ? await readDraftAssetFile(source)
          : await readVaultImageFile(source)
        if (!file) {
          continue
        }
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ``
        const chunkSize = 0x8000
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
        }
        img.setAttribute(`src`, `data:${file.type || `image/png`};base64,${btoa(binary)}`)
        img.removeAttribute(`data-vault-src`)
      }
      catch (error) {
        console.warn(`Failed to inline vault image for export: ${source}`, error)
      }
    }
    return doc.documentElement.outerHTML
  }

  const HTML_EXPORT_INLINE_ATTACHMENT_LIMIT = 100 * 1024 * 1024
  const HTML_ATTACHMENT_CLICK_SCRIPT = `
(function () {
  var PREVIEW_MIME = /^(?:audio\\/|video\\/|image\\/|application\\/pdf$)/i;
  var pdfBlobUrls = [];
  function loadPdfEmbeds() {
    var frames = document.querySelectorAll('iframe[data-pdf-data-url]');
    for (var i = 0; i < frames.length; i++) {
      (function (frame) {
        var dataUrl = frame.getAttribute('data-pdf-data-url');
        if (!dataUrl) return;
        frame.removeAttribute('data-pdf-data-url');
        fetch(dataUrl).then(function (res) { return res.blob(); }).then(function (blob) {
          var url = URL.createObjectURL(blob);
          pdfBlobUrls.push(url);
          frame.setAttribute('src', url);
        }).catch(function () {
          frame.setAttribute('src', dataUrl);
        });
      })(frames[i]);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadPdfEmbeds);
  else loadPdfEmbeds();
  window.addEventListener('beforeunload', function () {
    for (var i = 0; i < pdfBlobUrls.length; i++) URL.revokeObjectURL(pdfBlobUrls[i]);
  });
  document.addEventListener('click', function (event) {
    var target = event.target;
    var link = target && target.closest ? target.closest('a.docsplus-attachment-card[data-attachment-inline]') : null;
    if (!link) return;
    event.preventDefault();
    var dataUrl = link.getAttribute('href') || '';
    var name = link.getAttribute('download') || 'attachment';
    if (!/^data:/i.test(dataUrl)) return;
    var mimeMatch = dataUrl.match(/^data:([^;,]+)/i);
    var mime = mimeMatch ? mimeMatch[1] : '';
    if (PREVIEW_MIME.test(mime)) {
      var win = window.open('about:blank', '_blank');
      fetch(dataUrl).then(function (res) { return res.blob(); }).then(function (blob) {
        var url = URL.createObjectURL(blob);
        if (win && !win.closed) win.location.href = url;
        else window.location.href = url;
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      }).catch(function () {
        if (win && !win.closed) win.close();
        var a = document.createElement('a');
        a.href = dataUrl;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      });
      return;
    }
    fetch(dataUrl).then(function (res) { return res.blob(); }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    }).catch(function () {
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  });
})();
`

  function createExportAttachmentCard(doc: Document, name: string) {
    const card = doc.createElement(`span`)
    card.className = `docsplus-attachment-card`
    card.style.cssText = `display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid currentColor;border-radius:6px;font-size:13px;line-height:1.5;letter-spacing:normal;`
    const icon = doc.createElement(`span`)
    icon.textContent = `📎`
    const text = doc.createElement(`span`)
    text.textContent = name
    card.append(icon, text)
    return card
  }

  function replaceEmbedWithExportCard(embed: Element, doc: Document, name: string) {
    const card = createExportAttachmentCard(doc, name)
    let target: Element = embed
    const figure = embed.closest(`figure`)
    if (figure && figure.querySelectorAll(`img, video, audio, [data-attachment-embed]`).length === 1) {
      target = figure
    }
    target.replaceWith(card)
    if (target === embed) {
      const caption = embed.nextElementSibling
      if (caption && caption.tagName.toLowerCase() === `figcaption`) {
        caption.remove()
      }
    }
  }

  function replaceVaultPdfEmbedsForExport(html: string): string {
    if (!html.includes(`<iframe`) || !html.includes(`data-attachment-src`)) {
      return html
    }
    const doc = new DOMParser().parseFromString(html, `text/html`)
    const iframes = Array.from(doc.querySelectorAll(`iframe`))
    let changed = false
    for (const iframe of iframes) {
      const embed = iframe.closest(`[data-attachment-embed][data-attachment-src]`) || iframe.closest(`[data-attachment-src]`)
      if (!embed) {
        continue
      }
      let source = embed.getAttribute(`data-attachment-src`) || iframe.getAttribute(`data-vault-attachment-src`) || ``
      if (!source) {
        const rawSrc = iframe.getAttribute(`src`) || ``
        try {
          const parsed = new URL(rawSrc)
          source = parsed.searchParams.get(`path`) || decodeMarkdownAttachmentPath(parsed.pathname)
        }
        catch {
          source = rawSrc
        }
      }
      if (!source) {
        continue
      }
      const cleanPath = decodeMarkdownAttachmentPath(source.split(/[?#]/)[0])
      const name = cleanPath.split(`/`).pop() || cleanPath
      if (!/\.pdf$/i.test(name)) {
        continue
      }
      replaceEmbedWithExportCard(embed, doc, name)
      changed = true
    }
    return changed ? doc.documentElement.outerHTML : html
  }

  async function readLocalAssetFile(relativePath: string): Promise<File | null> {
    const cleanPath = relativePath.replace(/^\.\//, ``)
    return cleanPath.startsWith(`draft-assets/`)
      ? await readDraftAssetFile(cleanPath)
      : await readVaultImageFile(cleanPath)
  }

  function fileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ``))
      reader.onerror = () => reject(reader.error || new Error(`Failed to read file`))
      reader.readAsDataURL(file)
    })
  }

  function removeLocalAttachmentsForPlatformCopy(doc: Document) {
    const localMediaSelector = [
      `[data-attachment-src]`,
      `[data-attachment-embed]`,
      `[data-vault-attachment-src]`,
      `.docsplus-attachment-card`,
      `img[data-vault-src]`,
      `img[src^="docsplus-file:"]`,
      `img[src^="docsplus:"]`,
    ].join(`, `)
    doc.querySelectorAll(`figure`).forEach((figure) => {
      if (figure.querySelector(localMediaSelector)) {
        figure.remove()
      }
    })
    doc.querySelectorAll(`[data-attachment-src], [data-attachment-embed], [data-vault-attachment-src], .docsplus-attachment-card`).forEach((el) => {
      if (doc.contains(el)) {
        el.remove()
      }
    })
    doc.querySelectorAll(`img`).forEach((img) => {
      const src = img.getAttribute(`src`) || ``
      if (!img.hasAttribute(`data-vault-src`) && !/^(?:docsplus-file|docsplus):/i.test(src) && !/^(?:\.\/)?(?:assets|draft-assets)\//i.test(src)) {
        return
      }
      const figure = img.closest(`figure`)
      if (figure) {
        figure.remove()
      }
      else {
        img.remove()
      }
    })
    doc.querySelectorAll(`p`).forEach((p) => {
      if (!p.textContent?.trim() && p.children.length === 0) {
        p.remove()
      }
    })
  }

  async function inlineVaultAttachmentsInHtml(
    html: string,
    options: { maxInlineBytes?: number } = {},
  ): Promise<string> {
    if (!isDesktopVaultFsSupported()) {
      return html
    }
    if (!html.includes(`data-vault-attachment-src`) && !html.includes(`docsplus-attachment-card`)) {
      return html
    }
    const maxInlineBytes = options.maxInlineBytes ?? HTML_EXPORT_INLINE_ATTACHMENT_LIMIT
    const doc = new DOMParser().parseFromString(html, `text/html`)
    const mediaNodes = Array.from(doc.querySelectorAll(`audio[data-vault-attachment-src], video[data-vault-attachment-src], iframe[data-vault-attachment-src]`))
    const cardNodes = Array.from(doc.querySelectorAll(`.docsplus-attachment-card[data-attachment-src]`))
    if (mediaNodes.length === 0 && cardNodes.length === 0) {
      return html
    }
    let changed = false
    let hasClickableCard = false
    let hasPdfPreview = false
    for (const el of mediaNodes) {
      const source = el.getAttribute(`data-vault-attachment-src`) || ``
      if (!source) {
        continue
      }
      const cleanSource = source.replace(/^\.\//, ``)
      const cleanPath = decodeMarkdownAttachmentPath(cleanSource.split(/[?#]/)[0])
      const name = cleanPath.split(`/`).pop() || cleanPath
      let inlined = false
      try {
        const file = await readLocalAssetFile(cleanSource)
        if (file && file.size <= maxInlineBytes) {
          const dataUrl = await fileToDataUrl(file)
          if (el.tagName.toLowerCase() === `iframe` && /\.pdf$/i.test(name)) {
            el.removeAttribute(`src`)
            el.setAttribute(`data-pdf-data-url`, dataUrl)
            hasPdfPreview = true
          }
          else {
            el.setAttribute(`src`, dataUrl)
          }
          el.removeAttribute(`data-vault-attachment-src`)
          inlined = true
          changed = true
        }
      }
      catch (error) {
        console.warn(`Failed to inline vault attachment for HTML export: ${source}`, error)
      }
      if (inlined) {
        continue
      }
      const embed = el.closest(`[data-attachment-embed][data-attachment-src]`) || el.closest(`[data-attachment-src]`)
      if (embed) {
        replaceEmbedWithExportCard(embed, doc, name)
      }
      else {
        el.replaceWith(createExportAttachmentCard(doc, name))
      }
      changed = true
    }
    for (const card of cardNodes) {
      if (card.tagName.toLowerCase() === `a`) {
        continue
      }
      const source = card.getAttribute(`data-attachment-src`) || ``
      if (!source || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(source)) {
        continue
      }
      const cleanSource = source.replace(/^\.\//, ``)
      if (!/^(?:assets|draft-assets)\//i.test(cleanSource)) {
        continue
      }
      const cleanPath = decodeMarkdownAttachmentPath(cleanSource.split(/[?#]/)[0])
      const name = cleanPath.split(`/`).pop() || cleanPath
      try {
        const file = await readLocalAssetFile(cleanSource)
        if (!file || file.size > maxInlineBytes) {
          continue
        }
        const dataUrl = await fileToDataUrl(file)
        const link = doc.createElement(`a`)
        link.className = card.className
        link.setAttribute(`style`, `${card.getAttribute(`style`) || ``};color:inherit;text-decoration:none;cursor:pointer;`)
        link.setAttribute(`href`, dataUrl)
        link.setAttribute(`download`, name)
        link.setAttribute(`target`, `_blank`)
        link.setAttribute(`rel`, `noopener`)
        link.setAttribute(`data-attachment-inline`, `1`)
        while (card.firstChild) {
          link.appendChild(card.firstChild)
        }
        card.replaceWith(link)
        hasClickableCard = true
        changed = true
      }
      catch (error) {
        console.warn(`Failed to inline vault attachment for HTML export: ${source}`, error)
      }
    }
    if ((hasClickableCard || hasPdfPreview) && !doc.getElementById(`docsplus-attachment-open-script`)) {
      const script = doc.createElement(`script`)
      script.id = `docsplus-attachment-open-script`
      script.textContent = HTML_ATTACHMENT_CLICK_SCRIPT
      doc.body.appendChild(script)
    }
    return changed ? doc.documentElement.outerHTML : html
  }

  function getVaultImageDisplayUrl(relativePath: string): string | null {
    const handle: any = getCurrentVaultHandle()
    if (!handle?.__docsplusPath || workspace.value.kind !== `vault` || !isDesktopVaultFsSupported()) {
      return null
    }
    try {
      const cleanPath = normalizeVaultPath(decodeMarkdownAttachmentPath(relativePath).replace(/^\.\//, ``))
      const absolutePath = resolveDesktopChildPath(handle.__docsplusPath, cleanPath)
      return toVaultAssetUrl(absolutePath)
    }
    catch {
      return null
    }
  }

  async function readDraftAssetFile(relativePath: string): Promise<File | null> {
    const root = await getDraftAssetsRoot()
    if (!root) {
      return null
    }
    const cleanPath = normalizeVaultPath(decodeMarkdownAttachmentPath(relativePath).replace(/^draft-assets\//, ``))
    const absolutePath = resolveDesktopChildPath(root, cleanPath)
    const bytes = await readDesktopBinaryFile(absolutePath)
    if (!bytes) {
      return null
    }
    const name = cleanPath.split(`/`).pop() || `image.png`
    return new File([bytes], name, { type: getAssetMime(name) })
  }

  async function getAttachmentProtocolUrl(relativePath: string): Promise<string | null> {
    if (!isDesktopVaultFsSupported()) {
      return null
    }
    const cleanPath = relativePath.replace(/^\.\//, ``)
    if (cleanPath.startsWith(`draft-assets/`)) {
      const root = await getDraftAssetsRoot()
      if (!root) {
        return null
      }
      const draftRelative = decodeMarkdownAttachmentPath(cleanPath.replace(/^draft-assets\//, ``))
      return toVaultAssetUrl(resolveDesktopChildPath(root, draftRelative))
    }
    if (workspace.value.kind === `vault`) {
      return getVaultImageDisplayUrl(cleanPath)
    }
    return null
  }

  function createMissingAttachmentCard(src: string, name: string) {
    const card = document.createElement(`span`)
    card.setAttribute(`data-attachment-src`, src)
    card.setAttribute(`data-attachment-decorated`, `1`)
    card.setAttribute(`data-attachment-missing`, `1`)
    card.className = `docsplus-attachment-card`
    card.style.cssText = `display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px dashed currentColor;border-radius:6px;font-size:13px;line-height:1.5;letter-spacing:normal;text-decoration:none;cursor:not-allowed;opacity:.65;`
    const icon = document.createElement(`span`)
    icon.textContent = `⚠️`
    const text = document.createElement(`span`)
    text.textContent = `${name}（已被删除）`
    card.append(icon, text)
    return card
  }

  async function isVaultAttachmentMissing(relativePath: string): Promise<boolean> {
    try {
      const cleanPath = normalizeVaultPath(decodeMarkdownAttachmentPath(relativePath).replace(/^\.\//, ``))
      if (cleanPath.startsWith(`draft-assets/`)) {
        const root = await getDraftAssetsRoot()
        if (!root) {
          return true
        }
        const draftRelative = cleanPath.replace(/^draft-assets\//, ``)
        return !(await desktopPathExists(resolveDesktopChildPath(root, draftRelative)))
      }
      if (workspace.value.kind === `vault`) {
        const handle = getCurrentVaultHandle()
        if (!handle) {
          return true
        }
        return !(await vaultPathExists(handle, cleanPath, `file`))
      }
      return false
    }
    catch {
      return false
    }
  }

  function createAttachmentCard(src: string, label: string, unavailable = false) {
    const card = document.createElement(`span`)
    card.setAttribute(`data-attachment-src`, src)
    card.setAttribute(`data-attachment-decorated`, `1`)
    card.className = `docsplus-attachment-card`
    card.style.cssText = `display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px ${unavailable ? `dashed` : `solid`} currentColor;border-radius:6px;font-size:13px;line-height:1.5;letter-spacing:normal;text-decoration:none;cursor:${unavailable ? `not-allowed` : `pointer`};opacity:${unavailable ? `.65` : `1`};`
    const icon = document.createElement(`span`)
    icon.textContent = unavailable ? `⚠️` : `📎`
    const text = document.createElement(`span`)
    text.textContent = unavailable ? `${label}（本地附件仅桌面端支持）` : label
    card.append(icon, text)
    if (!unavailable) {
      card.setAttribute(`data-attachment-open`, src)
    }
    return card
  }

  async function decorateVaultAttachments(root: ParentNode) {
    const nodes = Array.from(root.querySelectorAll(`[data-attachment-src]`))
    if (nodes.length === 0) {
      return
    }
    const desktop = isDesktopVaultFsSupported()
    const missingCache = new Map<string, boolean>()
    for (const el of nodes) {
      if (el.getAttribute(`data-attachment-decorated`)) {
        continue
      }
      const src = el.getAttribute(`data-attachment-src`) || ``
      if (!src) {
        continue
      }
      const name = decodeMarkdownAttachmentPath(src.split(`/`).pop() || src)
      const label = name
      const ext = name.split(`.`).pop()?.toLowerCase() || ``
      const isEmbed = el.hasAttribute(`data-attachment-embed`)

      if (!desktop) {
        const card = createAttachmentCard(src, label, true)
        if (isEmbed) {
          el.replaceChildren(card)
          el.setAttribute(`data-attachment-decorated`, `1`)
        }
        else {
          el.replaceWith(card)
        }
        continue
      }

      if (!missingCache.has(src)) {
        missingCache.set(src, await isVaultAttachmentMissing(src))
      }
      if (missingCache.get(src)) {
        const card = createMissingAttachmentCard(src, label)
        if (isEmbed) {
          el.replaceChildren(card)
          el.setAttribute(`data-attachment-missing`, `1`)
          el.setAttribute(`data-attachment-decorated`, `1`)
        }
        else {
          el.replaceWith(card)
        }
        continue
      }

      const url = await getAttachmentProtocolUrl(src)
      if (!url) {
        const card = createAttachmentCard(src, label, true)
        if (isEmbed) {
          el.replaceChildren(card)
          el.setAttribute(`data-attachment-decorated`, `1`)
        }
        else {
          el.replaceWith(card)
        }
        continue
      }

      if (!isEmbed) {
        el.replaceWith(createAttachmentCard(src, label))
        continue
      }

      let media: HTMLElement | null = null
      if ([`mp3`, `wav`, `ogg`, `m4a`, `aac`, `flac`].includes(ext)) {
        const audio = document.createElement(`audio`)
        audio.controls = true
        audio.src = url
        audio.setAttribute(`data-vault-attachment-src`, src)
        audio.style.cssText = `width:300px;max-width:100%;`
        const wrapper = document.createElement(`div`)
        wrapper.style.cssText = `display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px;width:fit-content;max-width:100%;margin:0 auto;`
        wrapper.appendChild(audio)
        const caption = el.getAttribute(`data-attachment-caption`)?.trim() || ``
        if (caption) {
          const titleEl = document.createElement(`span`)
          titleEl.textContent = caption
          titleEl.style.cssText = `font-size:0.8em;color:#888;line-height:1.4;overflow-wrap:anywhere;`
          wrapper.appendChild(titleEl)
        }
        media = wrapper
      }
      else if ([`mp4`, `webm`, `mov`, `m4v`, `ogv`].includes(ext)) {
        const video = document.createElement(`video`)
        video.controls = true
        video.src = url
        video.setAttribute(`data-vault-attachment-src`, src)
        video.style.cssText = `max-width:100%;max-height:480px;border-radius:6px;`
        media = video
      }
      else if (ext === `pdf`) {
        const wrapper = document.createElement(`div`)
        wrapper.className = `border rounded-md overflow-hidden w-full`
        const bar = document.createElement(`div`)
        bar.className = `flex items-center justify-between gap-2 border-b bg-muted/30 px-2 py-1 text-xs text-muted-foreground`
        const nameEl = document.createElement(`span`)
        nameEl.className = `min-w-0 truncate`
        nameEl.textContent = name
        const actions = document.createElement(`div`)
        actions.className = `flex shrink-0 items-center gap-0.5`
        const renameButton = document.createElement(`button`)
        renameButton.type = `button`
        renameButton.setAttribute(`data-attachment-pdf-action`, `rename`)
        renameButton.setAttribute(`title`, `重命名`)
        renameButton.setAttribute(`aria-label`, `重命名`)
        renameButton.className = `text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-5 items-center justify-center rounded transition-colors`
        renameButton.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`
        const deleteButton = document.createElement(`button`)
        deleteButton.type = `button`
        deleteButton.setAttribute(`data-attachment-pdf-action`, `delete`)
        deleteButton.setAttribute(`title`, `删除`)
        deleteButton.setAttribute(`aria-label`, `删除`)
        deleteButton.className = `text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-5 items-center justify-center rounded transition-colors`
        deleteButton.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`
        actions.append(renameButton, deleteButton)
        bar.append(nameEl, actions)
        const iframe = document.createElement(`iframe`)
        iframe.src = url
        iframe.setAttribute(`data-vault-attachment-src`, src)
        iframe.style.cssText = `display:block;width:100%;height:480px;border:0;`
        iframe.setAttribute(`title`, name)
        wrapper.append(bar, iframe)
        media = wrapper
      }
      else {
        media = createAttachmentCard(src, label)
      }
      el.replaceChildren(media)
      el.setAttribute(`data-attachment-decorated`, `1`)
    }
  }

  async function decorateVaultImages(root: ParentNode) {
    const images = Array.from(root.querySelectorAll(`img`))
    if (!isDesktopVaultFsSupported()) {
      for (const img of images) {
        const original = img.getAttribute(`data-vault-src`) || img.getAttribute(`src`) || ``
        if (!original || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(original)) {
          continue
        }
        if (!/^(?:\.\/)?(?:assets|draft-assets)\//i.test(original)) {
          continue
        }
        const fallback = document.createElement(`span`)
        fallback.className = `docsplus-attachment-card`
        fallback.style.cssText = `display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px dashed currentColor;border-radius:6px;font-size:13px;opacity:.65;`
        fallback.textContent = `⚠️ ${decodeMarkdownAttachmentPath(original.split(`/`).pop() || original)}（本地图片仅桌面端支持）`
        img.replaceWith(fallback)
      }
      return
    }
    if (workspace.value.kind === `vault`) {
      const missingCache = new Map<string, boolean>()
      for (const img of images) {
        const original = img.getAttribute(`data-vault-src`) || img.getAttribute(`src`) || ``
        if (!original || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(original)) {
          continue
        }
        if (!missingCache.has(original)) {
          missingCache.set(original, await isVaultAttachmentMissing(original))
        }
        if (missingCache.get(original)) {
          const name = decodeMarkdownAttachmentPath(original.split(`/`).pop() || original)
          img.replaceWith(createMissingAttachmentCard(original, name))
          continue
        }
        const url = getVaultImageDisplayUrl(original)
        if (!url) {
          continue
        }
        img.setAttribute(`data-vault-src`, original)
        img.setAttribute(`src`, url)
      }
      return
    }
    if (workspace.value.kind !== `drafts`) {
      return
    }
    const draftRoot = await getDraftAssetsRoot()
    if (!draftRoot) {
      return
    }
    for (const img of images) {
      const original = img.getAttribute(`data-vault-src`) || img.getAttribute(`src`) || ``
      if (!original || !original.startsWith(`draft-assets/`)) {
        continue
      }
      const cleanPath = normalizeVaultPath(decodeMarkdownAttachmentPath(original).replace(/^draft-assets\//, ``))
      const absolutePath = resolveDesktopChildPath(draftRoot, cleanPath)
      if (!(await desktopPathExists(absolutePath))) {
        const name = decodeMarkdownAttachmentPath(original.split(`/`).pop() || original)
        img.replaceWith(createMissingAttachmentCard(original, name))
        continue
      }
      const url = toVaultAssetUrl(absolutePath)
      if (!url) {
        continue
      }
      img.setAttribute(`data-vault-src`, original)
      img.setAttribute(`src`, url)
    }
  }

  function updateVaultStatus(id: string, status: VaultStatus) {
    const target = vaults.value.find(vault => vault.id === id)
    if (target) {
      target.status = status
    }
  }

  function clearSavedNoticeTimer() {
    if (savedNoticeTimer) {
      clearTimeout(savedNoticeTimer)
      savedNoticeTimer = null
    }
  }

  function removePostSaveError(postId: string) {
    if (!(postId in postSaveErrors.value)) {
      return
    }
    const next = { ...postSaveErrors.value }
    delete next[postId]
    postSaveErrors.value = next
  }

  function removePostSaveState(postId: string) {
    if (!(postId in postSaveStates.value)) {
      return
    }
    const next = { ...postSaveStates.value }
    delete next[postId]
    postSaveStates.value = next
  }

  function markPostDirty(postId: string) {
    if (!postId) {
      return
    }
    clearSavedNoticeTimer()
    savedNoticePostId.value = null
    postSaveStates.value = { ...postSaveStates.value, [postId]: `dirty` }
    removePostSaveError(postId)
  }

  function markPostSaving(postId: string) {
    if (!postId) {
      return
    }
    clearSavedNoticeTimer()
    savedNoticePostId.value = null
    postSaveStates.value = { ...postSaveStates.value, [postId]: `saving` }
  }

  function markPostSaved(postId: string) {
    if (!postId) {
      return
    }
    removePostSaveState(postId)
    removePostSaveError(postId)
    savedNoticePostId.value = postId
    clearSavedNoticeTimer()
    savedNoticeTimer = setTimeout(() => {
      if (savedNoticePostId.value === postId) {
        savedNoticePostId.value = null
      }
    }, 1400)
  }

  function markPostSaveError(postId: string, message = `保存失败`) {
    if (!postId) {
      return
    }
    clearSavedNoticeTimer()
    savedNoticePostId.value = null
    postSaveStates.value = { ...postSaveStates.value, [postId]: `error` }
    postSaveErrors.value = { ...postSaveErrors.value, [postId]: message }
  }

  function clearPostSaveState(postId: string) {
    removePostSaveState(postId)
    removePostSaveError(postId)
    if (savedNoticePostId.value === postId) {
      savedNoticePostId.value = null
    }
  }

  function hasUnsavedChanges() {
    return Object.keys(postSaveStates.value).length > 0
  }

  function pruneSaveStates(validPostIds: Set<string>) {
    const nextStates: Record<string, `dirty` | `saving` | `error`> = {}
    for (const [postId, state] of Object.entries(postSaveStates.value)) {
      if (validPostIds.has(postId)) {
        nextStates[postId] = state
      }
    }
    postSaveStates.value = nextStates

    const nextErrors: Record<string, string> = {}
    for (const [postId, message] of Object.entries(postSaveErrors.value)) {
      if (validPostIds.has(postId)) {
        nextErrors[postId] = message
      }
    }
    postSaveErrors.value = nextErrors
    if (savedNoticePostId.value && !validPostIds.has(savedNoticePostId.value)) {
      savedNoticePostId.value = null
    }
  }

  async function stopVaultWatcher() {
    if (externalReconcileTimer) {
      clearTimeout(externalReconcileTimer)
      externalReconcileTimer = null
    }
    const cleanup = stopVaultFsWatcher
    stopVaultFsWatcher = null
    if (cleanup) {
      try {
        await cleanup()
      }
      catch (error) {
        console.error(`Failed to stop vault filesystem watcher:`, error)
      }
    }
  }

  const LEGACY_DRAFT_MIGRATION_KEY = addPrefix(`legacy_local_image_migration_draft_v1`)
  const LEGACY_URL_REGEX = /http:\/\/127\.0\.0\.1:\d+\/static\/([^\s)"'<>]+)/g

  function legacyMigrationMarkerKey(vaultId: string) {
    return addPrefix(`legacy_local_image_migration_v1_${vaultId}`)
  }

  async function getDraftAssetsRoot() {
    if (draftAssetsDirCache !== undefined) {
      return draftAssetsDirCache
    }
    draftAssetsDirCache = await getDraftAssetsDir()
    return draftAssetsDirCache
  }

  async function resolveLegacyLocalImageRoot() {
    let oldRoot = ``
    try {
      const legacyConfig = JSON.parse(localStorage.getItem(`localConfig`) || `{}`)
      oldRoot = typeof legacyConfig.imagePath === `string` ? legacyConfig.imagePath.trim() : ``
    }
    catch {
      oldRoot = ``
    }
    if (!oldRoot) {
      oldRoot = await getLegacyLocalImageDir() || ``
    }
    return oldRoot
  }

  async function collectLegacyDraftEntries() {
    const store = useStore()
    const snapshot = store.readNamespaceSnapshot(DRAFTS_NAMESPACE)
    const entries: Array<{ source: `draft`, postId: string, url: string, relPath: string }> = []
    for (const post of snapshot.posts) {
      if (post.isFolder) {
        continue
      }
      for (const match of (post.content || ``).matchAll(LEGACY_URL_REGEX)) {
        const url = match[0]
        const relPath = match[1]
        if (entries.some(entry => entry.postId === post.id && entry.url === url)) {
          continue
        }
        entries.push({ source: `draft`, postId: post.id, url, relPath })
      }
    }
    return entries
  }

  async function detectLegacyImageMigration(vaultId: string) {
    if (!isDesktopVaultFsSupported()) {
      return
    }
    const markerKey = legacyMigrationMarkerKey(vaultId)
    const vaultAlreadyDone = localStorage.getItem(markerKey) === `done`
    const draftAlreadyDone = localStorage.getItem(LEGACY_DRAFT_MIGRATION_KEY) === `done`
    if (vaultAlreadyDone && draftAlreadyDone) {
      return
    }
    const handle = handles.get(vaultId)
    if (!handle) {
      return
    }
    const oldRoot = await resolveLegacyLocalImageRoot()
    if (!oldRoot) {
      return
    }
    if (!(await desktopPathExists(oldRoot))) {
      localStorage.setItem(markerKey, `done`)
      localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `done`)
      return
    }

    const store = useStore()
    const entries: Array<{ source: `vault` | `draft`, filePath?: string, postId?: string, url: string, relPath: string }> = []
    if (!vaultAlreadyDone) {
      for (const post of store.posts) {
        if (post.isFolder || !post.filePath) {
          continue
        }
        let content = ``
        try {
          content = await readVaultFile(handle, post.filePath)
        }
        catch {
          continue
        }
        for (const match of content.matchAll(LEGACY_URL_REGEX)) {
          const url = match[0]
          const relPath = match[1]
          if (entries.some(entry => entry.source === `vault` && entry.filePath === post.filePath && entry.url === url)) {
            continue
          }
          entries.push({ source: `vault`, filePath: post.filePath, url, relPath })
        }
      }
    }
    if (!draftAlreadyDone) {
      entries.push(...await collectLegacyDraftEntries())
    }

    if (entries.length === 0) {
      localStorage.setItem(markerKey, `done`)
      localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `done`)
      return
    }
    if (!vaultAlreadyDone) {
      localStorage.setItem(markerKey, `pending`)
    }
    if (!draftAlreadyDone) {
      localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `pending`)
    }
    legacyMigrationPlan = {
      vaultId,
      oldRoot: oldRoot.replace(/[\\/]+$/, ``),
      draftScanned: !draftAlreadyDone,
      entries,
    }
    legacyImageMigration.value = {
      phase: `prompt`,
      vaultId,
      total: entries.length,
      processed: 0,
      failed: 0,
    }
  }

  async function detectLegacyDraftImageMigration() {
    if (!isDesktopVaultFsSupported() || legacyImageMigration.value) {
      return
    }
    if (localStorage.getItem(LEGACY_DRAFT_MIGRATION_KEY) === `done`) {
      return
    }
    const oldRoot = await resolveLegacyLocalImageRoot()
    if (!oldRoot) {
      return
    }
    if (!(await desktopPathExists(oldRoot))) {
      localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `done`)
      return
    }
    const draftEntries = await collectLegacyDraftEntries()
    if (draftEntries.length === 0) {
      localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `done`)
      return
    }
    localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `pending`)
    legacyMigrationPlan = {
      vaultId: ``,
      oldRoot: oldRoot.replace(/[\\/]+$/, ``),
      draftScanned: true,
      entries: draftEntries,
    }
    legacyImageMigration.value = {
      phase: `prompt`,
      vaultId: ``,
      total: draftEntries.length,
      processed: 0,
      failed: 0,
    }
  }

  function updateLegacyMigrationState(patch: Partial<NonNullable<typeof legacyImageMigration.value>>) {
    if (legacyImageMigration.value) {
      legacyImageMigration.value = { ...legacyImageMigration.value, ...patch }
    }
  }

  async function startLegacyImageMigration() {
    const plan = legacyMigrationPlan
    if (!plan || legacyImageMigration.value?.phase !== `prompt`) {
      return
    }
    const handle = plan.vaultId ? handles.get(plan.vaultId) : null
    if (plan.entries.some(entry => entry.source === `vault`) && !handle) {
      return
    }
    updateLegacyMigrationState({ phase: `running`, processed: 0, failed: 0 })
    try {
      const store = useStore()
      const changedVaultFiles = new Map<string, string>()
      const originalVaultFiles = new Map<string, string>()
      const changedDraftContents = new Map<string, string>()
      const originalDraftContents = new Map<string, string>()
      if (plan.entries.some(entry => entry.source === `draft`)) {
        const snapshot = store.readNamespaceSnapshot(DRAFTS_NAMESPACE)
        for (const post of snapshot.posts) {
          if (!post.isFolder) {
            originalDraftContents.set(post.id, post.content || ``)
          }
        }
      }
      let draftAssetsRoot: string | null = null

      for (const entry of plan.entries) {
        const oldImagePath = `${plan.oldRoot}/${entry.relPath.replace(/^\/+/, ``)}`
        const bytes = await readDesktopBinaryFile(oldImagePath)
        if (!bytes) {
          updateLegacyMigrationState({ failed: legacyImageMigration.value!.failed + 1, processed: legacyImageMigration.value!.processed + 1 })
          continue
        }
        try {
          if (entry.source === `vault` && handle && entry.filePath) {
            const targetPath = joinVaultPath(`assets`, entry.relPath)
            await writeVaultBinaryFile(handle, targetPath, bytes)
            if (!originalVaultFiles.has(entry.filePath)) {
              originalVaultFiles.set(entry.filePath, await readVaultFile(handle, entry.filePath))
            }
            const currentContent = changedVaultFiles.get(entry.filePath) ?? originalVaultFiles.get(entry.filePath) ?? ``
            changedVaultFiles.set(entry.filePath, currentContent.split(entry.url).join(encodeMarkdownAttachmentPath(targetPath)))
          }
          else if (entry.source === `draft` && entry.postId) {
            draftAssetsRoot = draftAssetsRoot ?? await getDraftAssetsRoot()
            if (!draftAssetsRoot) {
              throw new Error(`draft assets directory unavailable`)
            }
            const relativeTarget = normalizeVaultPath(`draft-assets/${entry.relPath}`)
            const absoluteTarget = resolveDesktopChildPath(draftAssetsRoot, normalizeVaultPath(entry.relPath))
            await writeDesktopBinaryFile(absoluteTarget, new Uint8Array(bytes))
            const currentContent = changedDraftContents.get(entry.postId) ?? originalDraftContents.get(entry.postId) ?? ``
            changedDraftContents.set(entry.postId, currentContent.split(entry.url).join(encodeMarkdownAttachmentPath(relativeTarget)))
          }
        }
        catch (error) {
          console.error(`Failed to migrate legacy image:`, entry.url, error)
          updateLegacyMigrationState({ failed: legacyImageMigration.value!.failed + 1 })
        }
        updateLegacyMigrationState({ processed: legacyImageMigration.value!.processed + 1 })
      }

      if (handle) {
        for (const [filePath, content] of changedVaultFiles) {
          await writeVaultFile(handle, filePath, content)
        }
      }
      if (changedDraftContents.size > 0) {
        const snapshot = store.readNamespaceSnapshot(DRAFTS_NAMESPACE)
        const updatedPosts = snapshot.posts.map((post) => {
          const content = changedDraftContents.get(post.id)
          return content === undefined ? post : { ...post, content }
        })
        store.writeNamespaceSnapshot(DRAFTS_NAMESPACE, {
          ...snapshot,
          posts: updatedPosts,
        })
        if (workspace.value.kind === `drafts`) {
          for (const [postId, content] of changedDraftContents) {
            store.syncFileToPost(postId, content)
          }
          store.persistWorkspace()
          updateDraftCount()
        }
      }

      if (plan.vaultId) {
        localStorage.setItem(legacyMigrationMarkerKey(plan.vaultId), `done`)
      }
      if (plan.draftScanned) {
        localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `done`)
      }
      updateLegacyMigrationState({ phase: `done` })
      if (handle && changedVaultFiles.size > 0) {
        await refreshVault()
      }
    }
    catch (error) {
      console.error(`Legacy image migration failed:`, error)
      if (plan.vaultId) {
        localStorage.setItem(legacyMigrationMarkerKey(plan.vaultId), `pending`)
      }
      localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `pending`)
      toast.error(`旧本地图床图片迁移失败`)
      legacyImageMigration.value = null
    }
  }

  function deferLegacyImageMigration() {
    const plan = legacyMigrationPlan
    if (plan) {
      if (plan.vaultId) {
        localStorage.setItem(legacyMigrationMarkerKey(plan.vaultId), `pending`)
      }
      if (plan.draftScanned) {
        localStorage.setItem(LEGACY_DRAFT_MIGRATION_KEY, `pending`)
      }
    }
    legacyImageMigration.value = null
    legacyMigrationPlan = null
  }

  function closeLegacyImageMigrationDialog() {
    legacyImageMigration.value = null
    legacyMigrationPlan = null
  }

  async function startVaultWatcher() {
    await stopVaultWatcher()
    const handle: any = getCurrentVaultHandle()
    if (!handle?.__docsplusPath) {
      return
    }
    try {
      stopVaultFsWatcher = await subscribeVaultFsChanges(handle, () => {
        scheduleExternalReconcile()
      })
    }
    catch (error) {
      console.error(`Failed to start vault filesystem watcher:`, error)
    }
  }

  function getWorkspaceTreeSignature() {
    const store = useStore()
    return store.posts
      .filter(post => !!post.filePath)
      .map(post => `${post.isFolder ? `d` : `f`}:${post.filePath}`)
      .sort()
      .join(`\n`)
  }

  function getDiskTreeSignature(nodes: VaultFsNode[], prefix = ``): string[] {
    const result: string[] = []
    for (const node of nodes) {
      const path = prefix ? `${prefix}/${node.name}` : node.name
      result.push(`${node.type === `directory` ? `d` : `f`}:${path}`)
      if (node.children?.length) {
        result.push(...getDiskTreeSignature(node.children, path))
      }
    }
    return result
  }

  function scheduleExternalReconcile() {
    if (externalReconcileTimer) {
      clearTimeout(externalReconcileTimer)
    }
    externalReconcileTimer = setTimeout(() => {
      externalReconcileTimer = null
      void reconcileExternalChanges()
    }, 350)
  }

  async function reconcileExternalChanges() {
    if (isReconcilingExternal) {
      pendingExternalReconcile = true
      return
    }
    if (gate.value !== `ready` || workspace.value.kind !== `vault` || conflict.value || isBusy.value) {
      return
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return
    }
    isReconcilingExternal = true
    try {
      const store = useStore()
      const currentPost = store.getPostById(store.currentPostId)
      if (currentPost && !currentPost.isFolder && currentPost.filePath && store.editor) {
        const editorContent = toRaw(store.editor).getValue()
        if (editorContent !== currentPost.content) {
          currentPost.content = editorContent
          await writePostContent(currentPost, editorContent)
        }
      }
      await flushBeforeSwitch()
      await checkCurrentExternalChange({ silent: true })
      if (conflict.value) {
        return
      }

      let diskNodes: VaultFsNode[]
      try {
        diskNodes = await scanVaultTree(handle)
      }
      catch (error: any) {
        if (error?.name === `NotFoundError`) {
          const vaultId = workspace.value.kind === `vault` ? workspace.value.vaultId : ``
          if (vaultId) {
            updateVaultStatus(vaultId, `missing`)
          }
        }
        return
      }
      const diskSignature = getDiskTreeSignature(diskNodes).sort().join(`\n`)
      if (diskSignature !== getWorkspaceTreeSignature()) {
        if (isBusy.value || conflict.value) {
          return
        }
        await refreshVault()
      }
    }
    catch (error) {
      console.error(`Failed to reconcile external vault changes:`, error)
    }
    finally {
      isReconcilingExternal = false
      if (pendingExternalReconcile) {
        pendingExternalReconcile = false
        scheduleExternalReconcile()
      }
    }
  }

  function updateDraftCount() {
    const snapshot = readDraftsSnapshot()
    draftCount.value = snapshot.posts.filter(post => !post.isFolder).length
  }

  function readDraftsSnapshot() {
    const store = useStore()
    if (workspace.value.kind === `drafts`) {
      store.persistWorkspace()
    }
    return store.readNamespaceSnapshot(DRAFTS_NAMESPACE)
  }

  function onBeforeWorkspaceSwitch(handler: () => Promise<void> | void) {
    beforeSwitchHandlers.add(handler)
    return () => beforeSwitchHandlers.delete(handler)
  }

  async function flushBeforeSwitch() {
    for (const handler of beforeSwitchHandlers) {
      try {
        await handler()
      }
      catch (error) {
        console.error(`Failed to flush pending writes before switching workspace:`, error)
      }
    }
  }

  function getByPathMap(posts: Post[], aliases?: Map<string, string>) {
    const map = new Map<string, Post>()
    for (const post of buildAliasedPosts(posts, aliases)) {
      if (!post.filePath) {
        continue
      }
      map.set(`${post.isFolder ? `d` : `f`}:${post.filePath}`, post)
    }
    return map
  }

  async function buildVaultPosts(
    handle: FileSystemDirectoryHandle,
    vaultId: string,
    existingPosts: Post[],
    options: { aliases?: Map<string, string> } = {},
  ): Promise<Post[]> {
    const tree = await scanVaultTree(handle)
    const existingMap = getByPathMap(existingPosts, options.aliases)
    const result: Post[] = []
    const now = Date.now()

    // Reset baselines because vault contents are lazily loaded on demand.
    for (const key of [...diskBaselines.keys()]) {
      if (key.startsWith(`${vaultId}:`)) {
        diskBaselines.delete(key)
      }
    }

    const walk = async (nodes: VaultFsNode[], parentId: string | null): Promise<void> => {
      for (const node of nodes) {
        const isFolder = node.type === `directory`
        const key = `${isFolder ? `d` : `f`}:${node.path}`
        const existing = existingMap.get(key)
        let title = isFolder ? node.name : getMarkdownTitle(node.name)
        if (!isFolder && /\.md$/i.test(title)) {
          title = getMarkdownTitle(title)
        }
        const parent = parentId ? result.find(post => post.id === parentId) : null
        const path = parent ? `${parent.path}/${title}` : title

        if (isFolder) {
          const post: Post = {
            id: existing?.id ?? uuid(),
            title,
            content: ``,
            path,
            history: [],
            createDatetime: existing?.createDatetime ?? new Date(now),
            updateDatetime: existing?.updateDatetime ?? new Date(now),
            parentId,
            isFolder: true,
            vaultId,
            filePath: node.path,
            collapsed: existing?.collapsed ?? false,
            contentLoaded: false,
          }
          result.push(post)
          await walk(node.children ?? [], post.id)
        }
        else {
          result.push({
            id: existing?.id ?? uuid(),
            title,
            content: ``,
            path,
            history: [],
            createDatetime: existing?.createDatetime ?? new Date(now),
            updateDatetime: existing?.updateDatetime ?? new Date(now),
            parentId,
            isFolder: false,
            vaultId,
            filePath: node.path,
            contentLoaded: false,
          })
        }
      }
    }

    await walk(tree, null)
    return result
  }

  async function loadVaultPostContent(post: Post): Promise<boolean> {
    if (workspace.value.kind !== `vault` || post.isFolder || !post.filePath) {
      return false
    }
    if (post.contentLoaded) {
      return true
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    try {
      const content = await readVaultFile(handle, post.filePath)
      post.content = content
      post.contentLoaded = true
      post.history = [{ datetime: new Date().toLocaleString(`zh-CN`), content }]
      diskBaselines.set(`${workspace.value.vaultId}:${post.filePath}`, content)
      return true
    }
    catch (error: any) {
      if (error?.name === `NotFoundError`) {
        toast.error(`文件不存在或已被移动`)
      }
      else {
        console.error(`Failed to read vault file: ${post.filePath}`, error)
      }
      return false
    }
  }

  async function ensureVaultPostLoaded(postOrId: string | Post): Promise<boolean> {
    const store = useStore()
    const post = typeof postOrId === `string` ? store.getPostById(postOrId) : postOrId
    if (!post || post.isFolder) {
      return false
    }
    if (post.contentLoaded) {
      return true
    }
    const ok = await loadVaultPostContent(post)
    if (ok && store.currentPostId === post.id) {
      store.syncFileToPost(post.id, post.content)
    }
    return ok
  }

  async function ensureCurrentVaultPostLoaded(): Promise<boolean> {
    return await ensureVaultPostLoaded(useStore().currentPostId)
  }

  async function checkHandleStatus(record: { handle: FileSystemDirectoryHandle }): Promise<VaultStatus> {
    try {
      const permission = await record.handle.queryPermission({ mode: `readwrite` })
      if (permission === `granted`) {
        return `ready`
      }
      return `needs-permission`
    }
    catch {
      return `missing`
    }
  }

  async function refreshVaultStatuses(records: VaultRecord[]) {
    for (const record of records) {
      const status = await checkHandleStatus(record)
      updateVaultStatus(record.id, status)
    }
  }

  async function ensureVaultMetadata(record: VaultRecord) {
    try {
      const meta = await readVaultMeta(record.handle)
      if (meta) {
        return meta
      }
    }
    catch (error) {
      console.warn(`Failed to read vault metadata:`, error)
    }
    const meta: VaultFileMeta = {
      schemaVersion: 1,
      id: record.id,
      name: record.name,
      createdAt: record.createdAt,
    }
    try {
      await writeVaultMeta(record.handle, meta)
    }
    catch (error) {
      console.warn(`Failed to write vault metadata:`, error)
    }
    return meta
  }

  async function openVault(id: string, options: { fromGesture?: boolean, selectPath?: string | null } = {}): Promise<boolean> {
    const summary = vaults.value.find(vault => vault.id === id)
    const handle = handles.get(id)
    if (!summary || !handle) {
      gateError.value = `仓库记录不存在`
      return false
    }

    try {
      const status = await checkHandleStatus({ handle })
      if (status === `missing`) {
        updateVaultStatus(id, `missing`)
        gateError.value = `仓库文件夹无法访问`
        return false
      }
      if (status === `needs-permission`) {
        if (!options.fromGesture) {
          pendingVaultId.value = id
          updateVaultStatus(id, `needs-permission`)
          return false
        }
        const permission = await handle.requestPermission({ mode: `readwrite` })
        if (permission !== `granted`) {
          updateVaultStatus(id, `needs-permission`)
          gateError.value = `未授予文件夹访问权限`
          return false
        }
      }

      const records = await getAllVaultRecords()
      const storedRecord = records.find(item => item.id === id)
      const record: VaultRecord = storedRecord
        ? { ...storedRecord, handle }
        : {
            schemaVersion: 1,
            id: summary.id,
            name: summary.name,
            createdAt: summary.createdAt,
            lastOpenedAt: summary.lastOpenedAt,
            handle,
          }
      await ensureVaultMetadata(record)

      const store = useStore()
      const namespace = vaultNamespace(id)
      const snapshot = store.readNamespaceSnapshot(namespace)
      const nextPosts = await buildVaultPosts(handle, id, snapshot.posts)

      await flushBeforeSwitch()
      localStorage.setItem(ACTIVE_VAULT_KEY, id)
      record.handle = handle
      record.lastOpenedAt = Date.now()
      await putVaultRecord(record).catch(error => console.warn(`Failed to update vault record:`, error))
      summary.lastOpenedAt = record.lastOpenedAt

      workspace.value = { kind: `vault`, vaultId: id }
      setActiveWorkspaceStorage(workspace.value)
      conflict.value = null
      savedNoticePostId.value = null
      store.loadWorkspace(namespace)
      const selectedPost = options.selectPath
        ? nextPosts.find(post => !post.isFolder && post.filePath === options.selectPath)
        : undefined
      store.replaceWorkspacePosts(nextPosts, selectedPost?.id ?? snapshot.currentPostId)
      await ensureCurrentVaultPostLoaded()
      updateVaultStatus(id, `ready`)
      pendingVaultId.value = null
      gateError.value = ``
      await startVaultWatcher()
      void cleanupExpiredVaultTrash(handle)
      startTrashCleanupTimer()
      void detectLegacyImageMigration(id)
      return true
    }
    catch (error: any) {
      console.error(`Failed to open vault:`, error)
      if (error?.name === `NotFoundError`) {
        updateVaultStatus(id, `missing`)
        gateError.value = `仓库文件夹不存在或已被移动`
      }
      else {
        updateVaultStatus(id, `error`)
        gateError.value = error?.message || `打开仓库失败`
      }
      toast.error(gateError.value)
      return false
    }
  }

  async function init() {
    if (initPromise) {
      return initPromise
    }
    initPromise = (async () => {
      gate.value = `loading`
      try {
        await migrateLegacyData()
        void cleanupExpiredDraftTrash()
        startTrashCleanupTimer()
        const rawRecords = await getAllVaultRecords().catch((error) => {
          console.error(`Failed to read vault records:`, error)
          return [] as VaultRecord[]
        })
        const records = rawRecords.map(record => ({
          ...record,
          handle: hydrateVaultHandle(record.handle),
        }))
        handles.clear()
        for (const record of records) {
          handles.set(record.id, record.handle)
        }
        vaults.value = records.map(record => ({
          schemaVersion: record.schemaVersion ?? 1,
          id: record.id,
          name: record.name,
          createdAt: record.createdAt,
          lastOpenedAt: record.lastOpenedAt,
          status: `ready`,
        }))
        await refreshVaultStatuses(records)
        updateDraftCount()

        const store = useStore()
        if (!isFileSystemAPISupported.value) {
          workspace.value = { kind: `drafts` }
          setActiveWorkspaceStorage(workspace.value)
          store.loadWorkspace(DRAFTS_NAMESPACE)
          updateDraftCount()
          gate.value = `ready`
          return
        }

        const activeWorkspaceRaw = localStorage.getItem(ACTIVE_WORKSPACE_KEY) || ``
        if (activeWorkspaceRaw === `drafts`) {
          workspace.value = { kind: `drafts` }
          store.loadWorkspace(DRAFTS_NAMESPACE)
          updateDraftCount()
          gate.value = `ready`
          return
        }

        if (vaults.value.length === 0) {
          gate.value = `onboarding`
          return
        }

        const activeId = activeWorkspaceRaw.startsWith(`vault:`)
          ? activeWorkspaceRaw.slice(`vault:`.length)
          : (localStorage.getItem(ACTIVE_VAULT_KEY) || ``)
        const activeVault = activeId ? vaults.value.find(vault => vault.id === activeId) : undefined
        if (!activeVault) {
          gate.value = `chooser`
          return
        }
        if (activeVault.status === `needs-permission`) {
          pendingVaultId.value = activeVault.id
          gate.value = `needs-permission`
          return
        }
        if (activeVault.status !== `ready`) {
          pendingVaultId.value = activeVault.id
          gateError.value = activeVault.status === `missing`
            ? `仓库文件夹不存在或已被移动`
            : `仓库暂时无法访问`
          gate.value = `chooser`
          return
        }
        const ok = await openVault(activeVault.id, { fromGesture: false })
        gate.value = ok ? `ready` : `chooser`
      }
      catch (error: any) {
        console.error(`Failed to initialize vault store:`, error)
        gateError.value = error?.message || `初始化失败`
        gate.value = `onboarding`
      }
    })()
    return initPromise
  }

  async function unlockPendingVault() {
    const id = pendingVaultId.value
    if (!id || isBusy.value) {
      return false
    }
    isBusy.value = true
    try {
      const ok = await openVault(id, { fromGesture: true })
      if (ok) {
        gate.value = `ready`
      }
      return ok
    }
    finally {
      isBusy.value = false
    }
  }

  async function switchToVault(id: string) {
    if (isBusy.value) {
      return false
    }
    isBusy.value = true
    try {
      const previousWorkspace = workspace.value
      const ok = await openVault(id, { fromGesture: true })
      if (!ok) {
        // Keep the previous workspace untouched if opening failed.
        if (gate.value === `ready`) {
          workspace.value = previousWorkspace
        }
        return false
      }
      gate.value = `ready`
      return true
    }
    finally {
      isBusy.value = false
    }
  }

  async function enterDraftsInternal() {
    await stopVaultWatcher()
    await flushBeforeSwitch()
    const store = useStore()
    workspace.value = { kind: `drafts` }
    setActiveWorkspaceStorage(workspace.value)
    store.loadWorkspace(DRAFTS_NAMESPACE)
    updateDraftCount()
    gate.value = `ready`
    gateError.value = ``
    conflict.value = null
    savedNoticePostId.value = null
    void cleanupExpiredDraftTrash()
    startTrashCleanupTimer()
    void detectLegacyDraftImageMigration()
    return true
  }

  async function enterDrafts() {
    if (isBusy.value) {
      return false
    }
    isBusy.value = true
    try {
      return await enterDraftsInternal()
    }
    finally {
      isBusy.value = false
    }
  }

  async function pickVaultDirectory(): Promise<{ handle: FileSystemDirectoryHandle, meta: VaultFileMeta | null } | null> {
    if (!isFileSystemAPISupported.value) {
      toast.error(`当前环境不支持本地文件系统访问`)
      return null
    }
    try {
      isBusy.value = true
      const handle = await pickVaultDirectoryHandle()
      if (!handle) {
        return null
      }
      let permission = await handle.queryPermission({ mode: `readwrite` })
      if (permission !== `granted`) {
        permission = await handle.requestPermission({ mode: `readwrite` })
      }
      if (permission !== `granted`) {
        toast.error(`未授予文件夹访问权限`)
        return null
      }
      const meta = await readVaultMeta(handle).catch(() => null)
      return { handle, meta }
    }
    catch (error: any) {
      if (error?.name !== `AbortError`) {
        console.error(`Failed to pick vault directory:`, error)
        toast.error(`选择文件夹失败: ${error?.message ?? `未知错误`}`)
      }
      return null
    }
    finally {
      isBusy.value = false
    }
  }

  async function addPickedVault(handle: FileSystemDirectoryHandle) {
    if (isBusy.value) {
      return false
    }
    isBusy.value = true
    try {
      let meta = await readVaultMeta(handle).catch(() => null)
      let existingId = ``
      let existingHandleSame = false
      for (const vault of vaults.value) {
        const existingHandle = handles.get(vault.id)
        if (!existingHandle) {
          continue
        }
        try {
          if (await existingHandle.isSameEntry(handle)) {
            existingId = vault.id
            existingHandleSame = true
            break
          }
        }
        catch {
          // Ignore stale handles.
        }
      }
      if (!existingId && meta) {
        const byId = vaults.value.find(vault => vault.id === meta!.id)
        if (byId) {
          existingId = byId.id
        }
      }

      if (existingId) {
        if (!existingHandleSame) {
          const record = await getAllVaultRecords()
          const oldRecord = record.find(item => item.id === existingId)
          if (oldRecord) {
            oldRecord.handle = handle
            await putVaultRecord(oldRecord)
            handles.set(existingId, handle)
          }
        }
        const ok = await openVault(existingId, { fromGesture: true })
        if (ok) {
          gate.value = `ready`
        }
        return ok
      }

      const now = Date.now()
      const vaultId = meta?.id ?? generateVaultId()
      const name = meta?.name || handle.name || `Vault`
      if (!meta) {
        meta = {
          schemaVersion: 1,
          id: vaultId,
          name,
          createdAt: now,
        }
        await writeVaultMeta(handle, meta)
      }
      const record: VaultRecord = {
        ...meta,
        handle,
        lastOpenedAt: now,
      }
      await putVaultRecord(record)
      handles.set(vaultId, handle)
      vaults.value.push({
        ...meta,
        lastOpenedAt: now,
        status: `ready`,
      })
      const ok = await openVault(vaultId, { fromGesture: true })
      if (ok) {
        gate.value = `ready`
      }
      return ok
    }
    catch (error: any) {
      console.error(`Failed to add vault:`, error)
      toast.error(`创建仓库失败: ${error?.message ?? `未知错误`}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function getVaultFolderTree(
    vaultId: string,
    options: { requestPermission?: boolean } = {},
  ): Promise<{ ok: boolean, status: VaultStatus, tree: VaultFolderNode[] }> {
    const summary = vaults.value.find(vault => vault.id === vaultId)
    const handle = handles.get(vaultId)
    if (!summary || !handle) {
      return { ok: false, status: `missing`, tree: [] }
    }
    try {
      let status = await checkHandleStatus({ handle })
      if (status === `missing`) {
        updateVaultStatus(vaultId, `missing`)
        return { ok: false, status, tree: [] }
      }
      if (status === `needs-permission`) {
        if (!options.requestPermission) {
          updateVaultStatus(vaultId, `needs-permission`)
          return { ok: false, status, tree: [] }
        }
        const permission = await handle.requestPermission({ mode: `readwrite` })
        if (permission !== `granted`) {
          updateVaultStatus(vaultId, `needs-permission`)
          return { ok: false, status: `needs-permission`, tree: [] }
        }
        status = `ready`
      }

      const rawTree = await scanVaultTree(handle)
      const filterFolders = (nodes: VaultFsNode[]): VaultFolderNode[] => {
        return nodes
          .filter(node => node.type === `directory`)
          .map(node => ({
            name: node.name,
            path: node.path,
            children: filterFolders(node.children ?? []),
          }))
      }
      updateVaultStatus(vaultId, `ready`)
      return { ok: true, status, tree: filterFolders(rawTree) }
    }
    catch (error: any) {
      console.error(`Failed to load vault folder tree:`, error)
      if (error?.name === `NotFoundError`) {
        updateVaultStatus(vaultId, `missing`)
        return { ok: false, status: `missing`, tree: [] }
      }
      updateVaultStatus(vaultId, `error`)
      return { ok: false, status: `error`, tree: [] }
    }
  }

  async function relinkVault(id: string) {
    if (isBusy.value) {
      return false
    }
    const picked = await pickVaultDirectory()
    if (!picked) {
      return false
    }
    isBusy.value = true
    try {
      const records = await getAllVaultRecords()
      const record = records.find(item => item.id === id)
      if (!record) {
        return false
      }
      record.handle = picked.handle
      const meta = await readVaultMeta(picked.handle).catch(() => null)
      if (!meta) {
        await writeVaultMeta(picked.handle, {
          schemaVersion: 1,
          id: record.id,
          name: record.name,
          createdAt: record.createdAt,
        })
      }
      await putVaultRecord(record)
      handles.set(id, picked.handle)
      updateVaultStatus(id, `ready`)
      if (workspace.value.kind === `vault` && workspace.value.vaultId === id) {
        return await openVault(id, { fromGesture: true })
      }
      if (gate.value !== `ready`) {
        const ok = await openVault(id, { fromGesture: true })
        if (ok) {
          gate.value = `ready`
        }
        return ok
      }
      return true
    }
    catch (error: any) {
      console.error(`Failed to relink vault:`, error)
      toast.error(`重新关联仓库失败: ${error?.message ?? `未知错误`}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function removeVault(id: string) {
    if (isBusy.value) {
      return
    }
    isBusy.value = true
    try {
      await deleteVaultRecord(id)
      handles.delete(id)
      vaults.value = vaults.value.filter(vault => vault.id !== id)
      if (localStorage.getItem(ACTIVE_VAULT_KEY) === id) {
        localStorage.removeItem(ACTIVE_VAULT_KEY)
      }
      if (localStorage.getItem(ACTIVE_WORKSPACE_KEY) === `vault:${id}`) {
        localStorage.removeItem(ACTIVE_WORKSPACE_KEY)
      }
      if (pendingVaultId.value === id) {
        pendingVaultId.value = null
      }
      if (workspace.value.kind === `vault` && workspace.value.vaultId === id) {
        await enterDraftsInternal()
      }
      else if (gate.value !== `ready`) {
        gate.value = vaults.value.length > 0 ? `chooser` : `onboarding`
      }
    }
    finally {
      isBusy.value = false
    }
  }

  async function refreshVault(options: {
    preferredId?: string | null
    selectPath?: string | null
    aliases?: Map<string, string>
    preferCurrentAlias?: boolean
  } = {}) {
    const handle = getCurrentVaultHandle()
    if (!handle || workspace.value.kind !== `vault`) {
      return false
    }
    const vaultId = workspace.value.vaultId
    const store = useStore()
    try {
      const currentPost = store.getPostById(store.currentPostId)
      const alias = options.aliases
      let preferredId = options.preferredId ?? store.currentPostId
      if (options.preferCurrentAlias && currentPost?.filePath && alias) {
        for (const [from] of alias) {
          if (currentPost.filePath === from) {
            preferredId = currentPost.id
            break
          }
          if (currentPost.filePath.startsWith(`${from}/`)) {
            preferredId = currentPost.id
            break
          }
        }
      }
      const nextPosts = await buildVaultPosts(handle, vaultId, store.posts, {
        aliases: alias,
      })
      let resolvedPreferredId = preferredId
      if (options.selectPath) {
        const selected = nextPosts.find(post => !post.isFolder && post.filePath === options.selectPath)
        if (selected) {
          resolvedPreferredId = selected.id
        }
      }
      if (resolvedPreferredId && !nextPosts.some(post => post.id === resolvedPreferredId)) {
        if (currentPost?.filePath && alias) {
          let nextPath = currentPost.filePath
          for (const [from, to] of alias) {
            if (currentPost.filePath === from) {
              nextPath = to
              break
            }
            if (currentPost.filePath.startsWith(`${from}/`)) {
              nextPath = `${to}${currentPost.filePath.slice(from.length)}`
              break
            }
          }
          const moved = nextPosts.find(post => post.filePath === nextPath)
          if (moved) {
            resolvedPreferredId = moved.id
          }
        }
      }
      store.replaceWorkspacePosts(nextPosts, resolvedPreferredId)
      await ensureCurrentVaultPostLoaded()
      pruneSaveStates(new Set(nextPosts.map(post => post.id)))
      return true
    }
    catch (error: any) {
      console.error(`Failed to refresh vault:`, error)
      if (error?.name === `NotFoundError`) {
        updateVaultStatus(vaultId, `missing`)
        toast.error(`仓库文件夹不存在或已被移动`)
      }
      else {
        toast.error(`刷新仓库失败: ${error?.message ?? `未知错误`}`)
      }
      return false
    }
  }

  async function refreshCurrent() {
    if (workspace.value.kind === `drafts`) {
      updateDraftCount()
      return true
    }
    await flushBeforeSwitch()
    return await refreshVault()
  }

  function validateParentParent(parentId: string | null, store: ReturnType<typeof useStore>) {
    if (!parentId) {
      return null
    }
    const parent = store.getPostById(parentId)
    if (!parent || !parent.isFolder) {
      return null
    }
    return parent
  }

  function hasSiblingTitle(title: string, parentId: string | null, excludeId?: string) {
    const store = useStore()
    return store.posts.some(post =>
      post.id !== excludeId
      && (post.parentId ?? null) === (parentId ?? null)
      && post.title === title,
    )
  }

  async function createFile(titleInput: string, parentId: string | null = null, content?: string) {
    const error = validateNodeTitle(titleInput)
    if (error) {
      toast.error(error)
      return null
    }
    const title = sanitizeNodeTitle(titleInput)
    const store = useStore()
    const parent = validateParentParent(parentId, store)
    if (parentId && !parent) {
      toast.error(`只能在文件夹下新建文件`)
      return null
    }
    if (hasSiblingTitle(title, parent?.id ?? null)) {
      toast.error(`同一位置已存在同名内容`)
      return null
    }
    const initialContent = content ?? `# ${title}\n`

    if (workspace.value.kind === `drafts`) {
      const post = store.addPost(title, parent?.id ?? null)
      post.content = initialContent
      post.history = [{ datetime: new Date().toLocaleString(`zh-CN`), content: initialContent }]
      updateDraftCount()
      toast.success(`文件已创建`)
      return post
    }

    const handle = getCurrentVaultHandle()
    if (!handle) {
      return null
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      const parentPath = parent?.filePath ?? ``
      const relativePath = joinVaultPath(parentPath, ensureMarkdownExtension(title))
      if (await vaultPathExists(handle, relativePath)) {
        toast.error(`目标位置已存在同名文件或文件夹`)
        return null
      }
      await writeVaultFile(handle, relativePath, initialContent)
      await refreshVault({ selectPath: relativePath })
      updateDraftCount()
      toast.success(`文件已创建`)
      return store.posts.find(post => post.filePath === relativePath) ?? null
    }
    catch (error: any) {
      console.error(`Failed to create vault file:`, error)
      toast.error(`创建文件失败: ${error?.message ?? `未知错误`}`)
      return null
    }
    finally {
      isBusy.value = false
    }
  }

  async function createFolder(titleInput: string, parentId: string | null = null) {
    const error = validateNodeTitle(titleInput)
    if (error) {
      toast.error(error)
      return null
    }
    const title = sanitizeNodeTitle(titleInput)
    const store = useStore()
    const parent = validateParentParent(parentId, store)
    if (parentId && !parent) {
      toast.error(`只能在文件夹下新建文件夹`)
      return null
    }
    if (hasSiblingTitle(title, parent?.id ?? null)) {
      toast.error(`同一位置已存在同名内容`)
      return null
    }

    if (workspace.value.kind === `drafts`) {
      const folder = store.addFolder(title, parent?.id ?? null)
      toast.success(`文件夹已创建`)
      return folder
    }

    const handle = getCurrentVaultHandle()
    if (!handle) {
      return null
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      const parentPath = parent?.filePath ?? ``
      const relativePath = joinVaultPath(parentPath, title)
      if (await vaultPathExists(handle, relativePath)) {
        toast.error(`目标位置已存在同名文件或文件夹`)
        return null
      }
      await createVaultDirectory(handle, relativePath)
      await refreshVault({ selectPath: null })
      toast.success(`文件夹已创建`)
      return store.posts.find(post => post.isFolder && post.filePath === relativePath) ?? null
    }
    catch (error: any) {
      console.error(`Failed to create vault folder:`, error)
      toast.error(`创建文件夹失败: ${error?.message ?? `未知错误`}`)
      return null
    }
    finally {
      isBusy.value = false
    }
  }

  async function readVaultTrashRecords(handle: FileSystemDirectoryHandle): Promise<VaultTrashRecord[]> {
    try {
      const content = await readVaultFile(handle, VAULT_TRASH_INDEX_PATH)
      const parsed = JSON.parse(content)
      if (!Array.isArray(parsed?.entries)) {
        return []
      }
      return parsed.entries.filter((entry: any) => (
        entry
        && typeof entry.id === `string`
        && typeof entry.name === `string`
        && typeof entry.originalPath === `string`
        && typeof entry.trashPath === `string`
        && typeof entry.deletedAt === `number`
        && [`file`, `folder`, `asset`].includes(entry.kind)
      ))
    }
    catch {
      return []
    }
  }

  async function writeVaultTrashRecords(handle: FileSystemDirectoryHandle, entries: VaultTrashRecord[]) {
    await writeVaultFile(
      handle,
      VAULT_TRASH_INDEX_PATH,
      JSON.stringify({ schemaVersion: 1, entries }, null, 2),
    )
  }

  async function findAvailableVaultPath(handle: FileSystemDirectoryHandle, desiredPath: string) {
    let candidate = normalizeVaultPath(desiredPath)
    let index = 0
    while (await vaultPathExists(handle, candidate)) {
      const { parent, name } = splitVaultPath(candidate)
      const { base, ext } = splitFileName(name)
      index++
      candidate = joinVaultPath(parent, `${base}-${index}${ext}`)
    }
    return candidate
  }

  async function moveVaultNodeToTrash(
    handle: FileSystemDirectoryHandle,
    sourcePath: string,
    kind: `file` | `folder`,
    displayName?: string,
    batchId?: string,
  ) {
    const normalizedSource = normalizeVaultPath(sourcePath)
    const dateDir = getDateDirName()
    const isAsset = kind === `file` && normalizedSource.startsWith(`assets/`)
    const trashBasePath = isAsset
      ? joinVaultPath(`.docsplus/trash/assets`, dateDir, normalizedSource.slice(`assets/`.length))
      : joinVaultPath(`.docsplus/trash/files`, dateDir, normalizedSource)
    const trashPath = await findAvailableVaultPath(handle, trashBasePath)
    await moveVaultPath(handle, normalizedSource, trashPath, kind === `folder` ? `directory` : `file`)
    const records = await readVaultTrashRecords(handle)
    records.unshift({
      id: uuid(),
      name: displayName || splitVaultPath(normalizedSource).name,
      kind: isAsset ? `asset` : kind,
      originalPath: normalizedSource,
      trashPath,
      deletedAt: Date.now(),
      ...(batchId ? { batchId } : {}),
    })
    await writeVaultTrashRecords(handle, records)
  }

  function normalizeAttachmentSource(relativePath: string) {
    return normalizeVaultPath(decodeMarkdownAttachmentPath(relativePath).replace(/^\.\//, ``))
  }

  async function getVaultPostContentForScan(handle: FileSystemDirectoryHandle, post: Post): Promise<string> {
    if (!post.filePath) {
      return ``
    }
    try {
      return await readVaultFile(handle, post.filePath)
    }
    catch {
      return ``
    }
  }

  function escapeRegExpText(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`)
  }

  function extractVaultAssetRefs(content: string): string[] {
    const refs = new Set<string>()
    const regex = /assets\/[^\s)"'<>]+/g
    for (const match of (content || ``).matchAll(regex)) {
      const decoded = decodeMarkdownAttachmentPath(match[0]).split(/[?#]/)[0]
      if (!decoded) {
        continue
      }
      try {
        refs.add(normalizeVaultPath(decoded))
      }
      catch {
        // Ignore malformed references.
      }
    }
    return [...refs]
  }

  function getAttachmentPathVariants(relativePath: string) {
    const variants = new Set<string>()
    const encoded = encodeMarkdownAttachmentPath(relativePath)
    variants.add(encoded)
    variants.add(relativePath)
    return [...variants].filter(Boolean)
  }

  function replaceAttachmentPathInMarkdown(content: string, oldPath: string, newPath: string) {
    let next = content
    const oldEncoded = encodeMarkdownAttachmentPath(oldPath)
    const newEncoded = encodeMarkdownAttachmentPath(newPath)
    const replacements = new Map<string, string>()
    replacements.set(oldEncoded, newEncoded)
    if (oldPath !== oldEncoded) {
      replacements.set(oldPath, newPath)
    }
    for (const [from, to] of replacements) {
      next = next.split(from).join(to)
    }
    return next
  }

  function removeAttachmentReferencesFromMarkdown(content: string, oldPath: string) {
    let next = content
    let removed = 0
    for (const variant of getAttachmentPathVariants(oldPath)) {
      const pattern = new RegExp(
        `!?\\[[^\\]\\n]*\\]\\((?:<)?(?:\\.\\/)?${escapeRegExpText(variant)}(?:\\s+[^)\\n]*)?\\)`,
        `g`,
      )
      next = next.replace(pattern, () => {
        removed++
        return ``
      })
    }
    next = next.replace(/[ \t]+\n/g, `\n`).replace(/\n{3,}/g, `\n\n`)
    return { content: next, removed }
  }

  function countContentMatches(content: string, variants: string[]) {
    let count = 0
    for (const variant of variants) {
      let index = 0
      while (true) {
        const found = content.indexOf(variant, index)
        if (found === -1) {
          break
        }
        count++
        index = found + variant.length
      }
    }
    return count
  }

  async function countAttachmentReferences(relativePath: string): Promise<{ current: number, other: number }> {
    const source = normalizeAttachmentSource(relativePath)
    const variants = getAttachmentPathVariants(source)
    const store = useStore()
    let current = 0
    let other = 0
    if (workspace.value.kind === `drafts`) {
      for (const post of store.posts) {
        if (post.isFolder) {
          continue
        }
        const count = countContentMatches(post.content || ``, variants)
        if (post.id === store.currentPostId) {
          current += count
        }
        else {
          other += count
        }
      }
      return { current, other }
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return { current: 0, other: 0 }
    }
    for (const post of store.posts) {
      if (post.isFolder || !post.filePath) {
        continue
      }
      const content = post.id === store.currentPostId && post.contentLoaded
        ? post.content || ``
        : await getVaultPostContentForScan(handle, post)
      const count = countContentMatches(content, variants)
      if (post.id === store.currentPostId) {
        current += count
      }
      else {
        other += count
      }
    }
    return { current, other }
  }

  async function listVaultAssetPaths(handle: FileSystemDirectoryHandle): Promise<string[]> {
    const results: string[] = []
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      try {
        for await (const entry of (dir as any).values()) {
          if (entry.name.startsWith(`.`)) {
            continue
          }
          const relative = prefix ? `${prefix}/${entry.name}` : entry.name
          if (entry.kind === `directory`) {
            await walk(entry as FileSystemDirectoryHandle, relative)
          }
          else {
            results.push(relative)
          }
        }
      }
      catch {
        // Ignore missing or unreadable directories.
      }
    }
    try {
      const assetsDir = await handle.getDirectoryHandle(`assets`)
      await walk(assetsDir, `assets`)
    }
    catch {
      return []
    }
    return results
  }

  async function listDraftAssetPaths(): Promise<string[]> {
    if (!isDesktopVaultFsSupported()) {
      return []
    }
    const root = await getDraftAssetsRoot()
    if (!root) {
      return []
    }
    const results: string[] = []
    const walk = async (absoluteDir: string, prefix: string) => {
      const entries = await listDesktopDirectory(absoluteDir)
      for (const entry of entries) {
        if (entry.name.startsWith(`.`)) {
          continue
        }
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name
        const childPath = resolveDesktopChildPath(absoluteDir, entry.name)
        if (entry.kind === `directory`) {
          await walk(childPath, relative)
        }
        else {
          results.push(`draft-assets/${relative}`)
        }
      }
    }
    await walk(root, ``)
    return results
  }

  async function findUnusedAttachments(): Promise<string[]> {
    const store = useStore()
    if (workspace.value.kind === `drafts`) {
      const used = new Set<string>()
      const allPosts = [
        ...getActiveDraftPostsForRefs(),
        ...readDraftTrashRecords().flatMap(record => record.posts),
      ]
      for (const post of allPosts) {
        if (post.isFolder) {
          continue
        }
        for (const ref of getDraftAssetRefsFromPosts([post])) {
          used.add(`draft-assets/${ref}`)
        }
      }
      const assets = await listDraftAssetPaths()
      return assets.filter(path => !used.has(path)).sort()
    }
    if (workspace.value.kind !== `vault`) {
      return []
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return []
    }
    await flushBeforeSwitch()
    const used = new Set<string>()
    for (const post of store.posts) {
      if (post.isFolder || !post.filePath) {
        continue
      }
      const content = post.id === store.currentPostId && post.contentLoaded
        ? post.content || ``
        : await getVaultPostContentForScan(handle, post)
      for (const ref of extractVaultAssetRefs(content)) {
        used.add(ref)
      }
    }
    const assets = await listVaultAssetPaths(handle)
    return assets.filter(path => !used.has(path)).sort()
  }

  async function trashAttachments(paths: string[]): Promise<number> {
    const uniquePaths = [...new Set(paths.map(path => normalizeAttachmentSource(path)).filter(Boolean))]
    if (uniquePaths.length === 0) {
      return 0
    }
    let moved = 0
    if (workspace.value.kind === `drafts`) {
      for (const path of uniquePaths) {
        if (!path.startsWith(`draft-assets/`)) {
          continue
        }
        const record = await moveDraftAssetToTrash(path).catch(() => null)
        if (record) {
          moved++
        }
      }
      return moved
    }
    if (workspace.value.kind !== `vault`) {
      return 0
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return 0
    }
    for (const path of uniquePaths) {
      if (!path.startsWith(`assets/`)) {
        continue
      }
      try {
        if (!(await vaultPathExists(handle, path, `file`))) {
          continue
        }
        await moveVaultNodeToTrash(handle, path, `file`)
        moved++
      }
      catch (error) {
        console.warn(`Failed to trash unused attachment: ${path}`, error)
      }
    }
    return moved
  }

  async function readVaultPostContentsForSearch(): Promise<Record<string, string>> {
    if (workspace.value.kind !== `vault`) {
      return {}
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return {}
    }
    const store = useStore()
    const contents: Record<string, string> = {}
    for (const post of store.posts) {
      if (post.isFolder || !post.filePath) {
        continue
      }
      if (post.id === store.currentPostId && post.contentLoaded) {
        contents[post.id] = post.content || ``
        continue
      }
      try {
        contents[post.id] = await readVaultFile(handle, post.filePath)
      }
      catch {
        contents[post.id] = ``
      }
    }
    return contents
  }

  async function writeVaultPostContentFromSearch(post: Post, content: string): Promise<boolean> {
    if (workspace.value.kind !== `vault`) {
      return false
    }
    const ok = await writePostContent(post, content)
    if (!ok) {
      return false
    }
    const store = useStore()
    if (post.id === store.currentPostId) {
      post.content = content
      post.contentLoaded = true
      store.syncFileToPost(post.id, content)
    }
    else if (post.contentLoaded) {
      post.content = content
      store.updatePostContent(post.id, content)
    }
    return true
  }

  async function updateVaultReferencesForRename(
    handle: FileSystemDirectoryHandle,
    oldPath: string,
    newPath: string,
  ) {
    if (workspace.value.kind !== `vault`) {
      return 0
    }
    const vaultId = workspace.value.vaultId
    const store = useStore()
    let changed = 0
    for (const post of store.posts) {
      if (post.isFolder || !post.filePath) {
        continue
      }
      const content = post.id === store.currentPostId && post.contentLoaded
        ? post.content || ``
        : await getVaultPostContentForScan(handle, post)
      const next = replaceAttachmentPathInMarkdown(content, oldPath, newPath)
      if (next === content) {
        continue
      }
      await writeVaultFile(handle, post.filePath, next)
      diskBaselines.set(`${vaultId}:${post.filePath}`, next)
      if (post.contentLoaded) {
        post.content = next
        store.updatePostContent(post.id, next)
      }
      changed++
    }
    return changed
  }

  async function removeCurrentPostAttachmentReferences(oldPath: string) {
    const store = useStore()
    const currentPost = store.getPostById(store.currentPostId)
    if (!currentPost || currentPost.isFolder || !currentPost.filePath) {
      return 0
    }
    const result = removeAttachmentReferencesFromMarkdown(currentPost.content || ``, oldPath)
    if (result.removed === 0 || result.content === currentPost.content) {
      return 0
    }
    currentPost.content = result.content
    store.updatePostContent(currentPost.id, result.content)
    await writePostContent(currentPost, result.content)
    store.syncFileToPost(currentPost.id, result.content)
    return result.removed
  }

  async function renameDraftAttachment(relativePath: string, newFileNameInput: string): Promise<boolean> {
    let source = ``
    try {
      source = normalizeAttachmentSource(relativePath)
    }
    catch {
      return false
    }
    if (!source.startsWith(`draft-assets/`)) {
      return false
    }
    const draftRoot = await getDraftAssetsRoot()
    if (!draftRoot) {
      return false
    }
    const sourceRel = normalizeVaultPath(source.replace(/^draft-assets\//, ``))
    const sourceAbs = resolveDesktopChildPath(draftRoot, sourceRel)
    if (!(await desktopPathExists(sourceAbs))) {
      toast.error(`附件不存在`)
      return false
    }
    const { parent, name: oldName } = splitVaultPath(source)
    const oldExtIndex = oldName.lastIndexOf(`.`)
    const oldExt = oldExtIndex > 0 ? oldName.slice(oldExtIndex) : ``
    let newName = newFileNameInput.trim()
    if (!newName) {
      toast.error(`文件名不能为空`)
      return false
    }
    if (newName.lastIndexOf(`.`) <= 0 && oldExt) {
      newName = `${newName}${oldExt}`
    }
    const validationError = validateAttachmentFileName(newName)
    if (validationError) {
      toast.error(validationError)
      return false
    }
    if (newName === oldName) {
      return true
    }
    const newPath = joinVaultPath(parent, newName)
    const newAbs = resolveDesktopChildPath(draftRoot, normalizeVaultPath(newPath.replace(/^draft-assets\//, ``)))
    if (await desktopPathExists(newAbs)) {
      toast.error(`目标位置已存在同名文件`)
      return false
    }
    try {
      const bytes = await readDesktopBinaryFile(sourceAbs)
      if (!bytes) {
        toast.error(`读取附件失败`)
        return false
      }
      await writeDesktopBinaryFile(newAbs, new Uint8Array(bytes))
      await removeDesktopPath(sourceAbs, false)
      const changed = updateDraftReferencesForRename(source, newPath)
      toast.success(changed > 0 ? `已重命名并更新 ${changed} 篇草稿引用` : `已重命名`)
      return true
    }
    catch (error) {
      console.error(`Failed to rename draft attachment:`, error)
      toast.error(`重命名附件失败`)
      return false
    }
  }

  async function deleteDraftAttachment(relativePath: string): Promise<boolean> {
    let source = ``
    try {
      source = normalizeAttachmentSource(relativePath)
    }
    catch {
      return false
    }
    if (!source.startsWith(`draft-assets/`)) {
      return false
    }
    const draftRoot = await getDraftAssetsRoot()
    if (!draftRoot) {
      return false
    }
    const sourceAbs = resolveDesktopChildPath(draftRoot, normalizeVaultPath(source.replace(/^draft-assets\//, ``)))
    if (!(await desktopPathExists(sourceAbs))) {
      return false
    }
    try {
      const record = await moveDraftAssetToTrash(source)
      if (!record) {
        toast.error(`删除附件失败`)
        return false
      }
      const removed = await removeCurrentDraftPostAttachmentReferences(source)
      toast.success(removed > 0 ? `附件已移到回收站，已移除当前文档 ${removed} 处引用` : `附件已移到回收站`)
      return true
    }
    catch (error) {
      console.error(`Failed to delete draft attachment:`, error)
      toast.error(`删除附件失败`)
      return false
    }
  }

  async function renameVaultAttachment(relativePath: string, newFileNameInput: string): Promise<boolean> {
    if (workspace.value.kind === `drafts`) {
      return await renameDraftAttachment(relativePath, newFileNameInput)
    }
    if (workspace.value.kind !== `vault`) {
      return false
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    let source = ``
    try {
      source = normalizeAttachmentSource(relativePath)
    }
    catch {
      return false
    }
    if (!source.startsWith(`assets/`)) {
      return false
    }
    const { parent, name: oldName } = splitVaultPath(source)
    const oldExtIndex = oldName.lastIndexOf(`.`)
    const oldExt = oldExtIndex > 0 ? oldName.slice(oldExtIndex) : ``
    let newName = newFileNameInput.trim()
    if (!newName) {
      toast.error(`文件名不能为空`)
      return false
    }
    if (newName.lastIndexOf(`.`) <= 0 && oldExt) {
      newName = `${newName}${oldExt}`
    }
    const validationError = validateAttachmentFileName(newName)
    if (validationError) {
      toast.error(validationError)
      return false
    }
    if (newName === oldName) {
      return true
    }
    const newPath = joinVaultPath(parent, newName)
    if (await vaultPathExists(handle, newPath)) {
      toast.error(`目标位置已存在同名文件`)
      return false
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      await moveVaultPath(handle, source, newPath, `file`)
      const changed = await updateVaultReferencesForRename(handle, source, newPath)
      const currentPath = useStore().getPostById(useStore().currentPostId)?.filePath ?? null
      await refreshVault({ selectPath: currentPath })
      toast.success(changed > 0 ? `已重命名并更新 ${changed} 篇文档引用` : `已重命名`)
      return true
    }
    catch (error) {
      console.error(`Failed to rename attachment:`, error)
      toast.error(`重命名附件失败`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function deleteVaultAttachment(relativePath: string): Promise<boolean> {
    if (workspace.value.kind === `drafts`) {
      return await deleteDraftAttachment(relativePath)
    }
    if (workspace.value.kind !== `vault`) {
      return false
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    let source = ``
    try {
      source = normalizeAttachmentSource(relativePath)
    }
    catch {
      return false
    }
    if (!source.startsWith(`assets/`) || !(await vaultPathExists(handle, source, `file`))) {
      return false
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      await moveVaultNodeToTrash(handle, source, `file`)
      const removed = await removeCurrentPostAttachmentReferences(source)
      toast.success(removed > 0 ? `附件已移到回收站，已移除当前文档 ${removed} 处引用` : `附件已移到回收站`)
      return true
    }
    catch (error) {
      console.error(`Failed to delete attachment:`, error)
      toast.error(`删除附件失败`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function trashVaultAttachment(relativeAssetPath: string): Promise<boolean> {
    const handle = getCurrentVaultHandle()
    if (!handle || workspace.value.kind !== `vault`) {
      return false
    }
    let normalized = ``
    try {
      normalized = normalizeAttachmentSource(relativeAssetPath)
    }
    catch {
      return false
    }
    if (!normalized.startsWith(`assets/`) || !(await vaultPathExists(handle, normalized, `file`))) {
      return false
    }
    try {
      await moveVaultNodeToTrash(handle, normalized, `file`)
      toast.success(`附件已移到回收站`)
      return true
    }
    catch (error) {
      console.error(`Failed to move attachment to trash:`, error)
      toast.error(`移到回收站失败`)
      return false
    }
  }

  async function cleanupExpiredVaultTrash(handle: FileSystemDirectoryHandle) {
    const records = await readVaultTrashRecords(handle)
    if (records.length === 0) {
      return
    }
    const now = Date.now()
    const expired = records.filter(record => now - record.deletedAt > TRASH_RETENTION_MS)
    if (expired.length === 0) {
      return
    }
    for (const record of expired) {
      try {
        await removeVaultPath(handle, record.trashPath, record.kind === `folder` ? `directory` : `file`)
      }
      catch {
        // Ignore already missing trash files.
      }
    }
    const remaining = records.filter(record => now - record.deletedAt <= TRASH_RETENTION_MS)
    await writeVaultTrashRecords(handle, remaining).catch(() => {})
  }

  function reviveDraftTrashPost(raw: any): Post | null {
    if (!raw || typeof raw !== `object` || typeof raw.id !== `string`) {
      return null
    }
    return {
      ...raw,
      content: raw.content ?? ``,
      history: Array.isArray(raw.history) ? raw.history : [],
      createDatetime: raw.createDatetime ? new Date(raw.createDatetime) : new Date(),
      updateDatetime: raw.updateDatetime ? new Date(raw.updateDatetime) : new Date(),
    }
  }

  function readDraftTrashRecords(): DraftTrashRecord[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(DRAFTS_TRASH_STORAGE_KEY) || `[]`)
      if (!Array.isArray(parsed)) {
        return []
      }
      return parsed
        .map((item: any) => {
          const posts = Array.isArray(item?.posts)
            ? item.posts.map(reviveDraftTrashPost).filter((post: Post | null): post is Post => !!post)
            : []
          if (!item || typeof item.id !== `string` || posts.length === 0) {
            return null
          }
          return {
            id: item.id,
            name: typeof item.name === `string` ? item.name : posts[0].title,
            kind: item.kind === `folder` ? `folder` : `file`,
            rootId: typeof item.rootId === `string` ? item.rootId : posts[0].id,
            originalPath: typeof item.originalPath === `string` ? item.originalPath : posts[0].path,
            originalParentId: typeof item.originalParentId === `string` ? item.originalParentId : null,
            deletedAt: typeof item.deletedAt === `number` ? item.deletedAt : Date.now(),
            posts,
          } as DraftTrashRecord
        })
        .filter((record: DraftTrashRecord | null): record is DraftTrashRecord => !!record)
    }
    catch {
      return []
    }
  }

  function writeDraftTrashRecords(records: DraftTrashRecord[]) {
    localStorage.setItem(DRAFTS_TRASH_STORAGE_KEY, JSON.stringify(records))
  }

  function readDraftAssetTrashRecords(): DraftAssetTrashRecord[] {
    try {
      const parsed = JSON.parse(localStorage.getItem(DRAFTS_ASSET_TRASH_STORAGE_KEY) || `[]`)
      if (!Array.isArray(parsed)) {
        return []
      }
      return parsed.filter((item: any) => (
        item
        && typeof item.id === `string`
        && typeof item.name === `string`
        && typeof item.originalPath === `string`
        && typeof item.trashRelativePath === `string`
        && typeof item.deletedAt === `number`
      ))
    }
    catch {
      return []
    }
  }

  function writeDraftAssetTrashRecords(records: DraftAssetTrashRecord[]) {
    localStorage.setItem(DRAFTS_ASSET_TRASH_STORAGE_KEY, JSON.stringify(records))
  }

  function findAvailableDraftAssetTrashRelativePath(root: string, baseRelativePath: string) {
    let candidate = normalizeVaultPath(baseRelativePath)
    let index = 0
    return (async () => {
      while (await desktopPathExists(resolveDesktopChildPath(root, candidate))) {
        const { parent, name } = splitVaultPath(candidate)
        const { base, ext } = splitFileName(name)
        index++
        candidate = joinVaultPath(parent, `${base}-${index}${ext}`)
      }
      return candidate
    })()
  }

  async function findAvailableDraftAssetPath(root: string, desiredMarkdownPath: string) {
    const relPath = normalizeVaultPath(desiredMarkdownPath.replace(/^draft-assets\//, ``))
    const { parent, name } = splitVaultPath(relPath)
    const { base, ext } = splitFileName(name)
    let candidateRel = relPath
    let index = 0
    while (await desktopPathExists(resolveDesktopChildPath(root, candidateRel))) {
      index++
      candidateRel = joinVaultPath(parent, `${base}-${index}${ext}`)
    }
    return `draft-assets/${candidateRel}`
  }

  function updateDraftReferencesForRename(oldPath: string, newPath: string) {
    const store = useStore()
    let changed = 0
    let currentChanged = false
    for (const post of store.posts) {
      if (post.isFolder) {
        continue
      }
      const next = replaceAttachmentPathInMarkdown(post.content || ``, oldPath, newPath)
      if (next === post.content) {
        continue
      }
      post.content = next
      store.updatePostContent(post.id, next)
      if (post.id === store.currentPostId) {
        currentChanged = true
      }
      changed++
    }
    if (changed > 0) {
      if (currentChanged) {
        const currentPost = store.getPostById(store.currentPostId)
        if (currentPost && !currentPost.isFolder) {
          store.syncFileToPost(currentPost.id, currentPost.content)
        }
      }
      store.persistWorkspace()
    }
    return changed
  }

  async function removeCurrentDraftPostAttachmentReferences(oldPath: string) {
    const store = useStore()
    const currentPost = store.getPostById(store.currentPostId)
    if (!currentPost || currentPost.isFolder) {
      return 0
    }
    const result = removeAttachmentReferencesFromMarkdown(currentPost.content || ``, oldPath)
    if (result.removed === 0 || result.content === currentPost.content) {
      return 0
    }
    currentPost.content = result.content
    store.updatePostContent(currentPost.id, result.content)
    store.syncFileToPost(currentPost.id, result.content)
    store.persistWorkspace()
    return result.removed
  }

  async function moveDraftAssetToTrash(sourceMarkdownPath: string): Promise<DraftAssetTrashRecord | null> {
    const root = await getDraftAssetsRoot()
    if (!root) {
      return null
    }
    const source = normalizeAttachmentSource(sourceMarkdownPath)
    if (!source.startsWith(`draft-assets/`)) {
      return null
    }
    const relPath = normalizeVaultPath(source.replace(/^draft-assets\//, ``))
    const sourceAbs = resolveDesktopChildPath(root, relPath)
    const bytes = await readDesktopBinaryFile(sourceAbs)
    if (!bytes) {
      return null
    }
    const dateDir = getDateDirName()
    const trashRelativePath = await findAvailableDraftAssetTrashRelativePath(root, `.trash/${dateDir}/${relPath}`)
    await writeDesktopBinaryFile(resolveDesktopChildPath(root, trashRelativePath), new Uint8Array(bytes))
    await removeDesktopPath(sourceAbs, false)
    const record: DraftAssetTrashRecord = {
      id: uuid(),
      name: source.split(`/`).pop() || source,
      originalPath: source,
      trashRelativePath,
      deletedAt: Date.now(),
    }
    const records = readDraftAssetTrashRecords()
    records.unshift(record)
    writeDraftAssetTrashRecords(records)
    return record
  }

  async function removeDraftAssetTrashFiles(records: DraftAssetTrashRecord[]) {
    if (records.length === 0) {
      return
    }
    const root = await getDraftAssetsRoot()
    if (!root) {
      return
    }
    for (const record of records) {
      await removeDesktopPath(resolveDesktopChildPath(root, record.trashRelativePath), false)
    }
  }

  function getDraftAssetRefsFromPosts(posts: Post[]): string[] {
    const refs = new Set<string>()
    const regex = /draft-assets\/([^\s)"'<>]+)/g
    for (const post of posts) {
      for (const match of (post.content || ``).matchAll(regex)) {
        const decoded = decodeMarkdownAttachmentPath(match[1]).split(/[?#]/)[0]
        if (!decoded) {
          continue
        }
        try {
          refs.add(normalizeVaultPath(decoded))
        }
        catch {
          // Ignore malformed references during cleanup.
        }
      }
    }
    return [...refs]
  }

  function getActiveDraftPostsForRefs(): Post[] {
    const store = useStore()
    return workspace.value.kind === `drafts`
      ? store.posts
      : store.readNamespaceSnapshot(DRAFTS_NAMESPACE).posts
  }

  async function cleanupUnreferencedDraftAssets(purgedPosts: Post[], remainingTrashRecords: DraftTrashRecord[]) {
    if (!isDesktopVaultFsSupported()) {
      return
    }
    const remainingPosts = [
      ...getActiveDraftPostsForRefs(),
      ...remainingTrashRecords.flatMap(record => record.posts),
    ]
    const remainingRefs = new Set(getDraftAssetRefsFromPosts(remainingPosts))
    const toDelete = getDraftAssetRefsFromPosts(purgedPosts).filter(ref => !remainingRefs.has(ref))
    if (toDelete.length === 0) {
      return
    }
    const root = await getDraftAssetsRoot()
    if (!root) {
      return
    }
    for (const relPath of toDelete) {
      await removeDesktopPath(resolveDesktopChildPath(root, relPath), false)
    }
  }

  async function cleanupExpiredDraftTrash() {
    const now = Date.now()
    const records = readDraftTrashRecords()
    const expired = records.filter(record => now - record.deletedAt > TRASH_RETENTION_MS)
    if (expired.length > 0) {
      const remaining = records.filter(record => now - record.deletedAt <= TRASH_RETENTION_MS)
      writeDraftTrashRecords(remaining)
      await cleanupUnreferencedDraftAssets(expired.flatMap(record => record.posts), remaining)
    }
    const assetRecords = readDraftAssetTrashRecords()
    const expiredAssets = assetRecords.filter(record => now - record.deletedAt > TRASH_RETENTION_MS)
    if (expiredAssets.length > 0) {
      const remainingAssets = assetRecords.filter(record => now - record.deletedAt <= TRASH_RETENTION_MS)
      writeDraftAssetTrashRecords(remainingAssets)
      await removeDraftAssetTrashFiles(expiredAssets)
    }
  }

  async function listTrashEntries(): Promise<TrashEntryView[]> {
    if (workspace.value.kind === `drafts`) {
      const postEntries = readDraftTrashRecords()
        .map(record => ({
          id: record.id,
          name: record.name,
          kind: record.kind as TrashEntryKind,
          deletedAt: record.deletedAt,
          originalPath: record.originalPath,
          source: `drafts` as const,
        }))
      const assetEntries = readDraftAssetTrashRecords()
        .map(record => ({
          id: record.id,
          name: record.name,
          kind: `asset` as const,
          deletedAt: record.deletedAt,
          originalPath: record.originalPath,
          source: `drafts` as const,
        }))
      return [...postEntries, ...assetEntries].sort((a, b) => b.deletedAt - a.deletedAt)
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return []
    }
    const records = await readVaultTrashRecords(handle)
    return records
      .map(record => ({ ...record, source: `vault` as const }))
      .sort((a, b) => b.deletedAt - a.deletedAt)
  }

  async function restoreTrashEntry(id: string): Promise<boolean> {
    if (workspace.value.kind === `drafts`) {
      const records = readDraftTrashRecords()
      const index = records.findIndex(record => record.id === id)
      if (index !== -1) {
        const record = records[index]
        const store = useStore()
        const parent = record.originalParentId ? store.getPostById(record.originalParentId) : null
        const restoredPosts = record.posts.map(post => ({
          ...post,
          createDatetime: new Date(post.createDatetime),
          updateDatetime: new Date(post.updateDatetime),
        }))
        const root = restoredPosts.find(post => post.id === record.rootId) || restoredPosts[0]
        root.parentId = parent?.isFolder ? parent.id : null
        records.splice(index, 1)
        writeDraftTrashRecords(records)
        store.replaceWorkspacePosts([...store.posts, ...restoredPosts], root.isFolder ? null : root.id)
        store.refreshSubtreePaths(root.id)
        updateDraftCount()
        toast.success(`已恢复`)
        return true
      }
      const assetRecords = readDraftAssetTrashRecords()
      const assetIndex = assetRecords.findIndex(record => record.id === id)
      if (assetIndex === -1) {
        return false
      }
      const assetRecord = assetRecords[assetIndex]
      const draftRoot = await getDraftAssetsRoot()
      if (!draftRoot) {
        return false
      }
      const bytes = await readDesktopBinaryFile(resolveDesktopChildPath(draftRoot, assetRecord.trashRelativePath))
      if (!bytes) {
        toast.error(`恢复失败：回收附件不存在`)
        return false
      }
      const targetPath = await findAvailableDraftAssetPath(draftRoot, assetRecord.originalPath)
      await writeDesktopBinaryFile(
        resolveDesktopChildPath(draftRoot, targetPath.replace(/^draft-assets\//, ``)),
        new Uint8Array(bytes),
      )
      await removeDesktopPath(resolveDesktopChildPath(draftRoot, assetRecord.trashRelativePath), false)
      assetRecords.splice(assetIndex, 1)
      writeDraftAssetTrashRecords(assetRecords)
      if (targetPath !== assetRecord.originalPath) {
        updateDraftReferencesForRename(assetRecord.originalPath, targetPath)
      }
      toast.success(`已恢复`)
      return true
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    const records = await readVaultTrashRecords(handle)
    const index = records.findIndex(record => record.id === id)
    if (index === -1) {
      return false
    }
    const record = records[index]
    const batchId = record.batchId
    const toRestore = record.kind !== `asset` && batchId
      ? records.filter(item => item.id === record.id || item.batchId === batchId)
      : [record]
    toRestore.sort((a, b) => {
      if (a.id === record.id) {
        return -1
      }
      if (b.id === record.id) {
        return 1
      }
      return 0
    })
    const restoredEntries: VaultTrashRecord[] = []
    const pathChanges = new Map<string, string>()
    const restoredMarkdownPaths: string[] = []
    for (const entry of toRestore) {
      try {
        const targetPath = await findAvailableVaultPath(handle, entry.originalPath)
        await moveVaultPath(
          handle,
          entry.trashPath,
          targetPath,
          entry.kind === `folder` ? `directory` : `file`,
        )
        restoredEntries.push(entry)
        if (targetPath !== entry.originalPath) {
          pathChanges.set(entry.originalPath, targetPath)
        }
        if (/\.md$/i.test(targetPath)) {
          restoredMarkdownPaths.push(targetPath)
        }
      }
      catch (error) {
        console.error(`Failed to restore trash entry:`, error)
        toast.error(`恢复「${entry.name}」失败`)
      }
    }
    if (restoredEntries.length === 0) {
      return false
    }
    if (pathChanges.size > 0 && restoredMarkdownPaths.length > 0) {
      for (const markdownPath of restoredMarkdownPaths) {
        try {
          const content = await readVaultFile(handle, markdownPath)
          let next = content
          for (const [oldPath, newPath] of pathChanges) {
            next = replaceAttachmentPathInMarkdown(next, oldPath, newPath)
          }
          if (next !== content) {
            await writeVaultFile(handle, markdownPath, next)
          }
        }
        catch {
          // Ignore reference refresh failures for restored documents.
        }
      }
    }
    const restoredIds = new Set(restoredEntries.map(entry => entry.id))
    await writeVaultTrashRecords(handle, records.filter(item => !restoredIds.has(item.id)))
    const restoredMainPath = restoredEntries
      .map(entry => entry.kind === `asset` ? `` : pathChanges.get(entry.originalPath) || entry.originalPath)
      .find(path => /\.md$/i.test(path)) || null
    await refreshVault({ selectPath: restoredMainPath })
    toast.success(`已恢复`)
    return true
  }

  async function permanentlyDeleteDraftTrashRecord(record: DraftTrashRecord, remaining: DraftTrashRecord[]) {
    writeDraftTrashRecords(remaining)
    await cleanupUnreferencedDraftAssets(record.posts, remaining)
  }

  async function permanentlyDeleteTrashEntry(id: string): Promise<boolean> {
    if (workspace.value.kind === `drafts`) {
      const records = readDraftTrashRecords()
      const index = records.findIndex(record => record.id === id)
      if (index !== -1) {
        const [record] = records.splice(index, 1)
        await permanentlyDeleteDraftTrashRecord(record, records)
        toast.success(`已永久删除`)
        return true
      }
      const assetRecords = readDraftAssetTrashRecords()
      const assetIndex = assetRecords.findIndex(record => record.id === id)
      if (assetIndex === -1) {
        return false
      }
      const [assetRecord] = assetRecords.splice(assetIndex, 1)
      writeDraftAssetTrashRecords(assetRecords)
      await removeDraftAssetTrashFiles([assetRecord])
      toast.success(`已永久删除`)
      return true
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    const records = await readVaultTrashRecords(handle)
    const index = records.findIndex(record => record.id === id)
    if (index === -1) {
      return false
    }
    const record = records[index]
    const batchId = record.batchId
    const toDelete = record.kind !== `asset` && batchId
      ? records.filter(item => item.id === record.id || item.batchId === batchId)
      : [record]
    for (const entry of toDelete) {
      try {
        await removeVaultPath(handle, entry.trashPath, entry.kind === `folder` ? `directory` : `file`)
      }
      catch {
        // Ignore already missing trash files.
      }
    }
    const deleteIds = new Set(toDelete.map(entry => entry.id))
    await writeVaultTrashRecords(handle, records.filter(item => !deleteIds.has(item.id)))
    toast.success(`已永久删除`)
    return true
  }

  async function emptyTrash(): Promise<boolean> {
    if (workspace.value.kind === `drafts`) {
      const records = readDraftTrashRecords()
      const assetRecords = readDraftAssetTrashRecords()
      if (records.length === 0 && assetRecords.length === 0) {
        return true
      }
      if (records.length > 0) {
        writeDraftTrashRecords([])
        await cleanupUnreferencedDraftAssets(records.flatMap(record => record.posts), [])
      }
      if (assetRecords.length > 0) {
        writeDraftAssetTrashRecords([])
        await removeDraftAssetTrashFiles(assetRecords)
      }
      toast.success(`回收站已清空`)
      return true
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    const records = await readVaultTrashRecords(handle)
    for (const record of records) {
      try {
        await removeVaultPath(handle, record.trashPath, record.kind === `folder` ? `directory` : `file`)
      }
      catch {
        // Ignore already missing trash files.
      }
    }
    await writeVaultTrashRecords(handle, [])
    toast.success(`回收站已清空`)
    return true
  }

  async function cleanupExpiredTrash() {
    await cleanupExpiredDraftTrash().catch(() => {})
    if (workspace.value.kind === `vault`) {
      const handle = getCurrentVaultHandle()
      if (handle) {
        await cleanupExpiredVaultTrash(handle).catch(() => {})
      }
    }
  }

  let trashCleanupTimer: ReturnType<typeof setInterval> | null = null
  function startTrashCleanupTimer() {
    if (trashCleanupTimer) {
      return
    }
    trashCleanupTimer = setInterval(() => {
      void cleanupExpiredTrash()
    }, 24 * 60 * 60 * 1000)
  }

  async function renameNode(id: string, newTitleInput: string) {
    const error = validateNodeTitle(newTitleInput)
    if (error) {
      toast.error(error)
      return false
    }
    const store = useStore()
    const node = store.getPostById(id)
    if (!node) {
      return false
    }
    const title = sanitizeNodeTitle(newTitleInput)
    if (title === node.title) {
      return true
    }
    if (hasSiblingTitle(title, node.parentId ?? null, id)) {
      toast.error(`同一位置已存在同名内容`)
      return false
    }

    if (workspace.value.kind === `drafts`) {
      store.renamePost(id, title)
      toast.success(`重命名成功`)
      return true
    }

    const handle = getCurrentVaultHandle()
    if (!handle || !node.filePath) {
      return false
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      const isFolder = !!node.isFolder
      const { parent } = splitVaultPath(node.filePath)
      const newName = isFolder ? title : ensureMarkdownExtension(title)
      const newPath = joinVaultPath(parent, newName)
      if (await vaultPathExists(handle, newPath)) {
        toast.error(`目标位置已存在同名文件或文件夹`)
        return false
      }
      await moveVaultPath(handle, node.filePath, newPath, isFolder ? `directory` : `file`)
      const aliases = new Map([[node.filePath, newPath]])
      await refreshVault({ aliases })
      toast.success(`重命名成功`)
      return true
    }
    catch (err: any) {
      console.error(`Failed to rename node:`, err)
      toast.error(`重命名失败: ${err?.message ?? `未知错误`}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function deleteNode(id: string) {
    const store = useStore()
    const node = store.getPostById(id)
    if (!node) {
      return false
    }

    if (workspace.value.kind === `drafts`) {
      const deleteIds = new Set([id, ...store.getDescendantIds(id)])
      const posts = store.posts
        .filter(post => deleteIds.has(post.id))
        .map(post => ({ ...post }))
      const records = readDraftTrashRecords()
      records.unshift({
        id: uuid(),
        name: node.title,
        kind: node.isFolder ? `folder` : `file`,
        rootId: node.id,
        originalPath: node.path,
        originalParentId: node.parentId ?? null,
        deletedAt: Date.now(),
        posts,
      })
      writeDraftTrashRecords(records)
      store.delPost(id)
      store.persistWorkspace()
      updateDraftCount()
      toast.success(`已移到回收站`)
      return true
    }

    const handle = getCurrentVaultHandle()
    if (!handle || !node.filePath) {
      return false
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      const currentPost = store.getPostById(store.currentPostId)
      const path = node.filePath
      const deletingCurrent = currentPost && (
        currentPost.filePath === path
        || (currentPost.filePath?.startsWith(`${path}/`) ?? false)
      )
      const deletedIds = new Set([id, ...(node.isFolder ? store.getDescendantIds(id) : [])])
      const deletedPosts = store.posts.filter(post => deletedIds.has(post.id) && !post.isFolder)
      const deletedRefs = new Set<string>()
      for (const post of deletedPosts) {
        if (!post.filePath) {
          continue
        }
        const content = post.id === store.currentPostId && post.contentLoaded
          ? post.content || ``
          : await getVaultPostContentForScan(handle, post)
        for (const ref of extractVaultAssetRefs(content)) {
          deletedRefs.add(ref)
        }
      }
      const remainingRefs = new Set<string>()
      for (const post of store.posts) {
        if (post.isFolder || deletedIds.has(post.id) || !post.filePath) {
          continue
        }
        const content = post.id === store.currentPostId && post.contentLoaded
          ? post.content || ``
          : await getVaultPostContentForScan(handle, post)
        for (const ref of extractVaultAssetRefs(content)) {
          remainingRefs.add(ref)
        }
      }
      const batchId = uuid()
      await moveVaultNodeToTrash(handle, path, node.isFolder ? `folder` : `file`, node.title, batchId)
      const sharedAssetRefs: string[] = []
      for (const assetPath of deletedRefs) {
        if (remainingRefs.has(assetPath)) {
          continue
        }
        try {
          if (!(await vaultPathExists(handle, assetPath, `file`))) {
            continue
          }
          await moveVaultNodeToTrash(handle, assetPath, `file`, splitVaultPath(assetPath).name, batchId)
        }
        catch (error) {
          console.warn(`Failed to move attachment to trash: ${assetPath}`, error)
          sharedAssetRefs.push(splitVaultPath(assetPath).name)
        }
      }
      await refreshVault({ preferredId: deletingCurrent ? null : store.currentPostId })
      toast.success(sharedAssetRefs.length > 0 ? `已移到回收站（部分附件移动失败）` : `已移到回收站`)
      return true
    }
    catch (err: any) {
      console.error(`Failed to delete node:`, err)
      toast.error(`删除失败: ${err?.message ?? `未知错误`}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function moveNode(sourceId: string, targetId: string | null) {
    const store = useStore()
    const source = store.getPostById(sourceId)
    if (!source) {
      return false
    }
    const target = targetId ? store.getPostById(targetId) : null
    if (targetId && (!target || !target.isFolder)) {
      toast.error(`只能移动到文件夹下`)
      return false
    }
    if (sourceId === targetId) {
      return false
    }
    if (target && source.isFolder && target.id === source.id) {
      return false
    }
    if ((source.parentId ?? null) === (target?.id ?? null)) {
      return false
    }
    if (hasSiblingTitle(source.title, target?.id ?? null, sourceId)) {
      toast.error(`目标文件夹中已存在同名内容`)
      return false
    }

    if (workspace.value.kind === `drafts`) {
      store.updatePostParentId(sourceId, target?.id ?? null)
      toast.success(`移动成功`)
      return true
    }

    const handle = getCurrentVaultHandle()
    if (!handle || !source.filePath) {
      return false
    }
    const sourcePath = source.filePath
    const targetPath = target?.filePath ?? ``
    if (source.isFolder && (targetPath === sourcePath || targetPath.startsWith(`${sourcePath}/`))) {
      toast.error(`不能将文件夹移动到其自身或子文件夹中`)
      return false
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      const { name } = splitVaultPath(sourcePath)
      const newPath = joinVaultPath(targetPath, name)
      if (newPath === sourcePath) {
        return true
      }
      if (await vaultPathExists(handle, newPath)) {
        toast.error(`目标位置已存在同名文件或文件夹`)
        return false
      }
      await moveVaultPath(handle, sourcePath, newPath, source.isFolder ? `directory` : `file`)
      const aliases = new Map([[sourcePath, newPath]])
      await refreshVault({ aliases })
      toast.success(`移动成功`)
      return true
    }
    catch (err: any) {
      console.error(`Failed to move node:`, err)
      toast.error(`移动失败: ${err?.message ?? `未知错误`}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function writePostContent(post: Post, content: string) {
    if (workspace.value.kind !== `vault` || !post.filePath) {
      return false
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    markPostSaving(post.id)
    try {
      await writeVaultFile(handle, post.filePath, content)
      post.updateDatetime = new Date()
      diskBaselines.set(`${workspace.value.vaultId}:${post.filePath}`, content)
      markPostSaved(post.id)
      return true
    }
    catch (error: any) {
      console.error(`Failed to write vault file:`, error)
      const message = error?.message ?? `未知错误`
      markPostSaveError(post.id, message)
      toast.error(`保存文件失败: ${message}`)
      return false
    }
  }

  async function saveCurrentPost() {
    const store = useStore()
    const post = store.getPostById(store.currentPostId)
    if (!post || post.isFolder) {
      return false
    }
    if (workspace.value.kind === `drafts`) {
      openSaveDraftDialog(post.id)
      return false
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      markPostSaveError(post.id, `仓库不可用`)
      return false
    }
    if (!post.contentLoaded) {
      await ensureVaultPostLoaded(post)
    }
    markPostSaving(post.id)
    try {
      let permission = await handle.queryPermission({ mode: `readwrite` })
      if (permission !== `granted`) {
        permission = await handle.requestPermission({ mode: `readwrite` })
      }
      if (permission !== `granted`) {
        markPostSaveError(post.id, `没有仓库写入权限`)
        toast.error(`没有仓库写入权限`)
        return false
      }
      const content = post.content || ``
      if (!post.filePath) {
        markPostSaveError(post.id, `缺少文件路径`)
        return false
      }
      await writeVaultFile(handle, post.filePath, content)
      diskBaselines.set(`${workspace.value.vaultId}:${post.filePath}`, content)
      post.updateDatetime = new Date()
      markPostSaved(post.id)
      toast.success(`已保存到 ${post.filePath}`)
      return true
    }
    catch (error: any) {
      console.error(`Failed to save current post:`, error)
      const message = error?.message ?? `未知错误`
      markPostSaveError(post.id, message)
      toast.error(`保存失败: ${message}`)
      return false
    }
  }

  function requestCreateDialog(mode: 'file' | 'folder' = `file`, parentId: string | null = null) {
    createDialogRequest.value = {
      mode,
      parentId,
      nonce: Date.now() + Math.random(),
    }
  }

  function openSaveDraftDialog(draftId?: string | null) {
    const store = useStore()
    const targetId = draftId ?? store.currentPostId
    const post = store.getPostById(targetId)
    if (!post || post.isFolder) {
      toast.info(`请先选择要保存的草稿文件`)
      return
    }
    saveDraftDialogDraftId.value = post.id
    saveDraftDialogOpen.value = true
  }

  function getDraftSuggestedFolderPath(draftId: string): string {
    const store = useStore()
    const post = store.getPostById(draftId)
    if (!post) {
      return ``
    }
    const parts: string[] = []
    let cursor = post.parentId ?? null
    while (cursor) {
      const parent = store.getPostById(cursor)
      if (!parent) {
        break
      }
      if (parent.isFolder) {
        parts.unshift(parent.title)
      }
      cursor = parent.parentId ?? null
    }
    return parts.join(`/`)
  }

  async function saveDraftToVault(draftId: string, vaultId: string, folderPathInput = ``): Promise<boolean> {
    if (isBusy.value) {
      return false
    }
    const store = useStore()
    const summary = vaults.value.find(vault => vault.id === vaultId)
    const handle = handles.get(vaultId)
    if (!summary || !handle) {
      toast.error(`目标仓库不存在`)
      return false
    }
    const draftPost = store.getPostById(draftId)
    if (!draftPost || draftPost.isFolder) {
      toast.error(`草稿不存在或已被移除`)
      return false
    }

    let folderPath = ``
    try {
      folderPath = normalizeVaultPath(folderPathInput)
      if (folderPath.split(`/`).some(part => part.startsWith(`.`))) {
        toast.error(`目标目录名称不能以 . 开头`)
        return false
      }
    }
    catch {
      toast.error(`目标目录路径无效`)
      return false
    }

    isBusy.value = true
    try {
      const status = await checkHandleStatus({ handle })
      if (status === `missing`) {
        updateVaultStatus(vaultId, `missing`)
        toast.error(`目标仓库文件夹无法访问`)
        return false
      }
      if (status === `needs-permission`) {
        const permission = await handle.requestPermission({ mode: `readwrite` })
        if (permission !== `granted`) {
          updateVaultStatus(vaultId, `needs-permission`)
          toast.error(`未授予目标仓库访问权限`)
          return false
        }
      }

      const fileName = ensureMarkdownExtension(draftPost.title)
      const available = await resolveAvailablePath(handle, folderPath, fileName, `file`)
      let contentToSave = draftPost.content || ``
      const draftAssetRegex = /draft-assets\/([^\s)"'<>]+)/g
      const draftAssetPaths = [...new Set([...contentToSave.matchAll(draftAssetRegex)].map(match => match[1]))]
      if (draftAssetPaths.length > 0) {
        const draftRoot = await getDraftAssetsRoot()
        if (draftRoot) {
          for (const encodedRelPath of draftAssetPaths) {
            const relPath = decodeMarkdownAttachmentPath(encodedRelPath)
            const bytes = await readDesktopBinaryFile(resolveDesktopChildPath(draftRoot, relPath))
            if (!bytes) {
              continue
            }
            const vaultAssetPath = joinVaultPath(`assets`, relPath)
            await writeVaultBinaryFile(handle, vaultAssetPath, new Uint8Array(bytes))
            const markdownVaultPath = encodeMarkdownAttachmentPath(vaultAssetPath)
            contentToSave = contentToSave.split(`draft-assets/${encodedRelPath}`).join(markdownVaultPath)
          }
        }
      }
      await writeVaultFile(handle, available.path, contentToSave)

      // Remove the draft after a successful write, then switch to the vault.
      if (workspace.value.kind === `drafts`) {
        store.delPost(draftId)
        store.persistWorkspace()
        updateDraftCount()
      }
      else {
        const snapshot = store.readNamespaceSnapshot(DRAFTS_NAMESPACE)
        const remainingPosts = snapshot.posts.filter(post => post.id !== draftId)
        const remainingIds = new Set(remainingPosts.map(post => post.id))
        store.writeNamespaceSnapshot(DRAFTS_NAMESPACE, {
          posts: remainingPosts,
          currentPostId: remainingIds.has(snapshot.currentPostId)
            ? snapshot.currentPostId
            : (remainingPosts.find(post => !post.isFolder)?.id ?? ``),
          recentPosts: snapshot.recentPosts.filter(item => remainingIds.has(item.id)),
        })
        updateDraftCount()
      }

      saveDraftDialogOpen.value = false
      saveDraftDialogDraftId.value = null
      const ok = await openVault(vaultId, { fromGesture: true, selectPath: available.path })
      if (!ok) {
        return false
      }
      gate.value = `ready`
      toast.success(`已保存到「${summary.name}」/${available.path}`)
      return true
    }
    catch (error: any) {
      console.error(`Failed to save draft to vault:`, error)
      toast.error(`保存草稿失败: ${error?.message ?? `未知错误`}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  async function saveAsCurrentPost(targetPathInput: string, options: { overwrite?: boolean } = {}): Promise<boolean> {
    const store = useStore()
    const post = store.getPostById(store.currentPostId)
    if (!post || post.isFolder || workspace.value.kind !== `vault` || !post.filePath) {
      return false
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return false
    }
    let targetPath: string
    try {
      targetPath = forEachMarkdownPath(targetPathInput)
    }
    catch {
      toast.error(`无效路径`)
      return false
    }
    if (!targetPath) {
      toast.error(`缺少文件名`)
      return false
    }
    if (!post.contentLoaded) {
      await ensureVaultPostLoaded(post)
    }
    isBusy.value = true
    try {
      await flushBeforeSwitch()
      if (targetPath === post.filePath) {
        return await saveCurrentPost()
      }
      if (await vaultPathExists(handle, targetPath) && !options.overwrite) {
        toast.error(`目标路径已存在`)
        return false
      }
      markPostSaving(post.id)
      await writeVaultFile(handle, targetPath, post.content)
      const oldPath = post.filePath
      try {
        await removeVaultPath(handle, oldPath, `file`)
      }
      catch (error) {
        console.warn(`Failed to remove old file after save as:`, error)
      }
      diskBaselines.delete(`${workspace.value.vaultId}:${oldPath}`)
      const aliases = new Map([[oldPath, targetPath]])
      await refreshVault({ aliases, preferredId: post.id, selectPath: targetPath })
      markPostSaved(store.currentPostId)
      toast.success(`已另存为 ${targetPath}`)
      return true
    }
    catch (error: any) {
      console.error(`Failed to save as:`, error)
      const message = error?.message ?? `未知错误`
      markPostSaveError(post.id, message)
      toast.error(`另存失败: ${message}`)
      return false
    }
    finally {
      isBusy.value = false
    }
  }

  function forEachMarkdownPath(input: string): string {
    const trimmed = input.trim()
    if (!trimmed) {
      return ``
    }
    const { parent, name } = splitVaultPath(trimmed)
    if (!name) {
      return ``
    }
    const fileName = ensureMarkdownExtension(name)
    return joinVaultPath(parent, fileName)
  }

  async function checkCurrentExternalChange(options: { silent?: boolean } = {}) {
    if (gate.value !== `ready` || workspace.value.kind !== `vault` || isBusy.value || conflict.value) {
      return
    }
    const store = useStore()
    const post = store.getPostById(store.currentPostId)
    if (!post || post.isFolder || !post.filePath) {
      return
    }
    const handle = getCurrentVaultHandle()
    if (!handle) {
      return
    }
    if (!post.contentLoaded) {
      await ensureVaultPostLoaded(post)
      return
    }
    const key = `${workspace.value.vaultId}:${post.filePath}`
    try {
      const diskContent = await readVaultFile(handle, post.filePath)
      const baseline = diskBaselines.get(key)
      if (baseline === undefined) {
        diskBaselines.set(key, diskContent)
        if (diskContent !== post.content) {
          setConflict(post, diskContent)
        }
        return
      }
      if (diskContent === baseline) {
        return
      }
      if (diskContent === post.content) {
        diskBaselines.set(key, diskContent)
        return
      }
      setConflict(post, diskContent)
    }
    catch (error: any) {
      if (error?.name === `NotFoundError`) {
        const baseline = diskBaselines.get(key)
        diskBaselines.delete(key)
        if (baseline !== undefined && !options.silent) {
          toast.error(`文件已被外部删除或移动，正在刷新仓库`)
          await refreshVault()
        }
      }
      else {
        console.error(`Failed to check external change:`, error)
      }
    }
  }

  function setConflict(post: Post, diskContent: string) {
    const fileName = post.filePath?.split(`/`).pop() || `${post.title}.md`
    const diff = createTwoFilesPatch(
      fileName,
      fileName,
      post.content || ``,
      diskContent,
    )
    conflict.value = {
      postId: post.id,
      diffContent: diff,
      diskContent,
    }
  }

  function acceptDiskVersion() {
    const current = conflict.value
    if (!current || workspace.value.kind !== `vault`) {
      conflict.value = null
      return
    }
    const store = useStore()
    const post = store.getPostById(current.postId)
    if (post) {
      store.syncFileToPost(post.id, current.diskContent)
      post.history ??= []
      post.history.unshift({
        datetime: new Date().toLocaleString(`zh-CN`),
        content: current.diskContent,
      })
      post.history.length = Math.min(post.history.length, 10)
      if (post.filePath) {
        diskBaselines.set(`${workspace.value.vaultId}:${post.filePath}`, current.diskContent)
      }
      markPostSaved(post.id)
      toast.success(`已载入磁盘内容`)
    }
    conflict.value = null
    scheduleExternalReconcile()
  }

  async function keepLocalVersion() {
    const current = conflict.value
    if (!current || workspace.value.kind !== `vault`) {
      conflict.value = null
      return
    }
    const store = useStore()
    const post = store.getPostById(current.postId)
    if (post) {
      const ok = await writePostContent(post, post.content || ``)
      if (ok) {
        toast.success(`已保存当前内容到文件`)
      }
    }
    conflict.value = null
    scheduleExternalReconcile()
  }

  function expandAll() {
    const store = useStore()
    store.posts.forEach((post) => {
      if (post.isFolder) {
        post.collapsed = false
      }
    })
  }

  function collapseAll() {
    const store = useStore()
    store.posts.forEach((post) => {
      if (post.isFolder) {
        post.collapsed = true
      }
    })
  }

  async function resolveAvailablePath(
    handle: FileSystemDirectoryHandle,
    parentPath: string,
    name: string,
    type: `file` | `directory`,
  ): Promise<{ path: string, name: string }> {
    let candidateName = name
    let counter = 0
    while (true) {
      const path = joinVaultPath(parentPath, candidateName)
      if (!(await vaultPathExists(handle, path))) {
        return { path, name: candidateName }
      }
      counter++
      if (type === `file`) {
        const extIdx = name.lastIndexOf(`.`)
        const base = extIdx > 0 ? name.slice(0, extIdx) : name
        const ext = extIdx > 0 ? name.slice(extIdx) : ``
        candidateName = `${base}-${counter}${ext}`
      }
      else {
        candidateName = `${name}-${counter}`
      }
    }
  }

  function clearConflict() {
    conflict.value = null
  }

  function setupExternalChangeWatchers() {
    if (typeof window === `undefined`) {
      return () => {}
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const scheduleCheck = () => {
      if (document.hidden) {
        return
      }
      if (timer) {
        clearTimeout(timer)
      }
      timer = setTimeout(() => {
        void reconcileExternalChanges()
      }, 300)
    }
    const onVisibility = () => {
      if (!document.hidden) {
        scheduleCheck()
      }
    }
    window.addEventListener(`focus`, scheduleCheck)
    document.addEventListener(`visibilitychange`, onVisibility)
    return () => {
      if (timer) {
        clearTimeout(timer)
      }
      window.removeEventListener(`focus`, scheduleCheck)
      document.removeEventListener(`visibilitychange`, onVisibility)
    }
  }

  return {
    gate,
    gateError,
    isBusy,
    vaults,
    workspace,
    pendingVaultId,
    pendingVault,
    currentVault,
    currentWorkspaceName,
    saveAsDialogOpen,
    saveDraftDialogOpen,
    saveDraftDialogDraftId,
    createDialogRequest,
    conflict,
    draftCount,
    postSaveStates,
    postSaveErrors,
    savedNoticePostId,
    isFileSystemAPISupported,
    isVaultWorkspace,
    isDraftsWorkspace,
    treeNodes,
    getCurrentVaultHandle,
    init,
    unlockPendingVault,
    switchToVault,
    enterDrafts,
    pickVaultDirectory,
    addPickedVault,
    getVaultFolderTree,
    relinkVault,
    removeVault,
    refreshCurrent,
    refreshVault,
    createFile,
    createFolder,
    renameNode,
    deleteNode,
    moveNode,
    writePostContent,
    saveCurrentPost,
    saveAsCurrentPost,
    requestCreateDialog,
    openSaveDraftDialog,
    getDraftSuggestedFolderPath,
    saveDraftToVault,
    checkCurrentExternalChange,
    acceptDiskVersion,
    keepLocalVersion,
    clearConflict,
    reconcileExternalChanges,
    markPostDirty,
    markPostSaving,
    markPostSaved,
    markPostSaveError,
    clearPostSaveState,
    hasUnsavedChanges,
    ensureVaultPostLoaded,
    saveVaultImage,
    saveVaultAttachment,
    openAttachment,
    readVaultImageFile,
    readDraftAssetFile,
    inlineVaultImagesInHtml,
    inlineVaultAttachmentsInHtml,
    removeLocalAttachmentsForPlatformCopy,
    replaceVaultPdfEmbedsForExport,
    trashVaultAttachment,
    renameVaultAttachment,
    deleteVaultAttachment,
    countAttachmentReferences,
    readVaultPostContentsForSearch,
    writeVaultPostContentFromSearch,
    findUnusedAttachments,
    trashAttachments,
    listTrashEntries,
    restoreTrashEntry,
    permanentlyDeleteTrashEntry,
    emptyTrash,
    cleanupExpiredTrash,
    getVaultImageDisplayUrl,
    decorateVaultImages,
    decorateVaultAttachments,
    legacyImageMigration,
    detectLegacyImageMigration,
    startLegacyImageMigration,
    deferLegacyImageMigration,
    closeLegacyImageMigrationDialog,
    updateDraftCount,
    expandAll,
    collapseAll,
    onBeforeWorkspaceSwitch,
    setupExternalChangeWatchers,
    flushBeforeSwitch,
  }
})
