import CodeMirror from 'codemirror'
import { toPng } from 'html-to-image'
import { v4 as uuid } from 'uuid'
import DEFAULT_CONTENT from '@/assets/example/markdown.md?raw'
import DEFAULT_CSS_CONTENT from '@/assets/example/theme-css.txt?raw'

import {
  altKey,
  defaultStyleConfig,
  shiftKey,
  themeMap,
  widthOptions,
} from '@/config'

import {
  HTML_DEFAULT_DESCRIPTION,
  HTML_DEFAULT_ICON,
  HTML_DEFAULT_MARGIN,
  HTML_DEFAULT_MAX_WIDTH,
} from '@/constants/HTMLConfig'

import {
  DEFAULT_BOTTOM_LEFT,
  DEFAULT_BOTTOM_RIGHT,
  DEFAULT_PRINT_MARGIN,
  DEFAULT_TOP_LEFT,
  DEFAULT_TOP_RIGHT,
} from '@/constants/PDFConfig'

import { infographicDSLStore, mathDSLStore, mermaidDSLStore } from '@/lib/utils'

import { useHTMLExportStore } from '@/stores/html'
import { usePDFExportStore } from '@/stores/pdf'

import {
  addPrefix,
  downloadFile,
  downloadMD,
  exportHTML,
  exportPDF,
  exportPDFByTauri,
  exportPureHTML,
  formatDoc,
  sanitizeTitle,
} from '@/utils'
import { css2json, customCssWithTemplate, customizeTheme, postProcessHtml, renderMarkdown } from '@/utils/'
import { copyPlain } from '@/utils/clipboard'

import copy from '@/utils/contentExporter'

import { initRenderer } from '@/utils/renderer'

/**********************************
 * Post 结构接口
 *********************************/
export interface Post {
  id: string
  title: string
  content: string
  path: string
  history: {
    datetime: string
    content: string
  }[]
  createDatetime: Date
  updateDatetime: Date
  // 父标签
  parentId?: string | null
  // 展开状态
  collapsed?: boolean
  isFolder?: boolean
  vaultId?: string | null
  filePath?: string | null
  // Whether content has been loaded from disk (vault posts are lazy-loaded).
  contentLoaded?: boolean
}

export interface WorkspaceSnapshot {
  posts: Post[]
  currentPostId: string
  recentPosts: RecentItem[]
}

