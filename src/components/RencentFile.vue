<script setup lang="ts">
import { BrushCleaning, Check, Download, FileCode, FileText, Folder, FolderOpen, FolderPlus, Image, RefreshCw, Upload, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command'

import {
  Dialog,
  DialogClose,
  DialogContent,
} from '@/components/ui/dialog'

import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import { useVaultPicker } from '@/composables/useVaultPicker'
import { ctrlSign, shiftSign } from '@/config'
import { useVaultStore } from '@/stores/vault'
import type { VaultSummary } from '@/types/vault'
import { decodeMarkdownAttachmentPath } from '@/utils/attachments'

const emit = defineEmits<{
  searchResultOpened: [postId: string]
}>()

const store = useStore()
const vaultStore = useVaultStore()
const { pickVault, dialog: pickerDialog } = useVaultPicker()
const { confirm, dialog: confirmDialog } = useCustomConfirmDialog()
const openedCommandPalette = defineModel<boolean>('openedCommandPalette')
const cleaningUnusedAttachments = ref(false)

async function cleanupUnusedAttachments() {
  if (cleaningUnusedAttachments.value) {
    return
  }
  cleaningUnusedAttachments.value = true
  try {
    const unused = await vaultStore.findUnusedAttachments()
    if (unused.length === 0) {
      toast.success(`没有未引用附件`)
      return
    }
    const names = unused
      .slice(0, 3)
      .map(path => decodeMarkdownAttachmentPath(path.split(`/`).pop() || path))
      .join(`、`)
    const more = unused.length > 3 ? ` 等` : ``
    const ok = await confirm({
      title: `清理未引用附件`,
      description: `发现 ${unused.length} 个未引用附件（${names}${more}），将移到回收站，90 天后自动删除。是否继续？`,
      confirmText: `移到回收站`,
    })
    if (!ok) {
      return
    }
    const moved = await vaultStore.trashAttachments(unused)
    toast.success(moved > 0 ? `已移动 ${moved} 个未引用附件到回收站` : `没有移动任何附件`)
  }
  catch (error) {
    console.error(`Failed to cleanup unused attachments:`, error)
    toast.error(`清理未引用附件失败`)
  }
  finally {
    cleaningUnusedAttachments.value = false
  }
}

// 搜索关键字
const searchWord = ref('')
const { commandPaletteWorkspaceView: workspaceView } = storeToRefs(store)
const whichTab = ref('recent')
let lastTab = 'recent'
const commandRef = ref<any>(null)

const commandGroup = [
  {
    label: '切换工作区',
    description: '切换到本地仓库或草稿区',
    icon: FolderOpen,
    kbd: [ctrlSign, shiftSign, 'U'],
    keepOpen: true,
    action: () => {
      openWorkspaceView()
    },
  },
  {
    label: '刷新当前工作区',
    description: '重新扫描仓库文件或刷新草稿列表',
    icon: RefreshCw,
    kbd: [],
    action: () => {
      void vaultStore.refreshCurrent()
    },
  },
  {
    label: '清理未引用附件',
    description: '扫描并清理当前工作区未被引用的本地附件',
    icon: BrushCleaning,
    kbd: [],
    action: () => {
      void cleanupUnusedAttachments()
    },
  },
  {
    label: '导出 .pdf',
    description: '导出内容成 pdf 文件',
    icon: FileText,
    kbd: [ctrlSign, 'P'],
    action: () => {
      store.exportPdfDialogVisible = true
    },
  },
  {
    label: '导出 .html',
    description: '导出内容成 html 文件',
    icon: FileCode,
    kbd: [],
    action: () => {
      store.exportHTMLDialogVisible = true
    },
  },
  {
    label: '导出 .png',
    description: '导出内容成图片',
    icon: Image,
    kbd: [],
    action: () => {
      store.downloadAsCardImage()
    },
  },
  {
    label: '导入 .md',
    description: '导入外部 markdown 文件',
    icon: Upload,
    kbd: [],
    action: () => {
      const importMarkdownContent = useImportMarkdownContent()
      importMarkdownContent()
    },
  },
  {
    label: '导出 .md',
    description: '导出内容成 markdown 文件',
    icon: Download,
    kbd: [],
    action: () => {
      store.exportEditorContent2MD()
    },
  },
]

const keyword = computed(() => searchWord.value.trim().toLowerCase())

const filteredPosts = computed(() => {
  return store.posts.filter(post =>
    !post.isFolder
    && (post.title.toLowerCase().includes(keyword.value)
      || post.path.toLowerCase().includes(keyword.value)),
  )
})

const filteredCommands = computed(() => {
  return commandGroup.filter(command =>
    command.label.toLowerCase().includes(keyword.value) || command.description.toLowerCase().includes(keyword.value),
  )
})

const filteredVaults = computed(() => {
  return vaultStore.vaults.filter(vault =>
    !keyword.value || vault.name.toLowerCase().includes(keyword.value),
  )
})

const showDraftsWorkspaceItem = computed(() => {
  return !keyword.value || `草稿区`.includes(keyword.value) || `草稿`.includes(keyword.value)
})

const workspaceActions = computed(() => {
  return [
    { label: `新建仓库`, description: `选择一个本地文件夹创建新仓库`, mode: `create` as const },
    { label: `打开已有仓库`, description: `打开已经初始化的 Docs+ 仓库`, mode: `open` as const },
  ].filter(action =>
    !keyword.value
    || action.label.toLowerCase().includes(keyword.value)
    || action.description.toLowerCase().includes(keyword.value),
  )
})

const workspaceHasResults = computed(() => {
  return showDraftsWorkspaceItem.value || filteredVaults.value.length > 0 || workspaceActions.value.length > 0
})

function focusCommandInput() {
  nextTick(() => {
    const inputEl = commandRef.value?.$el?.querySelector(`input`)
    inputEl?.focus()
  })
}

function openWorkspaceView() {
  searchWord.value = ``
  workspaceView.value = true
  focusCommandInput()
}

function backToCommands() {
  workspaceView.value = false
  searchWord.value = ``
  whichTab.value = `commands`
  focusCommandInput()
}

function closePalette() {
  searchWord.value = ``
  workspaceView.value = false
  openedCommandPalette.value = false
}

function handleEscape(event: KeyboardEvent) {
  if (!workspaceView.value) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  backToCommands()
}

function openPost(post: RecentItem | Post) {
  searchWord.value = ``
  emit(`searchResultOpened`, post.id)
  openedCommandPalette.value = false
}

function openCommand(command: any) {
  if (command.keepOpen) {
    command.action()
    return
  }
  searchWord.value = ``
  command.action()
  openedCommandPalette.value = false
}

function vaultStatusDescription(vault: VaultSummary) {
  const isCurrent = vaultStore.workspace.kind === `vault` && vaultStore.workspace.vaultId === vault.id
  if (isCurrent) {
    return `当前仓库`
  }
  switch (vault.status) {
    case `ready`:
      return `可访问`
    case `needs-permission`:
      return `点击后请求文件夹授权`
    case `missing`:
      return `文件夹已丢失，点击重新关联`
    default:
      return `暂时无法访问`
  }
}

async function switchToVault(vault: VaultSummary) {
  if (vaultStore.workspace.kind === `vault` && vaultStore.workspace.vaultId === vault.id) {
    return
  }
  if (vault.status === `missing`) {
    const ok = await vaultStore.relinkVault(vault.id)
    if (ok) {
      toast.success(`已重新关联仓库「${vault.name}」`)
    }
    return
  }
  const ok = await vaultStore.switchToVault(vault.id)
  if (!ok) {
    toast.error(`无法打开仓库「${vault.name}」`)
  }
}

function selectVault(vault: VaultSummary) {
  closePalette()
  void switchToVault(vault)
}

function selectDrafts() {
  closePalette()
  void vaultStore.enterDrafts()
}

function selectVaultPickerAction(mode: 'create' | 'open') {
  closePalette()
  void pickVault(mode)
}

watch(searchWord, (newVal) => {
  if (workspaceView.value) {
    return
  }
  if (newVal) {
    lastTab = whichTab.value === `search` ? lastTab : whichTab.value
    whichTab.value = `search`
  }
  else {
    whichTab.value = lastTab
  }
})

watch(openedCommandPalette, (open) => {
  if (!open) {
    searchWord.value = ``
    workspaceView.value = false
    return
  }
  if (workspaceView.value) {
    searchWord.value = ``
    focusCommandInput()
  }
})

function changeTab(tab: 'recent' | 'commands') {
  whichTab.value = tab

  focusCommandInput()
}
</script>

<template>
  <Dialog v-model:open="openedCommandPalette">
    <DialogContent class="max-w-xl overflow-hidden p-0" :show-close="false">
      <Command ref="commandRef" class="shadow-md md:min-w-[450px]" @keydown.esc="handleEscape">
        <CommandInput
          v-model="searchWord"
          :placeholder="workspaceView ? '搜索工作区...' : '搜文件和命令...'"
          class="h-11 border-0 focus:outline-none focus:ring-0"
        />
        <div v-if="workspaceView" class="flex gap-2 px-3 pt-3 text-xs opacity-70">
          <button
            class="hover:text-foreground cursor-pointer transition-colors"
            @click="backToCommands"
          >
            ← 返回命令中心
          </button>
          <span class="text-muted-foreground ml-auto">切换工作区</span>
          <DialogClose class="focus:ring-ring ml-2 rounded-sm opacity-70 transition-opacity disabled:pointer-events-none hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-offset-2">
            <X class="h-3 w-3" />
          </DialogClose>
        </div>
        <div v-else v-show="!searchWord" class="flex gap-2 px-3 pt-3 text-xs opacity-70">
          <button
            :class="whichTab === 'recent' ? 'border-b-2 border-grey-500' : ''"
            @click="changeTab('recent')"
          >
            最近打开
          </button>
          <button
            :class="whichTab === 'commands' ? 'border-b-2 border-grey-500' : ''"
            @click="changeTab('commands')"
          >
            命令中心
          </button>
          <DialogClose class="focus:ring-ring ml-auto rounded-sm opacity-70 transition-opacity disabled:pointer-events-none hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-offset-2">
            <X class="h-3 w-3" />
          </DialogClose>
        </div>

        <CommandList v-if="workspaceView">
          <div
            v-if="searchWord && !workspaceHasResults"
            class="text-muted-foreground py-6 text-center text-sm"
          >
            没有匹配的工作区
          </div>

          <CommandGroup v-if="showDraftsWorkspaceItem" heading="草稿区">
            <CommandItem
              value="草稿区"
              class="cursor-pointer px-3 py-3"
              @select="selectDrafts"
            >
              <FileText class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm">草稿区</span>
                <span class="text-muted-foreground text-xs">
                  仅保存在浏览器中
                </span>
              </div>
              <Check v-if="vaultStore.isDraftsWorkspace" class="ml-auto size-4" />
            </CommandItem>
          </CommandGroup>

          <CommandGroup v-if="filteredVaults.length > 0" heading="本地仓库">
            <CommandItem
              v-for="vault in filteredVaults"
              :key="vault.id"
              :value="vault.name"
              class="cursor-pointer px-3 py-3"
              @select="selectVault(vault)"
            >
              <Folder class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm">{{ vault.name }}</span>
                <span class="text-muted-foreground text-xs">
                  {{ vaultStatusDescription(vault) }}
                </span>
              </div>
              <Check
                v-if="vaultStore.workspace.kind === 'vault' && vaultStore.workspace.vaultId === vault.id"
                class="ml-auto size-4"
              />
            </CommandItem>
          </CommandGroup>

          <div v-if="vaultStore.vaults.length === 0 && !searchWord" class="text-muted-foreground px-3 py-2 text-xs">
            还没有本地仓库，可以先新建或打开一个。
          </div>

          <CommandGroup v-if="workspaceActions.length > 0" heading="仓库管理">
            <CommandItem
              v-for="action in workspaceActions"
              :key="action.mode"
              :value="action.label"
              class="cursor-pointer px-3 py-3"
              @select="selectVaultPickerAction(action.mode)"
            >
              <FolderPlus v-if="action.mode === 'create'" class="mr-2 size-4 shrink-0 opacity-70" />
              <FolderOpen v-else class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm">{{ action.label }}</span>
                <span class="text-muted-foreground text-xs">{{ action.description }}</span>
              </div>
            </CommandItem>
          </CommandGroup>
        </CommandList>

        <CommandList v-else>
          <div
            v-if="searchWord && filteredPosts.length === 0 && filteredCommands.length === 0"
            class="text-muted-foreground py-6 text-center text-sm"
          >
            没有结果
          </div>
          <CommandGroup v-if="searchWord && filteredPosts.length > 0" heading="文件结果">
            <CommandItem
              v-for="post in filteredPosts"
              :key="post.id"
              :value="post.title"
              class="cursor-pointer px-3 py-3"
              @select="openPost(post)"
            >
              <FileText class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm"> {{ post.title }} </span>
                <span class="text-muted-foreground text-xs"> {{ post.path }} </span>
              </div>
            </CommandItem>
          </CommandGroup>
          <CommandGroup v-if="searchWord && filteredCommands.length > 0" heading="命令结果">
            <CommandItem
              v-for="command in filteredCommands"
              :key="command.label"
              :value="command.label"
              class="cursor-pointer px-3 py-3"
              @select="openCommand(command)"
            >
              <component :is="command.icon" class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm"> {{ command.label }} </span>
                <span class="text-muted-foreground text-xs"> {{ command.description }} </span>
              </div>
            </CommandItem>
          </CommandGroup>

          <CommandGroup v-if="whichTab === 'recent'">
            <CommandItem
              v-for="post in store.recentPosts"
              :key="post.id"
              :value="post.title"
              class="cursor-pointer px-3 py-3"
              :disabled="!(store.getPostById(post.id))"
              @select="openPost(post)"
            >
              <FileText class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm"> {{ post.title }} </span>
                <span class="text-muted-foreground text-xs"> {{ post.path }} </span>
              </div>
            </CommandItem>
          </CommandGroup>

          <CommandGroup v-if="whichTab === 'commands'">
            <CommandItem
              v-for="command in commandGroup"
              :key="command.label"
              class="cursor-pointer px-3 py-3"
              :value="command.label"
              @select="openCommand(command)"
            >
              <component :is="command.icon" class="mr-2 size-4 shrink-0 opacity-70" />
              <div class="flex flex-col">
                <span class="text-sm"> {{ command.label }} </span>
                <span class="text-muted-foreground text-xs"> {{ command.description }} </span>
              </div>
              <CommandShortcut>{{ command.kbd.join(' ') }}</CommandShortcut>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
  <component :is="pickerDialog" />
  <component :is="confirmDialog" />
</template>
