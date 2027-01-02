interface Window {
  __MP_Editor_JSAPI__: {
    invoke: (params: {
      apiName: string
      apiParam: any
      sucCb: (res: any) => void
      errCb: (err: any) => void
    }) => void
  }

  // File System Access API
  showDirectoryPicker: (options?: {
    mode?: `read` | `readwrite`
    id?: string
    startIn?: `desktop` | `documents` | `downloads` | `music` | `pictures` | `videos`
  }) => Promise<FileSystemDirectoryHandle>

  showSaveFilePicker: (options?: {
    suggestedName?: string
    types?: {
      description?: string
      accept: Record<string, string[]>
    }[]
    excludeAcceptAllOption?: boolean
    startIn?: `desktop` | `documents` | `downloads` | `music` | `pictures` | `videos`
  }) => Promise<FileSystemFileHandle>
}

// Extend FileSystemDirectoryHandle with full File System Access API methods
interface FileSystemDirectoryHandle {
  // Permission management
  requestPermission: (descriptor?: { mode?: `read` | `readwrite` }) => Promise<PermissionState>

  // Permission query
  queryPermission: (descriptor?: { mode?: `read` | `readwrite` }) => Promise<PermissionState>

  showSaveFilePicker: (descriptor?: { mode?: `read` | `readwrite` }) => Promise<PermissionState>

  // Directory operations
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<FileSystemDirectoryHandle>
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileSystemFileHandle>
  removeEntry: (name: string, options?: { recursive?: boolean }) => Promise<void>

  // Resolve path
  resolve: (fileSystemHandle: FileSystemHandle) => Promise<string[] | null>

  // Async iteration
  values: () => AsyncIterableIterator<FileSystemHandle>
  [Symbol.asyncIterator]: () => AsyncIterableIterator<FileSystemHandle>
}

type PdfLib = `paged` | `vivliostyle` | `native`

interface mermaidOptions {
  themeMode?: `dark` | `light`
  backgroundColor?: string
  isSvgCompatibility?: boolean
  isSvgBackgroundless?: boolean
}

interface InfographicOptions {
  themeMode?: `dark` | `light`
  fontSize?: Ref<string | number>
  primaryColor?: Ref<string>
  isSvgCompatibility?: Ref<boolean>
  isSvgBackgroundless?: Ref<boolean>
}

type LatexStyle = 'inline' | 'block'

interface LatexContent {
  initialDSL: string
  modifyDSL: string
  latexStyle: LatexStyle
  id: string
  index: number
}

type MigrateType = 'image' | 'infographic' | 'mermaid' | 'math'

type ThemeMode = 'dark' | 'light' | 'auto'

interface MigrateContent {
  file: File | null
  oldUrl: string
  order?: number
  type: MigrateType
}

interface RecentItem {
  id: string
  title: string
  path: string
  lastOpenedAt: number
}

type ViewMode = 'edit' | 'split' | 'preview'