export const useStore = defineStore(`store`, () => {
  // 是否开启深色模式
  const systemDark = usePreferredDark()
  const themeMode = useStorage<ThemeMode>(
    'themeMode',
    'auto',
  )

  const isDark = computed(() => {
    if (themeMode.value === 'auto') {
      return systemDark.value
    }
    return themeMode.value === 'dark'
  })

  watch(
    isDark,
    (val) => {
      document.documentElement.classList.toggle('dark', val)
      document.documentElement.setAttribute('data-theme', `${val ? 'dark' : 'light'}`)
    },
    { immediate: true },
  )

  const toggleTheme = () => {
    const order = ['auto', 'light', 'dark'] as const

    const currentIndex = order.indexOf(themeMode.value)
    const nextIndex = (currentIndex + 1) % order.length

    themeMode.value = order[nextIndex]
  }

  const setThemeMode = (mode: ThemeMode) => {
    themeMode.value = mode
  }

  // 是否开启 Mac 代码块
  const isMacCodeBlock = useStorage(`isMacCodeBlock`, defaultStyleConfig.isMacCodeBlock)
  const toggleMacCodeBlock = useToggle(isMacCodeBlock)

  // 是否在左侧编辑
  const isEditOnLeft = useStorage(`isEditOnLeft`, true)
  const toggleEditOnLeft = useToggle(isEditOnLeft)

  // 是否开启微信外链接底部引用
  const isCiteStatus = useStorage(`isCiteStatus`, defaultStyleConfig.isCiteStatus)
  const toggleCiteStatus = useToggle(isCiteStatus)

  // 是否启用 wsrv 图片代理
  const useWsrv = useStorage(`useWsrv`, true)
  const toggleUseWsrv = useToggle(useWsrv)

  // 是否开启 AI 工具箱
  const showAIToolbox = useStorage(`showAIToolbox`, false)
  const toggleAIToolbox = useToggle(showAIToolbox)

  // 是否开启 AI 助手
  const showAIAssistant = useStorage(`showAIAssistant`, false)
  const toggleAIAssistant = useToggle(showAIAssistant)

  // 是否显示 发布 按钮
  const showPublish = useStorage(`showPublish`, false)
  const togglePublish = useToggle(showPublish)

  // 是否统计字数和阅读时间
  const isCountStatus = useStorage(`isCountStatus`, defaultStyleConfig.isCountStatus)
  const toggleCountStatus = useToggle(isCountStatus)

  // 是否开启段落首行缩进
  const isUseIndent = useStorage(addPrefix(`use_indent`), false)
  const toggleUseIndent = useToggle(isUseIndent)

  // 段落对齐方式
  const isJustify = useStorage(`isJustify`, false)
  const toggleJustify = useToggle(isJustify)

  // 表头文字是否居中
  const isCenterHeader = useStorage(`isCenterHeader`, true)
  const toggleHeaderStyle = useToggle(isCenterHeader)

  // pdf 是否分页
  const isPageBreak = useStorage(`isPageBreak`, true)
  const togglePageBreak = useToggle(isPageBreak)

  // pdf 排版引擎
  const pdfLib = useStorage<PdfLib>(`pdfLib`, `native`)

  // svg 兼容模式
  const isSvgCompatibility = useStorage(`isSvgCompatibility`, true)
  const toggleSvgCompatibility = useToggle(isSvgCompatibility)

  // svg 是否带背景
  const isSvgBackgroundless = useStorage(`isSvgBackgroundless`, true)
  const toggleSvgBackgroundless = useToggle(isSvgBackgroundless)

  // 导出 pdf
  const exportPdfDialogVisible = ref(false)

  // 导出 html
  const exportHTMLDialogVisible = ref(false)

  const output = ref(``)

  // 文本字体
  const theme = useStorage<keyof typeof themeMap>(addPrefix(`theme`), defaultStyleConfig.theme)
  // 文本字体
  const fontFamily = useStorage(`fonts`, defaultStyleConfig.fontFamily)
  // 文本大小
  const fontSize = useStorage(`size`, defaultStyleConfig.fontSize)
  // 行高（无单位）
  const lineHeight = useStorage(`lineHeight`, defaultStyleConfig.lineHeight)
  // 段间距（主题垂直边距的无单位倍率）
  const blockSpacing = useStorage(`blockSpacing`, defaultStyleConfig.blockSpacing)
  // 主色
  const primaryColor = useStorage(`color`, defaultStyleConfig.primaryColor)
  // 代码块主题
  const codeBlockTheme = useStorage(`codeBlockTheme`, defaultStyleConfig.codeBlockTheme)
  // 图注格式
  const legend = useStorage(`legend`, defaultStyleConfig.legend)

  // 预览宽度
  const previewWidth = useStorage(`previewWidth`, widthOptions[1].value)
  const previewDevice = useStorage(`previewDevice`, widthOptions[1].label)

  const fontSizeNumber = computed(() => Number(fontSize.value.replace(`px`, ``)))

  // 内容编辑器
  const editor = shallowRef<CodeMirror.EditorFromTextArea | null>(null)
  // 预备弃用的旧字段
  const editorContent = useStorage(`__editor_content`, DEFAULT_CONTENT)

  // 是否打开新手引导
  const skipOnboarding = useStorage<boolean>(`skip_onboarding`, false)
  // Collapse unrelated folders when revealing the active file.
  const autoCollapse = useStorage<boolean>(addPrefix(`auto_collapse_tree`), false)
  function autoCollapseChanged(value: boolean) {
    autoCollapse.value = value
  }

  const isOpenRightSlider = useStorage(addPrefix(`is_open_right_slider`), false)
  const isOpenLeftSlider = useStorage(addPrefix(`is_open_left_slider`), true)
  const isOpenPostSlider = useStorage(addPrefix(`is_open_post_slider`), true)
  const isOpenTocSlider = useStorage(addPrefix(`is_open_toc_slider`), false)

  function toggleLeftPanelMode() {
    isOpenLeftSlider.value = true
    if (isOpenTocSlider.value) {
      isOpenTocSlider.value = false
      isOpenPostSlider.value = true
    }
    else {
      isOpenTocSlider.value = true
      isOpenPostSlider.value = false
    }
  }

  /*******************************
   * Workspace storage (vaults + drafts are isolated namespaces)
   ******************************/
  const DRAFTS_NAMESPACE = `drafts`
  const workspaceNamespace = ref(DRAFTS_NAMESPACE)

  function workspaceKey(namespace: string, name: string) {
    return addPrefix(`${namespace}__${name}`)
  }

  function parseStoredJson<T>(raw: string | null, fallback: T): T {
    if (!raw) {
      return fallback
    }
    try {
      return JSON.parse(raw) as T
    }
    catch {
      return fallback
    }
  }

  function parseStoredId(raw: string | null): string {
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

  function revivePost(post: any): Post {
    return {
      ...post,
      content: post.content ?? ``,
      history: Array.isArray(post.history) ? post.history : [],
      createDatetime: post.createDatetime ? new Date(post.createDatetime) : new Date(),
      updateDatetime: post.updateDatetime ? new Date(post.updateDatetime) : new Date(),
    }
  }

  // Defensive repair for workspace trees: every node must be reachable from
  // the root and only folders can be parents.
  function sanitizeLoadedPosts(input: Post[]): Post[] {
    const result = input.filter(post => post && post.id).map(post => ({ ...post }))
    const byId = new Map(result.map(post => [post.id, post]))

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

    for (const post of result) {
      post.parentId = resolveValidFolderParent(post.parentId, post.id)
    }
    for (const post of result) {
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

    const pathCache = new Map<string, string>()
    const computePath = (post: Post): string => {
      const cached = pathCache.get(post.id)
      if (cached) {
        return cached
      }
      const parent = post.parentId ? byId.get(post.parentId) : null
      const path = parent ? `${computePath(parent)}/${post.title}` : post.title
      pathCache.set(post.id, path)
      return path
    }
    for (const post of result) {
      post.path = computePath(post)
    }

    return result
  }

  function isVaultNamespace(namespace: string) {
    return namespace.startsWith(`vault__`)
  }

  function stripVaultPostContent(post: Post): Post {
    return {
      ...post,
      content: ``,
      history: [],
      contentLoaded: false,
    }
  }

  function readNamespaceSnapshot(namespace: string): WorkspaceSnapshot {
    const storedPosts = parseStoredJson<any[]>(localStorage.getItem(workspaceKey(namespace, `posts`)), [])
    const recents = parseStoredJson<RecentItem[]>(localStorage.getItem(workspaceKey(namespace, `recent_posts`)), [])
    const revivedPosts = Array.isArray(storedPosts) ? storedPosts.map(revivePost) : []
    return {
      posts: isVaultNamespace(namespace) ? revivedPosts.map(stripVaultPostContent) : revivedPosts,
      currentPostId: parseStoredId(localStorage.getItem(workspaceKey(namespace, `current_post_id`))),
      recentPosts: Array.isArray(recents) ? recents : [],
    }
  }

  function writeNamespaceSnapshot(namespace: string, snapshot: WorkspaceSnapshot) {
    const postsToStore = isVaultNamespace(namespace)
      ? snapshot.posts.map(stripVaultPostContent)
      : snapshot.posts
    localStorage.setItem(workspaceKey(namespace, `posts`), JSON.stringify(postsToStore))
    localStorage.setItem(workspaceKey(namespace, `current_post_id`), snapshot.currentPostId)
    localStorage.setItem(workspaceKey(namespace, `recent_posts`), JSON.stringify(snapshot.recentPosts))
  }

  function pickValidCurrentId(list: Post[], preferred?: string | null): string {
    if (preferred) {
      const preferredPost = list.find(post => post.id === preferred)
      if (preferredPost) {
        if (!preferredPost.isFolder) {
          return preferredPost.id
        }
        // A folder should never be the active editor document.
        const childPage = list.find(post => !post.isFolder && post.parentId === preferredPost.id)
        if (childPage) {
          return childPage.id
        }
      }
    }
    return list.find(post => !post.isFolder)?.id ?? list[0]?.id ?? ``
  }

  const posts = ref<Post[]>([])
  const currentPostId = ref<string>(``)
  const recentPosts = ref<RecentItem[]>([])

  let isHydratingWorkspace = false
  let hasLoadedWorkspace = false
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  const historyMap = new Map()

  const getPostById = (id: string) => posts.value.find(p => p.id === id)

  const getPostPath = (title: string, parentId: string | null = null) => {
    const paths: string[] = [title]

    let currentParentId = parentId

    while (currentParentId) {
      const parent = getPostById(currentParentId)

      if (!parent) {
        break
      }

      paths.unshift(parent.title)
      currentParentId = parent.parentId ?? null
    }

    return paths.join(`/`)
  }

  function persistWorkspace() {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (!hasLoadedWorkspace) {
      return
    }
    writeNamespaceSnapshot(workspaceNamespace.value, {
      posts: posts.value,
      currentPostId: currentPostId.value,
      recentPosts: recentPosts.value,
    })
  }

  function schedulePersistWorkspace() {
    if (isHydratingWorkspace) {
      return
    }
    if (persistTimer) {
      clearTimeout(persistTimer)
    }
    persistTimer = setTimeout(() => {
      persistWorkspace()
    }, 120)
  }

  function refreshEditorFromCurrentPost() {
    const post = getPostById(currentPostId.value)
    if (!post || !editor.value) {
      return
    }
    const rawEditor = toRaw(editor.value)
    rawEditor.setValue(post.content)
    rawEditor.clearHistory?.()
  }

  function loadWorkspace(namespace: string) {
    if (!isHydratingWorkspace && hasLoadedWorkspace) {
      persistWorkspace()
    }
    isHydratingWorkspace = true
    workspaceNamespace.value = namespace
    const snapshot = readNamespaceSnapshot(namespace)
    const nextPosts = sanitizeLoadedPosts(snapshot.posts)
    posts.value = nextPosts
    currentPostId.value = pickValidCurrentId(nextPosts, snapshot.currentPostId)
    const postIds = new Set(nextPosts.map(post => post.id))
    recentPosts.value = snapshot.recentPosts.filter(item => postIds.has(item.id))
    historyMap.clear()
    isHydratingWorkspace = false
    hasLoadedWorkspace = true
    persistWorkspace()
    refreshEditorFromCurrentPost()
  }

  function replaceWorkspacePosts(nextPosts: Post[], preferredId?: string | null) {
    isHydratingWorkspace = true
    const previousId = currentPostId.value
    posts.value = nextPosts
    currentPostId.value = pickValidCurrentId(nextPosts, preferredId ?? previousId)
    const postIds = new Set(nextPosts.map(post => post.id))
    recentPosts.value = recentPosts.value.filter(item => postIds.has(item.id))
    isHydratingWorkspace = false
    persistWorkspace()
    refreshEditorFromCurrentPost()
  }

  // 是否为移动端
  const isMobile = useStorage(`isMobile`, false)

  // 视图模式：edit（纯编辑）| split（双屏）| preview（纯预览）
  const viewMode = useStorage<ViewMode>('viewMode', 'split')

  function setViewMode(mode: ViewMode) {
    viewMode.value = mode
  }

  // 是否 Electron 环境
  const isElectron = useStorage(`isElectron`, typeof navigator === `object` && typeof navigator.userAgent === `string` && navigator.userAgent.toLowerCase().includes(`electron`))
  // 是否 Tauri 环境
  const isTauri = useStorage(`isTauri`, typeof window !== `undefined` && `__TAURI__` in window)

  function handleResize() {
    isMobile.value = window.innerWidth <= 768
  }

  onMounted(() => {
    handleResize()
    window.addEventListener(`resize`, handleResize)
  })

  onBeforeUnmount(() => {
    window.removeEventListener(`resize`, handleResize)
  })

  /** 根据 id 找索引 */
  const findIndexById = (id: string) => posts.value.findIndex(p => p.id === id)

  /** computed: 让旧代码还能用 index，但底层映射 id */
  const currentPostIndex = computed<number>({
    get: () => findIndexById(currentPostId.value),
    set: (idx) => {
      if (idx >= 0 && idx < posts.value.length)
        currentPostId.value = posts.value[idx].id
    },
  })

  /********************************
   * CRUD
   ********************************/
  function refreshSubtreePaths(id: string) {
    const node = getPostById(id)
    if (!node) {
      return
    }
    node.path = getPostPath(node.title, node.parentId ?? null)
    for (const child of posts.value.filter(post => post.parentId === id)) {
      refreshSubtreePaths(child.id)
    }
  }

  function normalizeParentId(parentId: string | null): string | null {
    if (!parentId) {
      return null
    }
    const parent = getPostById(parentId)
    if (!parent || !parent.isFolder) {
      return null
    }
    return parent.id
  }

  const addPost = (title: string, parentId: string | null = null) => {
    const normalizedParentId = normalizeParentId(parentId)
    const newPost: Post = {
      id: uuid(),
      title,
      content: `# ${title}`,
      path: getPostPath(title, normalizedParentId),
      history: [
        { datetime: new Date().toLocaleString(`zh-cn`), content: `# ${title}` },
      ],
      createDatetime: new Date(),
      updateDatetime: new Date(),
      parentId: normalizedParentId,
      isFolder: false,
      vaultId: null,
      filePath: null,
    }
    posts.value.push(newPost)
    currentPostId.value = newPost.id
    return newPost
  }

  const addFolder = (title: string, parentId: string | null = null) => {
    const normalizedParentId = normalizeParentId(parentId)
    const newPost: Post = {
      id: uuid(),
      title,
      content: ``,
      path: getPostPath(title, normalizedParentId),
      history: [],
      createDatetime: new Date(),
      updateDatetime: new Date(),
      parentId: normalizedParentId,
      isFolder: true,
      vaultId: null,
      filePath: null,
    }
    posts.value.push(newPost)
    return newPost
  }

  const syncFileToPost = (id: string, content: string) => {
    const post = getPostById(id)
    if (!post || post.isFolder) {
      return
    }
    post.content = content
    if (currentPostId.value === id && editor.value) {
      toRaw(editor.value).setValue(content)
    }
  }

  const renamePost = (id: string, title: string) => {
    const post = getPostById(id)
    if (!post) {
      return
    }
    post.title = title
    post.updateDatetime = new Date()
    refreshSubtreePaths(id)
  }

  function getDescendantIds(id: string): string[] {
    const result: string[] = []
    for (const child of posts.value.filter(post => post.parentId === id)) {
      result.push(child.id, ...getDescendantIds(child.id))
    }
    return result
  }

  const delPost = (id: string) => {
    const idx = findIndexById(id)
    if (idx === -1) {
      return
    }
    const deleteIds = new Set([id, ...getDescendantIds(id)])
    const remaining = posts.value.filter(post => !deleteIds.has(post.id))
    posts.value = remaining
    if (deleteIds.has(currentPostId.value)) {
      currentPostId.value = pickValidCurrentId(
        remaining,
        remaining[Math.min(idx, remaining.length - 1)]?.id,
      )
    }
    recentPosts.value = recentPosts.value.filter(item => !deleteIds.has(item.id))
  }

  const updatePostParentId = (postId: string, parentId: string | null) => {
    const post = getPostById(postId)
    if (!post) {
      return
    }
    const normalizedParentId = normalizeParentId(parentId)
    if (normalizedParentId === postId) {
      return
    }
    // Prevent moving a folder into itself or one of its descendants.
    let cursor: string | null | undefined = normalizedParentId
    while (cursor) {
      if (cursor === postId) {
        return
      }
      cursor = getPostById(cursor)?.parentId ?? null
    }
    post.parentId = normalizedParentId
    post.updateDatetime = new Date()
    refreshSubtreePaths(postId)
  }

  const updatePostContent = (id: string, content: string) => {
    const post = getPostById(id)
    if (post && !post.isFolder) {
      post.content = content
      post.updateDatetime = new Date()
    }
  }

  // 收起所有文章
  const collapseAllPosts = () => {
    posts.value.forEach((post) => {
      post.collapsed = true
    })
  }

  // 展开所有文章
  const expandAllPosts = () => {
    posts.value.forEach((post) => {
      post.collapsed = false
    })
  }

  // 全局搜索配置
  const searchQuery = ref(``)
  const replaceQuery = ref(``)
  const isRegex = ref(false)
  const isCaseSensitive = ref(false)
  const openedFromGlobalSearch = ref(false)

  /********************************
   * 同步编辑器内容
   ********************************/
  const openedCommandPalette = ref(false)
  const commandPaletteWorkspaceView = ref(false)
  const MAX_RECENT = 10

  watch([posts, currentPostId, recentPosts], () => {
    schedulePersistWorkspace()
  }, { deep: true })

  watch(currentPostId, (newId, oldId) => {
    const oldPost = oldId ? getPostById(oldId) : undefined
    const newPost = getPostById(newId)

    if (!newPost || newPost.isFolder)
      return

    // ===== recent posts =====
    const item: RecentItem = {
      id: newPost.id,
      title: newPost.title,
      path: newPost.path,
      lastOpenedAt: Date.now(),
    }

    recentPosts.value = recentPosts.value.filter(p => p.id !== item.id)
    recentPosts.value.unshift(item)

    if (recentPosts.value.length > MAX_RECENT) {
      recentPosts.value.pop()
    }

    // ===== save history =====
    if (!editor.value)
      return

    if (oldPost) {
      historyMap.set(oldId, editor.value.getHistory())
    }

    toRaw(editor.value).setValue(newPost.content)

    const history = historyMap.get(newId)
    if (history) {
      editor.value.setHistory(history)
    }
    else {
      editor.value.clearHistory()
    }
  }, { immediate: true })

  onMounted(() => {
    // 迁移阶段，兼容之前的方案
    if (editorContent.value !== DEFAULT_CONTENT) {
      const post = getPostById(currentPostId.value)
      if (post && !post.isFolder)
        post.content = editorContent.value
      editorContent.value = DEFAULT_CONTENT
    }
    window.addEventListener(`beforeunload`, persistWorkspace)
  })

  // 格式化文档
  const formatContent = () => {
    if (!editor.value) {
      return
    }
    formatDoc(editor.value.getValue()).then((doc) => {
      const post = getPostById(currentPostId.value)
      if (!post || post.isFolder || !editor.value) {
        return
      }
      post.content = doc
      toRaw(editor.value).setValue(doc)
    })
  }

  // 切换 highlight.js 代码主题（使用 <style> 注入，而不是 <link>）
  const codeThemeChange = async () => {
    const cssUrl = codeBlockTheme.value
    const existing = document.querySelector(`#hljs`)
    if (existing) {
      existing.remove() // 移除旧的 <link> 或 <style>
    }

    try {
      const res = await fetch(cssUrl)
      const cssText = await res.text()

      const style = document.createElement(`style`)
      style.setAttribute(`id`, `hljs`)
      style.setAttribute(`type`, `text/css`)
      style.textContent = cssText
      document.head.appendChild(style)
    }
    catch (err) {
      console.error(`无法加载 CSS: ${cssUrl}`, err)
    }
  }

  // 自义定 CSS 编辑器
  const cssEditor = ref<CodeMirror.EditorFromTextArea | null>(null)
  const setCssEditorValue = (content: string) => {
    cssEditor.value!.setValue(content)
  }
  /**
   * 自定义 CSS 内容
   * @deprecated 在后续版本中将会移除
   */
  const cssContent = useStorage(`__css_content`, DEFAULT_CSS_CONTENT)
  const cssContentConfig = useStorage(addPrefix(`css_content_config`), {
    active: `方案1`,
    tabs: [
      {
        title: `方案1`,
        name: `方案1`,
        // 兼容之前的方案
        content: cssContent.value || DEFAULT_CSS_CONTENT,
      },
    ],
  })
  onMounted(() => {
    // 清空过往历史记录
    cssContent.value = ``
  })
  const getCurrentTab = () =>
    cssContentConfig.value.tabs.find((tab) => {
      return tab.name === cssContentConfig.value.active
    })!
  const tabChanged = (name: string) => {
    cssContentConfig.value.active = name
    const content = cssContentConfig.value.tabs.find((tab) => {
      return tab.name === name
    })!.content
    setCssEditorValue(content)
  }

  // 重命名 css 方案
  const renameTab = (name: string) => {
    const tab = getCurrentTab()!
    tab.title = name
    tab.name = name
    cssContentConfig.value.active = name
  }

  const addCssContentTab = (name: string) => {
    cssContentConfig.value.tabs.push({
      name,
      title: name,
      content: DEFAULT_CSS_CONTENT,
    })
    cssContentConfig.value.active = name
    setCssEditorValue(DEFAULT_CSS_CONTENT)
  }
  const validatorTabName = (val: string) => {
    return cssContentConfig.value.tabs.every(({ name }) => name !== val)
  }

  const renderer = initRenderer({
    theme: customCssWithTemplate(
      css2json(getCurrentTab().content),
      primaryColor.value,
      customizeTheme(themeMap[theme.value], {
        fontSize: fontSizeNumber.value,
        color: primaryColor.value,
        lineHeight: lineHeight.value,
        blockSpacing: blockSpacing.value,
      }),
    ),
    fonts: fontFamily.value,
    size: fontSize.value,
    lineHeight: lineHeight.value,
    blockSpacing: blockSpacing.value,
    isUseIndent: isUseIndent.value,
    isJustify: isJustify.value,
    isMacCodeBlock: isMacCodeBlock.value,
  })

  const readingTime = reactive({
    chars: 0,
    words: 0,
    minutes: 0,
  })

  // 文章标题,用于生成目录
  const titleList = ref<{
    url: string
    title: string
    level: number
  }[]>([])

  // 更新编辑器
  const editorRefresh = () => {
    infographicDSLStore.clear()
    mermaidDSLStore.clear()
    mathDSLStore.clearAll()

    codeThemeChange()
    renderer.reset({
      citeStatus: isCiteStatus.value,
      legend: legend.value,
      isUseIndent: isUseIndent.value,
      isJustify: isJustify.value,
      countStatus: isCountStatus.value,
      isMacCodeBlock: isMacCodeBlock.value,
    })

    if (!editor.value) {
      output.value = ``
      titleList.value = []
      readingTime.chars = 0
      readingTime.words = 0
      readingTime.minutes = 0
      return
    }
    const raw = editor.value.getValue()
    const { html: baseHtml, readingTime: readingTimeResult } = renderMarkdown(raw, renderer)
    readingTime.chars = raw.length
    readingTime.words = readingTimeResult.words
    readingTime.minutes = Math.ceil(readingTimeResult.minutes)
    output.value = postProcessHtml(baseHtml, readingTimeResult, renderer)

    // 提取标题
    const div = document.createElement(`div`)
    div.innerHTML = output.value
    const list = div.querySelectorAll<HTMLElement>(`[data-heading]`)

    titleList.value = []
    let i = 0
    for (const item of list) {
      item.setAttribute(`id`, `${i}`)
      titleList.value.push({
        url: `#${i}`,
        title: `${item.textContent}`,
        level: Number(item.tagName.slice(1)),
      })
      i++
    }
    output.value = div.innerHTML
  }

  // 更新 CSS
  const updateCss = () => {
    const json = css2json(cssEditor.value!.getValue())
    const newTheme = customCssWithTemplate(
      json,
      primaryColor.value,
      customizeTheme(themeMap[theme.value], {
        fontSize: fontSizeNumber.value,
        color: primaryColor.value,
        lineHeight: lineHeight.value,
        blockSpacing: blockSpacing.value,
      }),
    )
    renderer.setOptions({
      theme: newTheme,
      lineHeight: lineHeight.value,
      blockSpacing: blockSpacing.value,
    })

    editorRefresh()
  }
  // 初始化 CSS 编辑器
  function initCssEditor() {
    if (cssEditor.value) {
      return
    }
    const cssEditorDom = document.querySelector<HTMLTextAreaElement>(
      `#cssEditor`,
    )
    if (!cssEditorDom) {
      return
    }
    cssEditorDom.value = getCurrentTab().content
    const theme = isDark.value ? `darcula` : `xq-light`
    cssEditor.value = markRaw(
      CodeMirror.fromTextArea(cssEditorDom, {
        mode: `css`,
        theme,
        lineNumbers: false,
        lineWrapping: true,
        styleActiveLine: true,
        matchBrackets: true,
        autofocus: true,
        extraKeys: {
          [`${shiftKey}-${altKey}-F`]: function autoFormat(
            editor: CodeMirror.Editor,
          ) {
            formatDoc(editor.getValue(), `css`).then((doc) => {
              getCurrentTab().content = doc
              editor.setValue(doc)
            })
          },
        },
      } as never),
    )

    // 自动提示
    cssEditor.value.on(`keyup`, (cm, e) => {
      if ((e.keyCode >= 65 && e.keyCode <= 90) || e.keyCode === 189) {
        (cm as any).showHint(e)
      }
    })

    // 实时保存
    cssEditor.value.on(`update`, () => {
      updateCss()
      getCurrentTab().content = cssEditor.value!.getValue()
    })
  }

  onMounted(() => {
    initCssEditor()
  })

  watch(isDark, () => {
    const theme = isDark.value ? `darcula` : `xq-light`
    toRaw(cssEditor.value)?.setOption?.(`theme`, theme)
  })

  // 重置样式
  const resetStyle = () => {
    isCiteStatus.value = defaultStyleConfig.isCiteStatus
    isMacCodeBlock.value = defaultStyleConfig.isMacCodeBlock
    isCountStatus.value = defaultStyleConfig.isCountStatus

    theme.value = defaultStyleConfig.theme
    fontFamily.value = defaultStyleConfig.fontFamily
    fontSize.value = defaultStyleConfig.fontSize
    lineHeight.value = defaultStyleConfig.lineHeight
    blockSpacing.value = defaultStyleConfig.blockSpacing
    primaryColor.value = defaultStyleConfig.primaryColor
    codeBlockTheme.value = defaultStyleConfig.codeBlockTheme
    legend.value = defaultStyleConfig.legend

    cssContentConfig.value = {
      active: `方案 1`,
      tabs: [
        {
          title: `方案 1`,
          name: `方案 1`,
          // 兼容之前的方案
          content: cssContent.value || DEFAULT_CSS_CONTENT,
        },
      ],
    }

    cssEditor.value!.setValue(DEFAULT_CSS_CONTENT)

    updateCss()
    editorRefresh()

    toast.success(`样式已重置`)
  }

  // 为函数添加刷新编辑器的功能
  const withAfterRefresh = (fn: (...rest: any[]) => void) => (
    ...rest: any[]
  ) => {
    fn(...rest)
    editorRefresh()
  }

  const getTheme = (size: string, color: string) => {
    const newTheme = themeMap[theme.value]
    const fontSize = Number(size.replace(`px`, ``))
    return customCssWithTemplate(
      css2json(getCurrentTab().content),
      color,
      customizeTheme(newTheme, {
        fontSize,
        color,
        lineHeight: lineHeight.value,
        blockSpacing: blockSpacing.value,
      }),
    )
  }

  const themeChanged = withAfterRefresh((newTheme: keyof typeof themeMap) => {
    renderer.setOptions({
      theme: customCssWithTemplate(
        css2json(getCurrentTab().content),
        primaryColor.value,
        customizeTheme(themeMap[newTheme], {
          fontSize: fontSizeNumber.value,
          lineHeight: lineHeight.value,
          blockSpacing: blockSpacing.value,
        }),
      ),
    })
    theme.value = newTheme
  })

  const fontChanged = withAfterRefresh((fonts) => {
    renderer.setOptions({
      fonts,
    })

    fontFamily.value = fonts
  })

  const sizeChanged = withAfterRefresh((size) => {
    const theme = getTheme(size, primaryColor.value)
    renderer.setOptions({
      size,
      theme,
    })

    fontSize.value = size
  })

  const colorChanged = withAfterRefresh((newColor) => {
    const theme = getTheme(fontSize.value, newColor)
    renderer.setOptions({
      theme,
    })

    primaryColor.value = newColor
  })

  const lineHeightChanged = withAfterRefresh((value: string) => {
    const newTheme = themeMap[theme.value]
    renderer.setOptions({
      theme: customCssWithTemplate(
        css2json(getCurrentTab().content),
        primaryColor.value,
        customizeTheme(newTheme, {
          fontSize: fontSizeNumber.value,
          color: primaryColor.value,
          lineHeight: value,
          blockSpacing: blockSpacing.value,
        }),
      ),
      lineHeight: value,
    })

    lineHeight.value = value
  })

  const blockSpacingChanged = withAfterRefresh((value: string) => {
    const newTheme = themeMap[theme.value]
    renderer.setOptions({
      theme: customCssWithTemplate(
        css2json(getCurrentTab().content),
        primaryColor.value,
        customizeTheme(newTheme, {
          fontSize: fontSizeNumber.value,
          color: primaryColor.value,
          lineHeight: lineHeight.value,
          blockSpacing: value,
        }),
      ),
      blockSpacing: value,
    })

    blockSpacing.value = value
  })

  const codeBlockThemeChanged = withAfterRefresh((newTheme) => {
    codeBlockTheme.value = newTheme
  })

  const previewWidthChanged = withAfterRefresh((label: string, newWidth: string) => {
    previewDevice.value = label
    previewWidth.value = newWidth
  })

  function togglePreviewDevice() {
    previewDevice.value = previewDevice.value === `desktop` ? `mobile` : `desktop`
    previewWidth.value = widthOptions.find(item => item.label === previewDevice.value)?.value
  }

  const legendChanged = withAfterRefresh((newVal) => {
    legend.value = newVal
  })

  const macCodeBlockChanged = withAfterRefresh(() => {
    toggleMacCodeBlock()
  })

  const citeStatusChanged = withAfterRefresh(() => {
    toggleCiteStatus()
  })

  const useWsrvChanged = withAfterRefresh(() => {
    toggleUseWsrv()
  })

  const countStatusChanged = withAfterRefresh(() => {
    toggleCountStatus()
  })

  const useIndentChanged = withAfterRefresh(() => {
    toggleUseIndent()
  })

  const justifyChanged = withAfterRefresh(() => {
    toggleJustify()
  })

  const centerHeaderChanged = withAfterRefresh(() => {
    toggleHeaderStyle()
  })

  const pageBreakChanged = withAfterRefresh(() => {
    togglePageBreak()
  })

  const pdfLibChanged = withAfterRefresh((runtime) => {
    pdfLib.value = runtime
  })

  const svgCompatibilityChanged = withAfterRefresh(() => {
    toggleSvgCompatibility()
  })

  const svgBackgroundlessChanged = withAfterRefresh(() => {
    toggleSvgBackgroundless()
  })

  const aiToolboxChanged = withAfterRefresh(() => {
    toggleAIToolbox()
  })

  const aiAssistantChanged = withAfterRefresh(() => {
    toggleAIAssistant()
  })

  const publishChanged = withAfterRefresh(() => {
    togglePublish()
  })

  // 导出编辑器内容为 HTML，并且下载到本地
  const exportEditorContent2HTML = () => {
    const post = getPostById(currentPostId.value)
    if (!post || post.isFolder) {
      return
    }
    exportHTML(primaryColor.value, post.title)
    const outputEl = document.querySelector(`#output`)
    if (outputEl) {
      outputEl.innerHTML = output.value
    }
  }

  async function export2HTML(emit: any) {
    const post = getPostById(currentPostId.value)
    if (!post || post.isFolder) {
      return
    }
    const htmlExportStore = useHTMLExportStore()
    htmlExportStore.start()
    let browserHandle: any = null
    try {
      const title = post.title
      const filename = `${sanitizeTitle(title)}.html`
      if (!isElectron.value && typeof window.showSaveFilePicker === `function`) {
        try {
          browserHandle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: `HTML 文件`, accept: { 'text/html': [`.html`] } }],
          })
        }
        catch (err: any) {
          if (err?.name === `AbortError`) {
            return
          }
          console.warn(`showSaveFilePicker failed`, err)
          browserHandle = null
        }
      }
      const fullHtml = await copy(`outhtml`, emit)
      const htmlWithImages = typeof fullHtml === `string`
        ? await (await import(`@/stores/vault`)).useVaultStore().inlineVaultImagesInHtml(fullHtml)
        : fullHtml
      const htmlWithAttachments = typeof htmlWithImages === `string`
        ? await (await import(`@/stores/vault`)).useVaultStore().inlineVaultAttachmentsInHtml(htmlWithImages)
        : htmlWithImages
      const finalHtml = htmlWithAttachments as string
      if (browserHandle) {
        const writable = await browserHandle.createWritable()
        await writable.write(finalHtml)
        await writable.close()
        toast.success(`已导出 HTML`)
      }
      else {
        const electronAPI = (window as any).electronAPI
        if (isElectron.value && electronAPI?.saveTextFile) {
          const result = await electronAPI.saveTextFile(filename, finalHtml)
          if (result?.canceled) {
            return
          }
          toast.success(`已导出 HTML`)
        }
        else {
          downloadFile(finalHtml, filename, `text/html`)
        }
      }
    }
    catch (err) {
      toast.error(`导出 HTML 失败`)
      console.error(err)
    }
    finally {
      htmlExportStore.end()
    }
  }

  // 导出编辑器内容为无样式 HTML
  const exportEditorContent2PureHTML = () => {
    const post = getPostById(currentPostId.value)
    if (!editor.value || !post || post.isFolder) {
      return
    }
    exportPureHTML(editor.value.getValue(), post.title)
  }

  // 下载卡片
  const downloadAsCardImage = async () => {
    const post = getPostById(currentPostId.value)
    const el = document.querySelector<HTMLElement>(`#output-wrapper>.preview`)
    if (!el || !post || post.isFolder) {
      return
    }
    const url = await toPng(el, {
      backgroundColor: isDark.value ? `` : `#fff`,
      skipFonts: true,
      pixelRatio: Math.max(window.devicePixelRatio || 1, 2),
      style: {
        margin: `0`,
      },
    })

    downloadFile(url, `${sanitizeTitle(post.title)}.png`, `image/png`)
  }

  function requestExportPDF(emit?: any) {
    if (pdfLib.value === `native` && !isElectron.value) {
      return export2PDF(emit ?? (() => {}))
    }
    exportPdfDialogVisible.value = true
    return Promise.resolve()
  }

  // 导出编辑器内容为 PDF
  async function export2PDF(emit: any) {
    const post = getPostById(currentPostId.value)
    if (!post || post.isFolder) {
      return
    }
    // 放入拷贝 html 的逻辑代码
    const pdfExportStore = usePDFExportStore()
    pdfExportStore.start()
    try {
      const fullHtml = await copy(`pdf`, emit)
      const htmlWithImages = typeof fullHtml === `string`
        ? await (await import(`@/stores/vault`)).useVaultStore().inlineVaultImagesInHtml(fullHtml, {
          mode: isElectron.value ? `protocol` : `data`,
        })
        : fullHtml
      const htmlForExport = typeof htmlWithImages === `string`
        ? (await import(`@/stores/vault`)).useVaultStore().replaceVaultPdfEmbedsForExport(htmlWithImages)
        : htmlWithImages
      if (isTauri.value) {
        await exportPDFByTauri(htmlForExport!)
      }
      else {
        await exportPDF(htmlForExport!)
      }
      toast.success(`已导出 PDF`)
    }
    catch (err) {
      toast.error(`导出 PDF 失败`)
      console.error(err)
    }
    finally {
      pdfExportStore.end()
    }
  }

  // 导出编辑器内容到本地
  const exportEditorContent2MD = () => {
    const post = getPostById(currentPostId.value)
    if (!editor.value || !post || post.isFolder) {
      return
    }
    downloadMD(editor.value.getValue(), post.title)
  }

  // 导入默认文档
  const importDefaultContent = () => {
    if (!editor.value) {
      return
    }
    toRaw(editor.value).setValue(DEFAULT_CONTENT)
    toast.success(`文档已重置`)
  }

  // 清空内容
  const clearContent = () => {
    if (!editor.value) {
      return
    }
    toRaw(editor.value).setValue(``)
    toast.success(`内容已清空`)
  }

  const copyToClipboard = async () => {
    if (!editor.value) {
      return
    }
    const selectedText = editor.value.getSelection()
    copyPlain(selectedText)
  }

  const pasteFromClipboard = async () => {
    if (!editor.value) {
      return
    }
    try {
      const text = await navigator.clipboard.readText()
      editor.value.replaceSelection(text)
    }
    catch (error) {
      console.log(`粘贴失败`, error)
    }
  }

  // 撤销操作
  const undo = () => {
    if (editor.value) {
      editor.value.undo()
    }
  }

  // 重做操作
  const redo = () => {
    if (editor.value) {
      editor.value.redo()
    }
  }

  // 是否打开重置样式对话框
  const isOpenConfirmDialog = ref(false)

  // 重置样式
  const resetStyleConfirm = () => {
    isOpenConfirmDialog.value = true
  }

  const printMargin = useStorage<string>(`print_margin`, DEFAULT_PRINT_MARGIN)
  // const topCenter = useStorage<string>(`print_top_center`, DEFAULT_TOP_CENTER)
  const topLeft = useStorage<string>(`print_top_left`, DEFAULT_TOP_LEFT)
  const topRight = useStorage<string>(`print_top_right`, DEFAULT_TOP_RIGHT)
  const bottomLeft = useStorage<string>(`print_bottom_left`, DEFAULT_BOTTOM_LEFT)
  const bottomRight = useStorage<string>(`print_bottom_right`, DEFAULT_BOTTOM_RIGHT)

  const htmlDescription = useStorage<string>(`html_description`, HTML_DEFAULT_DESCRIPTION)
  const htmlIcon = useStorage<string>(`html_icon`, HTML_DEFAULT_ICON)
  const htmlMaxWidth = useStorage<string>(`html_max_width`, HTML_DEFAULT_MAX_WIDTH)
  const htmlMargin = useStorage<string>(`html_margin`, HTML_DEFAULT_MARGIN)

  const pdfTitle = ref<string | undefined>(undefined)
  const currentPdfTitle = computed<string>({
    get() {
      const idx = currentPostIndex.value
      return pdfTitle.value === undefined
        ? (posts.value[idx]?.title ?? ``)
        : pdfTitle.value
    },
    set(val: string) {
      pdfTitle.value = val
    },
  })

  function resetPdfConfig() {
    printMargin.value = DEFAULT_PRINT_MARGIN
    topLeft.value = DEFAULT_TOP_LEFT
    topRight.value = DEFAULT_TOP_RIGHT
    bottomLeft.value = DEFAULT_BOTTOM_LEFT
    bottomRight.value = DEFAULT_BOTTOM_RIGHT
    pdfTitle.value = undefined
  }

  function resetHTMLConfig() {
    pdfTitle.value = undefined
    htmlDescription.value = HTML_DEFAULT_DESCRIPTION
    htmlIcon.value = HTML_DEFAULT_ICON
    htmlMaxWidth.value = HTML_DEFAULT_MAX_WIDTH
    htmlMargin.value = HTML_DEFAULT_MARGIN
  }

  return {
    isDark,
    setThemeMode,
    toggleTheme,
    themeMode,

    isEditOnLeft,
    toggleEditOnLeft,

    isMacCodeBlock,
    isCiteStatus,
    citeStatusChanged,
    useWsrv,
    useWsrvChanged,
    showAIToolbox,
    showAIAssistant,
    showPublish,
    aiToolboxChanged,
    aiAssistantChanged,
    publishChanged,
    isUseIndent,
    useIndentChanged,

    isJustify,
    justifyChanged,

    isCenterHeader,
    centerHeaderChanged,

    isPageBreak,
    pageBreakChanged,

    pdfLib,
    pdfLibChanged,

    isSvgCompatibility,
    svgCompatibilityChanged,

    isSvgBackgroundless,
    svgBackgroundlessChanged,

    exportPdfDialogVisible,
    requestExportPDF,
    exportHTMLDialogVisible,

    isCountStatus,
    countStatusChanged,

    output,
    editor,
    cssEditor,
    initCssEditor,
    theme,
    fontFamily,
    fontSize,
    lineHeight,
    blockSpacing,
    primaryColor,
    codeBlockTheme,
    legend,
    readingTime,
    previewWidth,
    previewDevice,
    previewWidthChanged,
    togglePreviewDevice,

    editorRefresh,

    themeChanged,
    fontChanged,
    sizeChanged,
    lineHeightChanged,
    blockSpacingChanged,
    colorChanged,
    codeBlockThemeChanged,
    legendChanged,
    macCodeBlockChanged,

    formatContent,
    exportEditorContent2HTML,
    export2HTML,
    exportEditorContent2PureHTML,
    exportEditorContent2MD,
    export2PDF,
    downloadAsCardImage,

    importDefaultContent,
    clearContent,

    copyToClipboard,
    pasteFromClipboard,

    undo,
    redo,

    isOpenConfirmDialog,
    resetStyleConfirm,
    resetStyle,

    cssContentConfig,
    addCssContentTab,
    validatorTabName,
    setCssEditorValue,
    tabChanged,
    renameTab,
    posts,
    recentPosts,
    openedCommandPalette,
    commandPaletteWorkspaceView,
    currentPostId,
    currentPostIndex,
    getPostById,
    getPostPath,
    addPost,
    addFolder,
    syncFileToPost,
    renamePost,
    delPost,
    workspaceNamespace,
    loadWorkspace,
    replaceWorkspacePosts,
    persistWorkspace,
    readNamespaceSnapshot,
    writeNamespaceSnapshot,
    refreshSubtreePaths,
    getDescendantIds,
    isOpenLeftSlider,
    isOpenPostSlider,
    isOpenTocSlider,
    toggleLeftPanelMode,
    isOpenRightSlider,
    skipOnboarding,
    autoCollapse,
    autoCollapseChanged,

    titleList,
    isMobile,
    viewMode,
    setViewMode,
    isElectron,
    isTauri,
    updatePostParentId,
    updatePostContent,
    collapseAllPosts,
    expandAllPosts,
    pdfTitle,
    currentPdfTitle,
    printMargin,
    topLeft,
    topRight,
    bottomLeft,
    bottomRight,
    resetPdfConfig,
    htmlDescription,
    htmlIcon,
    htmlMaxWidth,
    htmlMargin,
    resetHTMLConfig,
    searchQuery,
    replaceQuery,
    isRegex,
    isCaseSensitive,
    openedFromGlobalSearch,
  }
})

