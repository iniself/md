<script setup lang="ts">
import type { Editor } from 'codemirror'
import type { Component, ComponentPublicInstance } from 'vue'
import imageCompression from 'browser-image-compression'
import { fromTextArea } from 'codemirror'
import { ChartCandlestick, Code, Eye, FileText, FolderPlus, MessagesSquare, Pen, PlusSquare, Sigma, Smile, Table, TriangleAlert, Workflow } from 'lucide-vue-next'
import { onMounted, onUnmounted, watch } from 'vue'
import {
  AIPolishButton,
  AIPolishPopover,
  useAIPolish,
} from '@/components/AIPolish'
import EmojiPicker from '@/components/CodemirrorEditor/EmojiPicker.vue'
import SaveAsFile from '@/components/CodemirrorEditor/SaveAsFile.vue'
import MathEditorDialog from '@/components/MathEditorDialog.vue'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { SearchTab } from '@/components/ui/search-tab'
import LegacyImageMigrationDialog from '@/components/Vault/LegacyImageMigrationDialog.vue'
import SaveDraftToVaultDialog from '@/components/Vault/SaveDraftToVaultDialog.vue'
import getImgHostOptions from '@/composables/imageHostOptions'
import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import { altKey, altSign, ctrlKey, ctrlSign } from '@/config'
import { infographicDSLStore, mathDSLStore, mermaidDSLStore } from '@/lib/utils'
import { useEmojiStore } from '@/stores/emoji'
import { useVaultStore } from '@/stores/vault'
import { checkImage, formatFileSize, toBase64 } from '@/utils'
import { decodeMarkdownAttachmentPath, encodeMarkdownAttachmentPath, escapeMarkdownLinkText } from '@/utils/attachments'
import { createExtraKeys, insertSnippet } from '@/utils/editor'
import { ensureFluentLoaded } from '@/utils/emojiRegistry'
import fetch from '@/utils/fetch'
import { fileMigrate, fileUpload } from '@/utils/file'
import { svgToTransparentPng } from '@/utils/svg2png'

const store = useStore()
const vaultStore = useVaultStore()
const displayStore = useDisplayStore()

const { isDark, output, editor, viewMode } = storeToRefs(store)
const { editorRefresh } = store

const currentPost = computed(() => store.getPostById(store.currentPostId))
const hasCurrentPost = computed(() => !!currentPost.value && !currentPost.value.isFolder)

async function decoratePreviewImages() {
  await nextTick()
  if (!vaultStore.isVaultWorkspace && !vaultStore.isDraftsWorkspace) {
    return
  }
  const outputEl = document.querySelector(`#output`)
  if (outputEl) {
    await vaultStore.decorateVaultImages(outputEl)
    await vaultStore.decorateVaultAttachments(outputEl)
  }
}

watch(output, () => {
  void decoratePreviewImages()
}, { flush: `post` })

watch(() => vaultStore.workspace, () => {
  void decoratePreviewImages()
})

const { toggleShowUploadImgDialog, toggleShowUploadImgToAnotherHostDialog } = displayStore

const backLight = ref(false)
const isCoping = ref(false)
const triggerFocus = ref(false)

function startCopy() {
  backLight.value = true
  isCoping.value = true
}

// 拷贝结束
function endCopy() {
  backLight.value = false
  setTimeout(() => {
    isCoping.value = false
  }, 800)
}

const showEditor = ref(true)

// 切换编辑/预览视图（仅限移动端）
function toggleView() {
  showEditor.value = !showEditor.value
}

const {
  AIPolishBtnRef,
  AIPolishPopoverRef,
  selectedText,
  position,
  isDragging,
  startDrag,
  initPolishEvent,
  recalcPos,
} = useAIPolish()

const previewRef = useTemplateRef<HTMLDivElement>(`previewRef`)

const { confirm: confirmAttachmentAction, dialog: attachmentConfirmDialog } = useCustomConfirmDialog()
interface PreviewAttachmentMenuState {
  x: number
  y: number
  src: string
  kind: `image` | `media` | `pdf` | `attachment`
}
const attachmentMenu = ref<PreviewAttachmentMenuState | null>(null)
const isOpenAttachmentRenameDialog = ref(false)
const attachmentRenameSrc = ref(``)
const attachmentRenameInput = ref(``)

function getAttachmentDisplayName(src: string) {
  const clean = src.split(/[?#]/)[0]
  const name = clean.split(`/`).pop() || src
  try {
    return decodeURIComponent(name)
  }
  catch {
    return name
  }
}

function findPreviewAttachment(target: HTMLElement) {
  if ((!vaultStore.isVaultWorkspace && !vaultStore.isDraftsWorkspace) || target.closest(`[data-attachment-missing]`)) {
    return null
  }
  const card = target.closest(`.docsplus-attachment-card[data-attachment-src]`) as HTMLElement | null
  if (card) {
    const src = card.getAttribute(`data-attachment-src`) || ``
    if (src) {
      return { src, kind: `attachment` as const }
    }
  }
  const localImage = target.closest(`img[data-vault-src]`) as HTMLImageElement | null
  if (localImage) {
    const src = localImage.getAttribute(`data-vault-src`) || ``
    if (src) {
      return { src, kind: `image` as const }
    }
  }
  const figure = target.closest(`figure`)
  if (figure) {
    const figureImage = figure.querySelector(`img[data-vault-src]`) as HTMLImageElement | null
    if (figureImage) {
      const src = figureImage.getAttribute(`data-vault-src`) || ``
      if (src) {
        return { src, kind: `image` as const }
      }
    }
  }
  const embed = target.closest(`[data-attachment-embed][data-attachment-src]`) as HTMLElement | null
  if (embed) {
    const src = embed.getAttribute(`data-attachment-src`) || ``
    if (src) {
      const ext = decodeMarkdownAttachmentPath(src.split(`.`).pop()?.split(/[?#]/)[0] || ``).toLowerCase()
      return { src, kind: ext === `pdf` ? `pdf` as const : `media` as const }
    }
  }
  return null
}

function onPreviewAttachmentContextMenu(e: MouseEvent) {
  const info = findPreviewAttachment(e.target as HTMLElement)
  if (!info) {
    return
  }
  e.preventDefault()
  e.stopPropagation()
  attachmentMenu.value = {
    x: e.clientX,
    y: e.clientY,
    ...info,
  }
}

function closeAttachmentMenu() {
  attachmentMenu.value = null
}

function onPreviewAttachmentMenuButtonClick(e: MouseEvent) {
  const button = (e.target as HTMLElement).closest(`[data-attachment-pdf-action]`) as HTMLElement | null
  if (!button) {
    return false
  }
  const embed = button.closest(`[data-attachment-embed][data-attachment-src]`) as HTMLElement | null
  const src = embed?.getAttribute(`data-attachment-src`) || ``
  if (!src) {
    return true
  }
  e.preventDefault()
  e.stopPropagation()
  const action = button.getAttribute(`data-attachment-pdf-action`)
  if (action === `rename`) {
    openRenameAttachmentDialog(src)
  }
  else if (action === `delete`) {
    void requestDeleteAttachment(src)
  }
  return true
}

async function openAttachmentFromMenu() {
  const menu = attachmentMenu.value
  attachmentMenu.value = null
  if (menu) {
    await vaultStore.openAttachment(menu.src)
  }
}

function openRenameAttachmentDialog(src: string) {
  attachmentMenu.value = null
  attachmentRenameSrc.value = src
  attachmentRenameInput.value = getAttachmentDisplayName(src)
  isOpenAttachmentRenameDialog.value = true
}

function startRenameAttachmentFromMenu() {
  const menu = attachmentMenu.value
  if (!menu) {
    return
  }
  openRenameAttachmentDialog(menu.src)
}

async function confirmRenameAttachment() {
  if (!attachmentRenameSrc.value) {
    return
  }
  const ok = await vaultStore.renameVaultAttachment(attachmentRenameSrc.value, attachmentRenameInput.value)
  if (ok) {
    isOpenAttachmentRenameDialog.value = false
  }
}

async function requestDeleteAttachment(src: string) {
  attachmentMenu.value = null
  const stats = await vaultStore.countAttachmentReferences(src)
  const currentPart = stats.current > 0
    ? `移除当前文档 ${stats.current} 处引用`
    : `移除当前文档中的引用`
  const otherPart = stats.other > 0
    ? `；其他文档 ${stats.other} 处保留并提示已删除`
    : ``
  const description = `${currentPart}${otherPart}；附件移入回收站，90 天后自动删除。是否继续？`
  const ok = await confirmAttachmentAction({
    title: `删除附件`,
    description,
    confirmText: `移到回收站`,
  })
  if (!ok) {
    return
  }
  await vaultStore.deleteVaultAttachment(src)
}

async function deleteAttachmentFromMenu() {
  const menu = attachmentMenu.value
  if (!menu) {
    return
  }
  await requestDeleteAttachment(menu.src)
}

const timeout = ref<NodeJS.Timeout>()

// 使浏览区与编辑区滚动条建立同步联系
function leftAndRightScroll() {
  if (!previewRef.value || !editor.value) {
    return
  }
  const scrollCB = (text: string) => {
    // AIPolishBtnRef.value?.close()
    if (!previewRef.value || !editor.value) {
      return
    }

    let source: HTMLElement
    let target: HTMLElement

    clearTimeout(timeout.value)
    if (text === `preview`) {
      source = previewRef.value
      const editorScroll = document.querySelector<HTMLElement>(`.CodeMirror-scroll`)
      if (!editorScroll) {
        return
      }
      target = editorScroll

      editor.value.off(`scroll`, editorScrollCB)
      timeout.value = setTimeout(() => {
        editor.value?.on(`scroll`, editorScrollCB)
      }, 300)
    }
    else {
      const editorScroll = document.querySelector<HTMLElement>(`.CodeMirror-scroll`)
      if (!editorScroll) {
        return
      }
      source = editorScroll
      target = previewRef.value

      target.removeEventListener(`scroll`, previewScrollCB, false)
      timeout.value = setTimeout(() => {
        previewRef.value?.addEventListener(`scroll`, previewScrollCB, false)
      }, 300)
    }

    const percentage
      = source.scrollTop / (source.scrollHeight - source.offsetHeight)
    const height = percentage * (target.scrollHeight - target.offsetHeight)

    target.scrollTo(0, height)
  }

  function editorScrollCB() {
    scrollCB(`editor`)
  }

  function previewScrollCB() {
    scrollCB(`preview`)
  }

  previewRef.value.addEventListener(`scroll`, previewScrollCB, false)
  editor.value.on(`scroll`, editorScrollCB)
}

const migrateImg: MigrateContent = {
  file: null,
  order: -1,
  oldUrl: ``,
  type: 'image',
}

async function onPreviewIMGMenu(imgEl: HTMLImageElement) {
  const imgUrl = imgEl.getAttribute(`src`)
  if (!imgUrl) {
    return
  }
  try {
    const vaultSrc = imgEl.getAttribute(`data-vault-src`)
    if (vaultSrc) {
      const file = vaultSrc.startsWith(`draft-assets/`)
        ? await vaultStore.readDraftAssetFile(vaultSrc)
        : await vaultStore.readVaultImageFile(vaultSrc)
      if (!file) {
        toast.error(`获取图片失败，请手动操作`)
        return
      }
      displayStore.migrateType = `image`
      displayStore.migrateSize = formatFileSize(file.size)
      toggleShowUploadImgToAnotherHostDialog()
      migrateImg.file = file
      migrateImg.oldUrl = vaultSrc
      migrateImg.type = 'image'
      return
    }

    const migrateImgBlob: Blob = await fetch.get(imgUrl!, {
      responseType: `blob`,
    })
    displayStore.migrateType = `image`
    displayStore.migrateSize = formatFileSize(migrateImgBlob.size)
    toggleShowUploadImgToAnotherHostDialog()
    if (migrateImgBlob) {
      const ext = migrateImgBlob.type.split(`/`)[1]
      const random = crypto.randomUUID()
      const filename = `${random}.${ext}`

      migrateImg.file = new File([migrateImgBlob], filename, {
        type: migrateImgBlob.type,
      })
      migrateImg.oldUrl = imgUrl
      migrateImg.type = 'image'
    }
    else {
      toast.error(`获取图片失败，请手动操作`)
    }
  }
  catch (err) {
    console.error(err)
    toast.error(`获取图片失败，请手动操作`)
  }
}

async function onPreviewSVGMigrateIMGMenu(svgEl: SVGSVGElement, type: MigrateType) {
  const figureEl = svgEl.closest(`figure`)
  if (!figureEl || !figureEl.id)
    return

  let dsl = ``
  let order = -1

  if (type === 'infographic') {
    [order, dsl] = infographicDSLStore.getById(figureEl.id)
  }
  else if (type === 'mermaid') {
    [order, dsl] = mermaidDSLStore.getById(figureEl.id)
  }

  try {
    const migrateImgBlob = await svgToTransparentPng(svgEl)
    displayStore.migrateType = `svg`
    displayStore.migrateSize = formatFileSize(migrateImgBlob.size)
    toggleShowUploadImgToAnotherHostDialog()
    if (migrateImgBlob) {
      const ext = migrateImgBlob.type.split(`/`)[1]
      const random = crypto.randomUUID()
      const filename = `${random}.${ext}`

      migrateImg.file = new File([migrateImgBlob], filename, {
        type: migrateImgBlob.type,
      })
      migrateImg.oldUrl = dsl
      migrateImg.order = order
      migrateImg.type = type
    }
    else {
      toast.error(`获取图片失败，请手动操作`)
    }
  }
  catch (err) {
    console.error(err)
    toast.error(`获取图片失败，请手动操作`)
  }
}

const showMathDialog = ref(false)
const mathLatex = ref<LatexContent>({ initialDSL: '', modifyDSL: '', latexStyle: 'block', id: '', index: -1 })

async function onPreviewMathModifyMenu(mathEl: SVGSVGElement, type: string) {
  if (type !== 'math')
    return

  const latexStyle: LatexStyle = mathEl.classList.contains('math-span') ? 'inline' : 'block'
  const [index, latex] = mathDSLStore.getById(mathEl.id, latexStyle)
  mathLatex.value = {
    initialDSL: latex ?? '',
    modifyDSL: '',
    latexStyle,
    id: mathEl.id,
    index,
  }
  showMathDialog.value = true
}
const showContent = ref(false)
const showContentType = ref<'image' | 'svg'>('image')
const contentOrUrl = ref('')

async function onPreviewContextMenu(e: MouseEvent) {
  if (onPreviewAttachmentMenuButtonClick(e)) {
    return
  }
  const attachmentEl = (e.target as HTMLElement).closest(`[data-attachment-open]`) as HTMLElement | null
  if (attachmentEl) {
    e.preventDefault()
    e.stopPropagation()
    const src = attachmentEl.getAttribute(`data-attachment-src`)
    if (src) {
      await vaultStore.openAttachment(src)
    }
    return
  }
  const svgElement = (e.target as HTMLElement).closest(`svg`)
  const imgEl = (e.target as HTMLElement).closest(`img`)

  if (!svgElement && !imgEl)
    return

  if (e.metaKey || e.ctrlKey) {
    if (svgElement) {
      e.preventDefault()
      showContent.value = true
      showContentType.value = 'svg'
      contentOrUrl.value = svgElement.outerHTML
    }

    if (imgEl) {
      e.preventDefault()
      showContentType.value = 'image'
      showContent.value = true
      contentOrUrl.value = imgEl.src
    }
    return
  }

  if (svgElement) {
    const id = svgElement.id

    if (id.startsWith('mermaid')) {
      e.preventDefault()
      onPreviewSVGMigrateIMGMenu(svgElement, 'mermaid')
    }

    if (id.startsWith('infographic')) {
      e.preventDefault()
      onPreviewSVGMigrateIMGMenu(svgElement, 'infographic')
    }

    if (id.startsWith('math')) {
      e.preventDefault()
      onPreviewMathModifyMenu(svgElement, 'math')
    }
  }

  if (imgEl) {
    e.preventDefault()
    onPreviewIMGMenu(imgEl)
  }
}

function attachPreviewListener() {
  const el = previewRef.value
  if (!el) {
    return
  }
  el.removeEventListener(`click`, onPreviewContextMenu)
  el.removeEventListener(`contextmenu`, onPreviewAttachmentContextMenu)
  el.addEventListener(`click`, onPreviewContextMenu)
  el.addEventListener(`contextmenu`, onPreviewAttachmentContextMenu)
}

onMounted(() => {
  setTimeout(() => {
    if (hasCurrentPost.value) {
      leftAndRightScroll()
    }
  }, 300)
  document.addEventListener(`click`, closeAttachmentMenu)
})

onUnmounted(() => {
  document.removeEventListener(`click`, closeAttachmentMenu)
  const el = previewRef.value
  if (!el)
    return
  el.removeEventListener(`click`, onPreviewContextMenu)
  el.removeEventListener(`contextmenu`, onPreviewAttachmentContextMenu)
})

const searchTabRef
  = useTemplateRef<InstanceType<typeof SearchTab>>(`searchTabRef`)

function openSearchWithSelection(cm: Editor) {
  const selected = cm.getSelection().trim()
  if (!searchTabRef.value)
    return

  if (selected) {
    // 自动带入选中文本
    searchTabRef.value.setSearchWord(selected)
  }
  else {
    // 仅打开面板
    searchTabRef.value.showSearchTab = true
  }
}

function handleGlobalKeydown(e: KeyboardEvent) {
  if (e.key === `Escape` && searchTabRef.value?.showSearchTab) {
    searchTabRef.value.showSearchTab = false
    e.preventDefault()
    editor.value?.focus()
  }
  if (e.key === `Escape` && showMathDialog.value === true) {
    e.preventDefault()
    e.stopPropagation()
  }

  if (e.key === `Escape` && (e.metaKey || e.ctrlKey) && showMathDialog.value === true) {
    e.preventDefault()
    e.stopPropagation()
    showMathDialog.value = false
  }
}

onMounted(() => {
  document.addEventListener(`keydown`, handleGlobalKeydown)
})

function beforeUpload(file: File) {
  // validate image
  const checkResult = checkImage(file)
  if (!checkResult.ok) {
    toast.error(checkResult.msg)
    return false
  }

  // check image host
  let imgHost = localStorage.getItem(`imgHost`) || ((store.isElectron || store.isTauri) ? `vault` : `github`)
  if ((store.isElectron || store.isTauri) && imgHost === `local`) {
    imgHost = `vault`
  }
  localStorage.setItem(`imgHost`, imgHost)

  if (imgHost === `vault`) {
    if (!(vaultStore.isVaultWorkspace || vaultStore.isDraftsWorkspace) || !(store.isElectron || store.isTauri)) {
      toast.error(`“仓库本地图片”需要先打开桌面端工作区`)
      return false
    }
    return true
  }

  const config = localStorage.getItem(`${imgHost}Config`)
  const isValidHost = imgHost === `default` || config
  if (!isValidHost) {
    const imgHostLabel = getImgHostOptions().find(item => item.value === imgHost)?.label
    toast.error(`请先配置 ${imgHostLabel} 图床参数`)
    return false
  }

  return true
}

function beforeMigrate(file: File) {
  const checkResult = checkImage(file)
  if (!checkResult.ok) {
    toast.error(checkResult.msg)
    return false
  }

  let imgMigrateHost = localStorage.getItem(`imgMigrateHost`) || ((store.isElectron || store.isTauri) ? `vault` : `github`)
  if ((store.isElectron || store.isTauri) && imgMigrateHost === `local`) {
    imgMigrateHost = `vault`
  }
  localStorage.setItem(`imgMigrateHost`, imgMigrateHost)

  if (imgMigrateHost === `vault`) {
    if (!(vaultStore.isVaultWorkspace || vaultStore.isDraftsWorkspace) || !(store.isElectron || store.isTauri)) {
      toast.error(`“仓库本地图片”需要先打开桌面端工作区`)
      return false
    }
    return true
  }

  const config = localStorage.getItem(`${imgMigrateHost}Config`)
  const isValidHost = imgMigrateHost === `default` || config
  if (!isValidHost) {
    const imgHostLabel = getImgHostOptions().find(item => item.value === imgMigrateHost)?.label
    toast.error(`请先配置 ${imgHostLabel} 图床参数`)
    return false
  }

  return true
}

// 图片上传结束
function uploaded(imageUrl: string) {
  if (!imageUrl) {
    toast.error(`上传图片未知异常`)
    return
  }
  setTimeout(() => {
    toggleShowUploadImgDialog(false)
  }, 1000)
  // 上传成功，获取光标
  const cursor = editor.value!.getCursor()
  const markdownImage = `![](${imageUrl})`
  // 将 Markdown 形式的 URL 插入编辑框光标所在位置
  toRaw(store.editor!).replaceSelection(`\n${markdownImage}\n`, cursor as any)
  toast.success(`图片上传成功`)
}

// 图片迁移结束
function migrated(newUrl: string, oldUrl: string, type: string, order: number) {
  if (!newUrl) {
    toast.error(`上传图片未知异常`)
    return
  }
  setTimeout(() => {
    toggleShowUploadImgToAnotherHostDialog(false)
  }, 1000)

  const cm = editor.value!

  if (type === 'infographic' || type === 'mermaid') {
    const oldContent = cm!.getValue()
    if (order === -1) {
      toast.error('SVG 转图片出现问题！')
      return
    }

    const infographicRegex
      = /^```(infographic)([^\r\n]*)\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm

    const mermaidRegex
      = /^```(mermaid)([^\r\n]*)\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm

    const matches = [...oldContent.matchAll(type === 'infographic' ? infographicRegex : mermaidRegex)]

    const match = matches[order]

    const fullBlock = match[0]

    const headerLine = match[2].trim()
    const code = match[3]

    const parts = headerLine.split(/\s+/)

    const size = parts.length >= 1 ? parts[0] : null
    const caption = parts.length >= 2 ? parts.slice(1).join(` `) : null

    if (code.trim() === oldUrl.trim()) {
      const start = match.index!

      const sizeStr = size ? `=${size}` : ``
      const captionStr = caption || ``
      const replacement = `![${captionStr}](${newUrl} ${sizeStr})`

      const from = cm.posFromIndex(start)
      const to = cm.posFromIndex(start + fullBlock.length)

      cm.replaceRange(replacement, from, to)
      toast.success(`${type} 转图片成功`)
    }
    else {
      toast.error('SVG 转图片出现问题！')
    }
  }
  else if (type === 'image') {
    const indices: number[] = []
    let startIndex = 0
    while (true) {
      const oldContent = cm!.getValue()
      const index = oldContent.indexOf(oldUrl, startIndex)
      if (index === -1)
        break
      indices.push(index)
      startIndex = index + newUrl.length

      const from = cm.posFromIndex(index)
      const to = cm.posFromIndex(index + oldUrl.length)

      cm.replaceRange(newUrl, from, to)
    }

    toast.success(`${indices.length} 张图片迁移成功`)
  }
}

const isImgLoading = ref(false)

async function compressImage(file: File) {
  const options = {
    maxSizeMB: 1,
    maxWidthOrHeight: 1920,
    useWebWorker: true,
  }
  if (file.type === 'image/gif') {
    toast.warning('压缩对 gif 无效')
    return file
  }
  const compressedFile = await imageCompression(file, options)
  return compressedFile
}

const isUploadWithDefaultImageHostConfirmDialog = ref(false)
const pendingFile = ref<File | null>(null)
const pendingCb = ref<((url: any) => void) | undefined>()
const pendingApplyUrl = ref<boolean | undefined>(true)

async function uploadImage(
  file: File,
  cb?: { (url: any, data: string): void, (arg0: unknown): void } | undefined,
  applyUrl?: boolean,
) {
  const imgHost = localStorage.getItem(`imgHost`)
  if (imgHost === `default`) {
    pendingFile.value = file
    pendingCb.value = cb
    pendingApplyUrl.value = applyUrl
    isUploadWithDefaultImageHostConfirmDialog.value = true
  }
  else {
    await uploadImageReal(file, cb, applyUrl)
  }
}

async function migrateImage(
  cb?: { (url: any, data: string): void, (arg0: unknown): void } | undefined,
  applyUrl?: boolean,
) {
  const imgHost = localStorage.getItem(`imgHost`)
  if (!migrateImg.file) {
    return
  }
  if (beforeMigrate(migrateImg.file)) {
    if (imgHost === `default`) {
      pendingFile.value = migrateImg.file
      pendingCb.value = cb
      pendingApplyUrl.value = applyUrl
      isUploadWithDefaultImageHostConfirmDialog.value = true
    }
    else {
      await migrateImageReal(migrateImg.file, migrateImg.oldUrl, migrateImg.type, migrateImg.order, cb, applyUrl)
    }
  }
}

async function confirmUploadWithDefaultHost() {
  if (pendingFile.value) {
    await uploadImageReal(pendingFile.value, pendingCb.value, pendingApplyUrl.value)
  }
  isUploadWithDefaultImageHostConfirmDialog.value = false
  pendingFile.value = null
  pendingCb.value = undefined
}

async function saveVaultImageForMarkdown(file: File): Promise<string> {
  const path = await vaultStore.saveVaultImage(file)
  if (!path) {
    throw new Error(`保存图片到仓库失败，请确认已打开仓库`)
  }
  return encodeMarkdownAttachmentPath(path)
}

async function uploadImageReal(
  file?: File,
  cb?: { (url: any, data: string): void, (arg0: unknown): void } | undefined,
  applyUrl?: boolean,
) {
  try {
    if (!file)
      return
    isImgLoading.value = true

    // compress image if useCompression is true
    const useCompression = localStorage.getItem(`useCompression`) === `true`
    if (useCompression) {
      file = await compressImage(file)
    }

    const base64Content = await toBase64(file)
    const imgHost = localStorage.getItem(`imgHost`)
    const url = imgHost === `vault`
      ? await saveVaultImageForMarkdown(file)
      : await fileUpload(base64Content, file)
    if (cb) {
      cb(url, base64Content)
    }
    else {
      uploaded(url)
    }
    if (applyUrl) {
      return uploaded(url)
    }
  }
  catch (err) {
    toast.error((err as any).message)
    if (cb) {
      cb('', '')
    }
  }
  finally {
    isImgLoading.value = false
    pendingFile.value = null
    pendingCb.value = undefined
    isUploadWithDefaultImageHostConfirmDialog.value = false
  }
}

async function migrateImageReal(
  file?: File,
  oldUrl?: string,
  type?: MigrateType,
  order?: number,
  cb?: { (url: any, data: string): void, (arg0: unknown): void } | undefined,
  applyUrl?: boolean,
) {
  try {
    if (!file)
      return
    isImgLoading.value = true

    const useMigrateCompression = localStorage.getItem(`useMigrateCompression`) === `true`
    if (useMigrateCompression) {
      file = await compressImage(file)
    }

    const base64Content = await toBase64(file)
    const imgMigrateHost = localStorage.getItem(`imgMigrateHost`)
    const url = imgMigrateHost === `vault`
      ? await saveVaultImageForMarkdown(file)
      : await fileMigrate(base64Content, file)
    if (cb) {
      cb(url, base64Content)
    }
    else {
      migrated(url, oldUrl!, type!, order!)
    }
    if (applyUrl) {
      return migrated(url, oldUrl!, type!, order!)
    }
  }
  catch (err) {
    toast.error((err as any).message)
    if (cb) {
      cb('', '')
    }
  }
  finally {
    isImgLoading.value = false
    pendingFile.value = null
    pendingCb.value = undefined
    isUploadWithDefaultImageHostConfirmDialog.value = false
  }
}

function cancelUpload() {
  pendingFile.value = null
  pendingCb.value = undefined
  isUploadWithDefaultImageHostConfirmDialog.value = false
}

// 从文件列表中查找一个 md 文件并解析
async function getMd({ list }: { list: { path: string, file: File }[] }) {
  return new Promise<{ str: string, file: File, path: string }>((resolve) => {
    const { path, file } = list.find(item => item.path.match(/\.md$/))!
    const reader = new FileReader()
    reader.readAsText(file!, `UTF-8`)
    reader.onload = (evt) => {
      resolve({
        str: evt.target!.result as string,
        file,
        path,
      })
    }
  })
}

// 转换文件系统句柄中的文件为文件列表
async function showFileStructure(root: any) {
  const result = []
  let cwd = ``
  try {
    const dirs = [root]
    for (const dir of dirs) {
      cwd += `${dir.name}/`
      for await (const [, handle] of dir) {
        if (handle.kind === `file`) {
          result.push({
            path: cwd + handle.name,
            file: await handle.getFile(),
          })
        }
        else {
          result.push({
            path: `${cwd + handle.name}/`,
          })
          dirs.push(handle)
        }
      }
    }
  }
  catch (err) {
    console.error(err)
  }
  return result
}

// 上传 md 中的图片
async function uploadMdImg({
  md,
  list,
}: {
  md: { str: string, path: string, file: File }
  list: { path: string, file: File }[]
}) {
  // 获取所有相对地址的图片
  const mdImgList = [...(md.str.matchAll(/!\[(.*?)\]\((.*?)\)/g) || [])].filter(item => item)
  const root = md.path.match(/.+?\//)![0]
  const resList = await Promise.all<{ matchStr: string, url: string }>(
    mdImgList.map((item) => {
      return new Promise((resolve) => {
        let [, , matchStr] = item
        matchStr = matchStr.replace(/^.\//, ``) // 处理 ./img/ 为 img/ 统一相对路径风格
        const { file }
          = list.find(f => f.path === `${root}${matchStr}`) || {}

        beforeUpload(file!) && uploadImage(file!, url => resolve({ matchStr, url }))
      })
    }),
  )
  resList.forEach((item) => {
    md.str = md.str
      .replace(`](./${item.matchStr})`, `](${item.url})`)
      .replace(`](${item.matchStr})`, `](${item.url})`)
  })
  editor.value!.setValue(md.str)
}

async function insertAttachmentFiles(files: File[]) {
  if (!files.length) {
    return
  }
  if (!(store.isElectron || store.isTauri) || !(vaultStore.isVaultWorkspace || vaultStore.isDraftsWorkspace)) {
    toast.error(`本地附件仅支持桌面端仓库/草稿区`)
    return
  }
  const snippets: string[] = []
  const embedExts = new Set([`mp3`, `wav`, `ogg`, `m4a`, `aac`, `flac`, `mp4`, `webm`, `mov`, `m4v`, `ogv`, `pdf`])
  for (const file of files) {
    const isImage = file.type.startsWith(`image/`)
    let savedPath: string | null = null
    try {
      savedPath = isImage
        ? await vaultStore.saveVaultImage(file)
        : await vaultStore.saveVaultAttachment(file)
    }
    catch (error: any) {
      toast.error(error?.message || `保存附件失败：${file.name}`)
      continue
    }
    if (!savedPath) {
      toast.error(`保存附件失败：${file.name}`)
      continue
    }
    const markdownPath = encodeMarkdownAttachmentPath(savedPath)
    const baseName = escapeMarkdownLinkText(file.name.replace(/\.[^.]+$/, ``) || file.name)
    const ext = file.name.split(`.`).pop()?.toLowerCase() || ``
    if (isImage || embedExts.has(ext)) {
      snippets.push(`![${baseName}](${markdownPath})`)
    }
    else {
      snippets.push(`[${escapeMarkdownLinkText(file.name)}](${markdownPath})`)
    }
  }
  if (snippets.length > 0 && editor.value) {
    const cm = toRaw(editor.value)
    const cursor = cm.getCursor()
    cm.replaceRange(`\n${snippets.join(`\n`)}\n`, cursor)
    // Persist the inserted markdown immediately before the filesystem watcher refreshes the vault.
    const currentPost = store.getPostById(store.currentPostId)
    if (currentPost && !currentPost.isFolder) {
      const content = cm.getValue()
      currentPost.content = content
      if (vaultStore.isVaultWorkspace) {
        await vaultStore.writePostContent(currentPost, content)
      }
    }
    toast.success(`已插入 ${snippets.length} 个附件`)
  }
}

const codeMirrorWrapper = useTemplateRef<ComponentPublicInstance<HTMLDivElement>>(`codeMirrorWrapper`)

// 转换 markdown 中的本地图片为线上图片
// todo 处理事件覆盖
function mdLocalToRemote() {
  const dom = codeMirrorWrapper.value!

  dom.ondragover = evt => evt.preventDefault()
  dom.ondrop = async (evt) => {
    evt.preventDefault()
    if (evt.dataTransfer == null) {
      return
    }
    const items = [...evt.dataTransfer.items]
    if (!Array.isArray(items)) {
      return
    }

    for (const item of items.filter(item => item.kind === `file`)) {
      (item as any)
        .getAsFileSystemHandle()
        .then(async (handle: { kind: string, getFile: () => any }) => {
          if (handle.kind === `directory`) {
            const list = (await showFileStructure(handle)) as {
              path: string
              file: File
            }[]
            const md = await getMd({ list })
            uploadMdImg({ md, list })
          }
          else {
            const file = await handle.getFile()
            if (file.type.startsWith(`image/`)) {
              beforeUpload(file) && uploadImage(file)
            }
            else {
              await insertAttachmentFiles([file])
            }
          }
        })
    }
  }
}

const changeTimer = ref<NodeJS.Timeout>()

const editorRef = useTemplateRef<HTMLTextAreaElement>(`editorRef`)
const progressValue = ref(0)
function tableToMarkdown(text: string): string {
  const rows = text.split(`\n`).map(row => row.split(`\t`))
  let markdown = ``

  // 标记第一列是否有表头
  const hasFirstColHeader = rows[0][0]?.trim() !== ``

  rows.forEach((cells, rowIndex) => {
    const line = cells.map((cell, colIndex) => {
      const trimmed = cell.trim()

      if (trimmed !== ``) {
        return trimmed
      }
      else {
        if (colIndex === 0 && hasFirstColHeader && rowIndex > 0) {
          return `^`
        }
        return ``
      }
    }).join(`|`)

    markdown += `|${line}|\n`

    if (rowIndex === 0) {
      const sep = cells.map(() => `---`).join(`|`)
      markdown += `|${sep}|\n`
    }
  })

  return markdown
}

// Convert only contiguous TSV blocks so that surrounding prose is preserved.
function convertTsvBlocks(text: string): string {
  const lines = text.split(/\r?\n/)
  const output: string[] = []
  let i = 0

  while (i < lines.length) {
    if (!lines[i].includes(`\t`)) {
      output.push(lines[i])
      i++
      continue
    }

    const columns = lines[i].split(`\t`).length
    let end = i + 1
    while (
      end < lines.length
      && lines[end].includes(`\t`)
      && lines[end].split(`\t`).length === columns
    ) {
      end++
    }

    if (columns < 2 || end - i < 2) {
      output.push(lines[i])
      i++
      continue
    }

    // Keep the table separated from adjacent prose so Markdown can parse it.
    if (output.length > 0 && output[output.length - 1].trim() !== ``) {
      output.push(``)
    }
    output.push(tableToMarkdown(lines.slice(i, end).join(`\n`)).trimEnd())
    if (end < lines.length && lines[end].trim() !== ``) {
      output.push(``)
    }
    i = end
  }

  return output.join(`\n`)
}

// Excel and web spreadsheets put a real <table> into the clipboard HTML.
// Plain text tabs are not a reliable signal: code indentation uses them too.
function hasClipboardTable(html: string): boolean {
  if (!html) {
    return false
  }
  const doc = new DOMParser().parseFromString(html, `text/html`)
  return doc.querySelectorAll(`table tr`).length > 0
    && doc.querySelectorAll(`table td, table th`).length >= 2
}

async function modifyMath(type: MigrateType) {
  const cleanNewDSL = mathLatex.value.modifyDSL.trim()
  const cleanOldDSL = mathLatex.value.initialDSL.trim()
  const order = mathLatex.value.index
  const cm = editor.value!

  if (!cleanOldDSL || (type !== 'math') || (mathLatex.value.index === -1) || !cm) {
    toast.error('公式修改出现问题')
    return
  }

  if (cleanNewDSL === cleanOldDSL) {
    toast.info('公式没有变动')
    return
  }

  const oldContent = cm.getValue()

  const inlineLatexRegex = /(\${1,2})(?!\$)((?:\\.|[^\\\r\n])*?(?:\\.|[^\\\r\n$]))\1(?=[\s?!.,:？！。，：]|$)/g

  const blockLatexRegex = /^\s{0,3}(\${1,2})[ \t]*\r?\n([\s\S]+?)\r?\n\s{0,3}\1[ \t]*(?:\r?\n|$)/gm

  const matches = [...oldContent.matchAll(mathLatex.value.latexStyle === 'inline' ? inlineLatexRegex : blockLatexRegex)]

  const match = matches[order]

  const fullBlock = match[0]
  const code = match[2].trim()

  if (code.trim() === cleanOldDSL) {
    const contentStartInBlock = fullBlock.indexOf(code)

    const start = match.index!
    const from = cm.posFromIndex(start + contentStartInBlock)
    const to = cm.posFromIndex(start + contentStartInBlock + code.length)

    cm.replaceRange(cleanNewDSL, from, to)
    toast.success(`公式修改成功`)
  }
}

async function insertMath() {
  if (!editor.value)
    return
  if (mathLatex.value.initialDSL) {
    await modifyMath('math')
  }
  else {
    insertSnippet(editor.value as CodeMirror.Editor, {
      template: `${mathLatex.value.modifyDSL}⟦cursor⟧`,
    })
  }
}

const showSlashMenu = ref(false)

const slashMenuPosition = reactive({
  left: 0,
  top: 0,
})

const slashIndex = ref(0)
const menuRef = ref<HTMLElement | null>(null)

interface SlashItem {
  label: string
  kbd?: string[]
  icon?: Component
  cmd?: string
  action?: () => void
}

function openBlankMathlive() {
  mathLatex.value.initialDSL = ''
  showMathDialog.value = true
}

const slashItems: SlashItem[] = [
  {
    label: `公式`,
    icon: Sigma,
    kbd: [ctrlSign, altSign, `L`],
    action: () => {
      openBlankMathlive()
    },
  },
  {
    label: `表格`,
    icon: Table,
    action: () => {
      if (!editor.value)
        return

      insertSnippet(editor.value as CodeMirror.Editor, {
        template:
`| 成员 | 性别 | 年龄 |⟦cursor⟧
| --- | --- | --- |
| 张三 | 男 | 28 |
| 李四 | 男 | 33 |
`,
      })
    },
  },
  {
    label: `代码`,
    icon: Code,
    action: () => {
      if (!editor.value)
        return
      insertSnippet(editor.value as CodeMirror.Editor, {
        template:
`\`\`\`js
⟦selection⟧⟦cursor⟧
\`\`\``,
        defaultSelection: `console.log("Hello, You!");⟦cursor⟧`,
      })
    },
  },
  {
    label: `Mermaid`,
    icon: Workflow,
    action: () => {
      if (!editor.value)
        return
      insertSnippet(editor.value as CodeMirror.Editor, {
        template:
`\`\`\`mermaid 70% 横向流程图
graph LR⟦cursor⟧
  A[GraphCommand] --> B[update]
  A --> C[goto]
  A --> D[send]
  
  B --> B1[更新状态]
  C --> C1[流程控制]
  D --> D1[消息传递]
\`\`\``,
      })
    },
  },
  {
    label: `Infographic`,
    icon: ChartCandlestick,
    action: () => {
      if (!editor.value)
        return

      insertSnippet(editor.value as CodeMirror.Editor, {
        template:
`\`\`\`infographic 70% 客户增长引擎
infographic list-row-horizontal-icon-arrow⟦cursor⟧
data
  title 客户增长引擎
  desc 多渠道触达与复购提升
  items
    - label 线索获取
      value 18.6
      desc 渠道投放与内容获客
      icon =:: {fa-solid fa-rocket} ::=
    - label 转化提效
      value 12.4
      desc 线索评分与自动跟进
      icon =:: {fa-solid fa-list-check} ::=
    - label 复购提升
      value 9.8
      desc 会员体系与权益运营
      icon =:: {fa-solid fa-arrows-spin} ::=
    - label 口碑传播
      value 6.2
      desc 社群激励与推荐裂变
      icon =:: {fa-solid fa-user-group} ::=
\`\`\``,
      })
    },
  },
  {
    label: `GFM Alerts`,
    icon: TriangleAlert,
    kbd: [ctrlSign, altSign, `A`],
    cmd: `${ctrlKey}-${altKey}-A`,
  },

  {
    label: `表情`,
    icon: Smile,
    action: () => {
      displayStore.toggleShowEmojiPicker()
    },
  },
  {
    label: `Chat`,
    icon: MessagesSquare,
    kbd: [ctrlSign, altSign, `C`],
    cmd: `${ctrlKey}-${altKey}-C`,
  },
]

function slashAction(item: SlashItem) {
  if (item.cmd) {
    (editor.value as any).options.extraKeys[item.cmd](editor.value)
    return
  }

  if (item.action) {
    item.action()
  }
  showSlashMenu.value = false
}

function createFormTextArea(dom: HTMLTextAreaElement) {
  const textArea = fromTextArea(dom, {
    mode: `text/x-markdown`,
    theme: isDark.value ? `darcula` : `xq-light`,
    lineNumbers: false,
    lineWrapping: true,
    styleActiveLine: true,
    autoCloseBrackets: true,
    extraKeys: {
      ...createExtraKeys(openSearchWithSelection),

      Tab(cm) {
        cm.replaceSelection('    ', 'end')
      },
    },
    tabSize: 4,
    indentUnit: 4,
    indentWithTabs: false,
    undoDepth: 200,
  })

  textArea.on(`keydown`, (_editor, e) => {
    if (e.key === `Escape` && showSlashMenu.value === true) {
      showSlashMenu.value = false
    }

    if (e.key === `ArrowDown` && showSlashMenu.value === true) {
      e.preventDefault()
      slashIndex.value = (slashIndex.value + 1) % slashItems.length
    }

    if (e.key === `ArrowUp` && showSlashMenu.value === true) {
      e.preventDefault()
      slashIndex.value = (slashIndex.value - 1 + slashItems.length) % slashItems.length
    }

    if (e.key === `Enter` && showSlashMenu.value) {
      e.preventDefault()
      slashAction(slashItems[slashIndex.value])
      showSlashMenu.value = false
    }

    if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === `KeyL` && !showSlashMenu.value) {
      e.preventDefault()
      openBlankMathlive()
    }
  })

  textArea.on(`change`, (editor) => {
    clearTimeout(changeTimer.value)
    changeTimer.value = setTimeout(() => {
      editorRefresh()

      const currentPost = store.posts[store.currentPostIndex]
      if (!currentPost || currentPost.isFolder) {
        return
      }
      const content = editor.getValue()
      if (content === currentPost.content) {
        return
      }

      currentPost.updateDatetime = new Date()
      currentPost.content = content
    }, 300)
  })

  // textArea.on(`drop`, async (_editor, event) => {
  // 拖动图片上传的处理逻辑
  // })

  textArea.on(`focus`, async (_editor, _event) => {
    triggerFocus.value = true
  })

  textArea.on(`blur`, async (_editor, _event) => {
    setTimeout(() => {
      const active = document.activeElement
      if (!menuRef.value || !menuRef.value.contains(active)) {
        showSlashMenu.value = false
      }
    }, 0)
  })

  textArea.on(`beforeChange`, async (editor, change) => {
    let text = change.text?.join(``)
    if (!text)
      return

    if (showSlashMenu.value && text !== `/`) {
      showSlashMenu.value = false
    }

    if (text === `/`) {
      requestAnimationFrame(async () => {
        const cursor = editor.getCursor()
        const slashTriggerCursor = {
          line: cursor.line,
          ch: cursor.ch - 1,
        }

        const line = editor.getLine(cursor.line)

        const beforeText = line.slice(0, cursor.ch)

        const shouldOpen
          = beforeText.trim() === `/`

        if (!shouldOpen) {
          return
        }

        const coords = editor.cursorCoords(cursor, `page`)

        showSlashMenu.value = true

        await nextTick()

        const menuHeight = menuRef.value?.offsetHeight ?? 160
        const viewportHeight = window.innerHeight
        const spaceBelow = viewportHeight - coords.bottom
        const shouldOpenUp = spaceBelow < menuHeight
        slashMenuPosition.left = coords.left
        slashMenuPosition.top = shouldOpenUp ? coords.top - menuHeight - 6 : coords.bottom + 6

        if (!slashTriggerCursor) {
          return
        }

        editor.replaceRange(
          ``,
          slashTriggerCursor,
          {
            line: slashTriggerCursor.line,
            ch: slashTriggerCursor.ch + 1,
          },
        )
      })
    }

    const PAIRS: Record<string, string> = {
      '“': `”`,
      '”': `“`,
      '「': `」`,
      '《': `》`,
      '【': `】`,
      '（': `）`,
    }

    let close = PAIRS[text]
    if (!close)
      return
    if (close === `“`) {
      text = `“`
      close = `”`
    }
    const selection = editor.getSelection()

    change.cancel()

    if (selection) {
      editor.replaceSelection(`${text}${selection}${close}`)
      return
    }

    if (change.origin === `+input`) {
      const cursor = editor.getCursor()
      editor.replaceRange(`${text}${close}`, cursor)
      editor.setCursor({ line: cursor.line, ch: cursor.ch + 1 })
    }
  })

  // 粘贴上传图片并插入
  textArea.on(`paste`, async (_editor, event) => {
    if (!(event.clipboardData?.items) || isImgLoading.value) {
      return
    }
    const tableContent = event.clipboardData.getData(`text/plain`)
    const htmlContent = event.clipboardData.getData(`text/html`)
    const converted = tableContent && hasClipboardTable(htmlContent)
      ? convertTsvBlocks(tableContent)
      : tableContent
    if (converted !== tableContent) {
      const cursor = editor.value!.getCursor()
      event.preventDefault()
      toRaw(store.editor!).replaceSelection(`${converted}\n`, cursor as any)
    }
    else {
      const allFiles = [...event.clipboardData.items]
        .map(item => item.kind === `file` ? item.getAsFile() : null)
        .filter((file): file is File => !!file)
      const attachmentFiles = allFiles.filter(file => !file.type.startsWith(`image/`))
      const imageFiles = allFiles.filter(file => file.type.startsWith(`image/`) && beforeUpload(file))
      if (attachmentFiles.length > 0) {
        event.preventDefault()
        await insertAttachmentFiles(attachmentFiles)
      }
      if (imageFiles.length === 0) {
        return
      }
      // start progress
      const intervalId = setInterval(() => {
        const newProgress = progressValue.value + 1
        if (newProgress >= 100) {
          return
        }
        progressValue.value = newProgress
      }, 100)
      for (const item of imageFiles) {
        event.preventDefault()
        await uploadImage(item)
      }
      const cleanup = () => {
        clearInterval(intervalId)
        progressValue.value = 100 // 设置完成状态
        // 可选：延迟一段时间后重置进度
        setTimeout(() => {
          progressValue.value = 0
        }, 1000)
      }
      cleanup()
    }
  })

  return textArea
}

let editorInitialized = false

function teardownEditor() {
  if (editor.value) {
    try {
      toRaw(editor.value).toTextArea?.()
    }
    catch (error) {
      console.warn(`Failed to teardown CodeMirror instance:`, error)
    }
    editor.value = null
  }
  editorInitialized = false
}

function initEditorIfNeeded() {
  if (!hasCurrentPost.value || editorInitialized) {
    return
  }
  const editorDom = editorRef.value
  const post = currentPost.value
  if (!editorDom || !post) {
    return
  }
  editorInitialized = true
  editorDom.value = post.content ?? ``

  // 预热本地表情图片地址。刷新后首次渲染可能跑在预热完成之前，
  // 这里完成后补一次重绘，保证自定义表情和 Fluent 首屏即显示。
  Promise.all([
    useEmojiStore().ensureLoaded(),
    ensureFluentLoaded(),
  ]).then(() => {
    if (store.editor) {
      store.editorRefresh()
    }
  }).catch((error) => {
    console.error(`Failed to preload emoji:`, error)
  })

  nextTick(() => {
    if (!hasCurrentPost.value) {
      return
    }
    if (editorRef.value == null) {
      editorInitialized = false
      return
    }
    if (editor.value) {
      return
    }
    const cm = createFormTextArea(editorDom)
    editor.value = cm

    initPolishEvent(cm)
    attachPreviewListener()
    editorRefresh()
    mdLocalToRemote()
    setTimeout(() => {
      if (editor.value && previewRef.value) {
        leftAndRightScroll()
      }
    }, 300)
  })
}

onMounted(() => {
  initEditorIfNeeded()
})

watch(hasCurrentPost, async (has) => {
  if (has) {
    await nextTick()
    initEditorIfNeeded()
  }
  else {
    teardownEditor()
  }
})

// 初始化编辑器
onMounted(() => {
  attachPreviewListener()
})

// 监听暗色模式变化并更新编辑器主题
watch(isDark, () => {
  const theme = isDark.value ? `darcula` : `xq-light`
  toRaw(editor.value)?.setOption?.(`theme`, theme)
})

// 监控显示模式的改变
watch(viewMode, async (val) => {
  if (val === 'preview')
    return

  await nextTick()

  editor.value?.refresh()
  editor.value?.focus()
})

// 历史记录的定时器
const historyTimer = ref<NodeJS.Timeout>()
onMounted(() => {
  // 定时，30 秒记录一次文章的历史记录
  historyTimer.value = setInterval(() => {
    const currentPost = store.posts[store.currentPostIndex]
    if (!currentPost || currentPost.isFolder) {
      return
    }

    // 与最后一篇记录对比
    const pre = (currentPost.history || [])[0]?.content
    if (pre === currentPost.content) {
      return
    }

    currentPost.history ??= []
    currentPost.history.unshift({
      content: currentPost.content,
      datetime: new Date().toLocaleString(`zh-CN`),
    })

    currentPost.history.length = Math.min(currentPost.history.length, 10)
  }, 30 * 1000)
})

// 销毁，清理定时器
onUnmounted(() => {
  clearTimeout(historyTimer.value)
  clearTimeout(timeout.value)
  clearTimeout(changeTimer.value)

  // 清理全局事件监听器 - 防止全局事件触发已销毁的组件
  document.removeEventListener(`keydown`, handleGlobalKeydown)
})
</script>

<template>
  <div class="container flex flex-col">
    <Progress v-model="progressValue" class="absolute left-0 right-0 rounded-none" style="height: 2px;" />
    <EditorHeader
      @start-copy="startCopy"
      @end-copy="endCopy"
    />

    <main class="container-main flex flex-1 flex-col">
      <div
        class="container-main-section border-radius-10 relative flex flex-1 overflow-hidden border-1"
      >
        <SaveAsFile v-model:open="vaultStore.saveAsDialogOpen" :post="store.posts[store.currentPostIndex]" />
        <SaveDraftToVaultDialog />
        <LegacyImageMigrationDialog />
        <ResizablePanelGroup direction="horizontal">
          <ResizablePanel
            :default-size="10"
            :max-size="store.isOpenLeftSlider && store.isOpenPostSlider ? 30 : 0"
            :min-size="store.isOpenLeftSlider && store.isOpenPostSlider ? 10 : 0"
          >
            <PostSlider :trigger-focus="triggerFocus" />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel
            :default-size="10"
            :max-size="store.isOpenLeftSlider && store.isOpenTocSlider ? 30 : 0"
            :min-size="store.isOpenLeftSlider && store.isOpenTocSlider ? 10 : 0"
          >
            <div class="overflow-auto p-4" style="max-height: 100%;">
              <h3 class="mb-2 font-bold">
                目录
              </h3>
              <ul>
                <li
                  v-for="(item, index) in store.titleList"
                  :key="index"
                  class="line-clamp-1 py-1 leading-6 hover:bg-gray-200 dark:hover:bg-gray-700"
                  :style="{ paddingLeft: `${item.level - 0.5}em` }"
                >
                  <a :href="item.url">{{ item.title }}</a>
                </li>
              </ul>
            </div>
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel class="flex">
            <template v-if="hasCurrentPost">
              <div
                v-show="(!store.isMobile || (store.isMobile && showEditor)) && (viewMode !== 'preview')"
                ref="codeMirrorWrapper"
                class="codeMirror-wrapper relative flex-1"
                :class="{
                  'order-1 border-l': !store.isEditOnLeft,
                  'border-r': store.isEditOnLeft,
                }"
              >
                <SearchTab v-if="editor" ref="searchTabRef" :editor="editor" />
                <AIFixedBtn
                  :is-mobile="store.isMobile"
                  :show-editor="showEditor"
                />

                <EditorContextMenu>
                  <textarea
                    id="editor"
                    ref="editorRef"
                    type="textarea"
                    placeholder="Your markdown text here."
                  />
                </EditorContextMenu>
              </div>
              <div
                v-show="(!store.isMobile || (store.isMobile && !showEditor)) && (viewMode !== 'edit')"
                class="relative flex-1 overflow-x-hidden transition-width"
                :class="[store.isOpenRightSlider ? 'w-0' : 'w-100']"
              >
                <div
                  id="preview"
                  ref="previewRef"
                  class="preview-wrapper w-full p-5"
                >
                  <ContentViewer v-model:open="showContent">
                    <img v-if="showContentType === 'image'" :src="contentOrUrl" class="object-contain">
                    <div v-else-if="showContentType === 'svg'" v-html="contentOrUrl" />
                  </ContentViewer>
                  <div
                    id="output-wrapper"
                    class="w-full"
                    :class="{ output_night: !backLight }"
                  >
                    <div
                      class="preview border-x-1 shadow-xl"
                      :class="[store.previewWidth]"
                    >
                      <section id="output" :class="viewMode !== 'preview' ? 'w-full' : 'mx-auto w-full md:max-w-[80ch]'" v-html="output" />
                      <div v-if="isCoping" class="loading-mask">
                        <div class="loading-mask-box">
                          <div class="loading__img" />
                          <span>正在生成</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  <BackTop
                    target="preview"
                    :right="store.isMobile ? 24 : 20"
                    :bottom="store.isMobile ? 90 : 20"
                  />
                </div>
              </div>
            </template>
            <div
              v-else
              class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <FileText class="text-muted-foreground/50 h-10 w-10" />
              <div class="space-y-1">
                <h3 class="text-base font-medium">
                  {{ vaultStore.isVaultWorkspace ? '当前仓库还没有文件' : '草稿区还没有内容' }}
                </h3>
                <p class="text-muted-foreground max-w-md text-sm">
                  {{ vaultStore.isVaultWorkspace
                    ? '新建 Markdown 文件开始写作，文件会直接保存到本地仓库。'
                    : '草稿只保存在当前浏览器中，之后可以保存到仓库。' }}
                </p>
              </div>
              <div class="flex flex-wrap justify-center gap-2">
                <Button size="sm" @click="vaultStore.requestCreateDialog('file')">
                  <PlusSquare class="mr-1.5 h-4 w-4" />
                  新建文件
                </Button>
                <Button size="sm" variant="outline" @click="vaultStore.requestCreateDialog('folder')">
                  <FolderPlus class="mr-1.5 h-4 w-4" />
                  新建文件夹
                </Button>
              </div>
            </div>
            <CssEditor class="order-2 flex-1" />
            <RightSlider class="order-2" />
            <div
              v-if="displayStore.isShowEmojiPicker"
              class="bg-background order-3 shrink-0 overflow-hidden border-l"
              :class="store.isMobile ? 'fixed inset-0 z-50' : 'w-[360px]'"
            >
              <EmojiPicker />
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      <!-- 移动端浮动按钮组 -->
      <div v-if="store.isMobile" class="fixed bottom-16 right-6 z-50 flex flex-col gap-2">
        <!-- 切换编辑/预览按钮 -->
        <button
          class="bg-primary flex items-center justify-center rounded-full p-3 text-white shadow-lg transition active:scale-95 hover:scale-105 dark:bg-gray-700 dark:text-white dark:ring-2 dark:ring-white/30"
          aria-label="切换编辑/预览"
          @click="toggleView"
        >
          <component :is="showEditor ? Eye : Pen" class="h-5 w-5" />
        </button>
      </div>

      <AIPolishButton
        v-if="store.showAIToolbox"
        ref="AIPolishBtnRef"
        :position="position"
        @click="AIPolishPopoverRef?.show"
      />

      <AIPolishPopover
        v-if="store.showAIToolbox"
        ref="AIPolishPopoverRef"
        :position="position"
        :selected-text="selectedText"
        :is-dragging="isDragging"
        :is-mobile="store.isMobile"
        @close-btn="AIPolishBtnRef?.close"
        @recalc-pos="recalcPos"
        @start-drag="startDrag"
      />

      <UploadImgDialog @upload-image="uploadImage" @upload-attachment="insertAttachmentFiles" />
      <UploadImgToAnotherHostDialog @migrate-image="migrateImage" />

      <InsertFormDialog />

      <InsertMpCardDialog />

      <AlertDialog v-model:open="store.isOpenConfirmDialog">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>提示</AlertDialogTitle>
            <AlertDialogDescription>
              此操作将丢失本地自定义样式，是否继续？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction @click="store.resetStyle()">
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog v-model:open="isUploadWithDefaultImageHostConfirmDialog">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>提示</AlertDialogTitle>
            <AlertDialogDescription>你将上传图片到公开的 Github 仓库，你确定吗？</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel @click="cancelUpload">
              取消
            </AlertDialogCancel>
            <AlertDialogAction @click="confirmUploadWithDefaultHost">
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <MathEditorDialog v-model:open="showMathDialog" v-model:math-latex="mathLatex" @confirm="insertMath" />

      <div
        v-if="attachmentMenu"
        class="bg-popover text-popover-foreground fixed z-[9999] min-w-32 border rounded-md p-1 shadow-md"
        :style="{
          left: `${attachmentMenu.x}px`,
          top: `${attachmentMenu.y}px`,
        }"
        @click.stop
      >
        <button
          class="hover:bg-accent hover:text-accent-foreground w-full flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm"
          @click="openAttachmentFromMenu"
        >
          打开
        </button>
        <button
          class="hover:bg-accent hover:text-accent-foreground w-full flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm"
          @click="startRenameAttachmentFromMenu"
        >
          重命名
        </button>
        <button
          class="w-full flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/15"
          @click="deleteAttachmentFromMenu"
        >
          删除
        </button>
      </div>

      <Dialog v-model:open="isOpenAttachmentRenameDialog">
        <DialogContent class="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>重命名附件</DialogTitle>
            <DialogDescription>
              重命名后会同步更新全仓 Markdown 引用；不填写扩展名时保留原扩展名。
            </DialogDescription>
          </DialogHeader>
          <Input
            v-model="attachmentRenameInput"
            @keyup.enter="confirmRenameAttachment"
          />
          <DialogFooter>
            <Button variant="outline" @click="isOpenAttachmentRenameDialog = false">
              取消
            </Button>
            <Button @click="confirmRenameAttachment">
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <component :is="attachmentConfirmDialog" />
    </main>

    <Footer />
  </div>
  <div class="relative">
    <div
      v-if="showSlashMenu"
      ref="menuRef"
      class="fixed z-[9999] w-52 border rounded-xl bg-white p-2 shadow-xl dark:bg-gray-800"
      :style="{
        left: `${slashMenuPosition.left}px`,
        top: `${slashMenuPosition.top}px`,
      }"
    >
      <div class="space-y-1">
        <button
          v-for="(item, i) in slashItems"
          :key="item.label"
          class="w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
          :class="slashIndex === i ? 'bg-gray-200 dark:bg-gray-600' : ''"
          @click="slashAction(item)"
        >
          <div class="flex items-center gap-2">
            <component :is="item.icon" class="h-4 w-4" />
            <span>{{ item.label }}</span>
          </div>
          <div class="flex items-center gap-1 text-xs text-gray-500">
            <kbd
              v-for="key in item.kbd"
              :key="key"
              class="border rounded bg-gray-50 px-1.5 py-0.5 text-[10px] font-mono shadow-sm"
            >
              {{ key }}
            </kbd>
          </div>
        </button>
      </div>
    </div>
  </div>
</template>

<style lang="less" scoped>
@import url('../assets/less/app.less');
</style>

<style lang="less" scoped>
.container {
  height: 100vh;
  min-width: 100%;
  padding: 0;
}

.container-main {
  overflow: hidden;
}

#output-wrapper {
  position: relative;
  user-select: text;
  height: 100%;
}

.loading-mask {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  text-align: center;
  color: hsl(var(--foreground));
  background-color: hsl(var(--background));

  .loading-mask-box {
    position: sticky;
    top: 50%;
    transform: translateY(-50%);

    .loading__img {
      width: 75px;
      height: 75px;
      background: url('../assets/images/auilog.png') no-repeat;
      margin: 1em auto;
      background-size: cover;
    }
  }
}

:deep(.preview-table) {
  border-spacing: 0;
}

.codeMirror-wrapper,
.preview-wrapper {
  height: 100%;
}

.codeMirror-wrapper {
  overflow-x: auto;
  height: 100%;
}

#preview :deep(img) {
  cursor: pointer;
}

#preview :deep(.infographic-diagram svg) {
  cursor: pointer;
}

#preview :deep(.mermaid-diagram svg) {
  cursor: pointer;
}

#preview :deep(.math-section),
#preview :deep(.math-span) {
  cursor: pointer;
}
</style>