export const useDisplayStore = defineStore(`display`, () => {
  // 是否展示 CSS 编辑器
  const isShowCssEditor = useStorage(`isShowCssEditor`, false)
  const toggleShowCssEditor = useToggle(isShowCssEditor)

  // 是否展示插入表格对话框
  const isShowInsertFormDialog = ref(false)
  const toggleShowInsertFormDialog = useToggle(isShowInsertFormDialog)

  // 是否展示插入公众号名片对话框
  const isShowInsertMpCardDialog = ref(false)
  const toggleShowInsertMpCardDialog = useToggle(isShowInsertMpCardDialog)

  // 是否展示插入表情对话框
  const isShowEmojiPicker = ref(false)
  const toggleShowEmojiPicker = useToggle(isShowEmojiPicker)

  // 是否展示上传图片对话框
  const isShowUploadImgDialog = ref(false)
  const toggleShowUploadImgDialog = useToggle(isShowUploadImgDialog)

  // 是否展示上传到其他图库对话框
  const migrateType = ref(`image`)
  const migrateSize = ref(``)
  const isShowUploadImgToAnotherHostDialog = ref(false)
  const toggleShowUploadImgToAnotherHostDialog = useToggle(isShowUploadImgToAnotherHostDialog)

  const aiDialogVisible = ref(false)

  function toggleAIDialog(value?: boolean) {
    aiDialogVisible.value = value ?? !aiDialogVisible.value
  }

  return {
    isShowCssEditor,
    toggleShowCssEditor,
    isShowInsertFormDialog,
    toggleShowInsertFormDialog,
    isShowInsertMpCardDialog,
    toggleShowInsertMpCardDialog,
    isShowEmojiPicker,
    toggleShowEmojiPicker,
    migrateType,
    migrateSize,
    isShowUploadImgDialog,
    isShowUploadImgToAnotherHostDialog,
    toggleShowUploadImgDialog,
    toggleShowUploadImgToAnotherHostDialog,
    aiDialogVisible,
    toggleAIDialog,
  }
})

// 获取所有状态的方法
export function getAllStoreStates() {
  const store = useStore()
  const displayStore = useDisplayStore()

  return {
    // 主 store 的状态
    isDark: store.isDark,
    isEditOnLeft: store.isEditOnLeft,
    isMacCodeBlock: store.isMacCodeBlock,
    autoCollapse: store.autoCollapse,
    isCiteStatus: store.isCiteStatus,
    useWsrv: store.useWsrv,
    showAIToolbox: store.showAIToolbox,
    showAIAssistant: store.showAIAssistant,
    showPublish: store.showPublish,
    isCountStatus: store.isCountStatus,
    isUseIndent: store.isUseIndent,
    isJustify: store.isJustify,
    isCenterHeader: store.isCenterHeader,
    isPageBreak: store.isPageBreak,
    pdfLib: store.pdfLib,
    isSvgCompatibility: store.isSvgCompatibility,
    isSvgBackgroundless: store.isSvgBackgroundless,
    isOpenRightSlider: store.isOpenRightSlider,
    isOpenLeftSlider: store.isOpenLeftSlider,
    isOpenPostSlider: store.isOpenPostSlider,
    isOpenTocSlider: store.isOpenTocSlider,
    theme: store.theme,
    fontFamily: store.fontFamily,
    fontSize: store.fontSize,
    lineHeight: store.lineHeight,
    blockSpacing: store.blockSpacing,
    primaryColor: store.primaryColor,
    codeBlockTheme: store.codeBlockTheme,
    legend: store.legend,
    currentPostId: store.currentPostId,
    syncFileToPost: store.syncFileToPost,
    currentPostIndex: store.currentPostIndex,
    posts: store.posts,
    cssContentConfig: store.cssContentConfig,
    titleList: store.titleList,
    readingTime: store.readingTime,
    viewMode: store.viewMode,

    // displayStore 的状态
    isShowCssEditor: displayStore.isShowCssEditor,
    isShowInsertFormDialog: displayStore.isShowInsertFormDialog,
    isShowUploadImgDialog: displayStore.isShowUploadImgDialog,
    isShowInsertMpCardDialog: displayStore.isShowInsertMpCardDialog,
    aiDialogVisible: displayStore.aiDialogVisible,
  }
}
