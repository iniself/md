<script setup lang="ts">
import { FolderOpen, RefreshCw } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import type { Post } from '@/stores'
import { useVaultStore } from '@/stores/vault'
import type { WorkspaceTreeNode } from '@/types/vault'
import FolderTree from './FolderTree.vue'

const props = defineProps<{ open: boolean, post?: Post }>()
const emit = defineEmits([`update:open`])

const { confirm, dialog } = useCustomConfirmDialog()
const vaultStore = useVaultStore()

const expandedPaths = ref<Set<string>>(new Set())
const currentSavePath = ref(``)
const fileNameInput = ref(``)

const dialogVisible = computed({
  get: () => props.open,
  set: value => emit(`update:open`, value),
})

const treeNodes = computed(() => vaultStore.treeNodes)

function collectFolderPaths(nodes: WorkspaceTreeNode[], result: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === `directory`) {
      result.push(node.path)
      collectFolderPaths(node.children ?? [], result)
    }
  }
  return result
}

function collectFilePaths(nodes: WorkspaceTreeNode[], result = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.type === `file`) {
      result.add(node.path)
    }
    else {
      collectFilePaths(node.children ?? [], result)
    }
  }
  return result
}

watch(
  () => props.open,
  (open) => {
    if (!open) {
      return
    }
    currentSavePath.value = ``
    fileNameInput.value = props.post?.filePath ?? `${props.post?.title ?? `未命名`}.md`
    expandedPaths.value = new Set(collectFolderPaths(treeNodes.value))
  },
)

watch(
  () => vaultStore.workspace,
  () => {
    if (props.open) {
      expandedPaths.value = new Set(collectFolderPaths(treeNodes.value))
    }
  },
)

function handleToggleExpand(path: string) {
  if (expandedPaths.value.has(path)) {
    expandedPaths.value.delete(path)
  }
  else {
    expandedPaths.value.add(path)
  }
  expandedPaths.value = new Set(expandedPaths.value)
}

function handleSelectFile(node: WorkspaceTreeNode) {
  const idx = node.path.lastIndexOf(`/`)
  currentSavePath.value = idx === -1 ? `` : node.path.slice(0, idx)
  fileNameInput.value = idx === -1 ? node.path : node.path.slice(idx + 1)
}

function handleSelectFolder(node: WorkspaceTreeNode) {
  currentSavePath.value = node.path
  fileNameInput.value = props.post?.title ?? ``
  expandedPaths.value.add(node.path)
  expandedPaths.value = new Set(expandedPaths.value)
}

const normalizedTarget = computed(() => {
  const raw = [
    currentSavePath.value,
    fileNameInput.value.trim(),
  ].filter(Boolean).join(`/`)
  const cleaned = raw.replace(/\\/g, `/`).replace(/^\/+|\/+$/g, ``)
  if (!cleaned) {
    return ``
  }
  const parts = cleaned.split(`/`).map(part => part.trim()).filter(Boolean)
  if (parts.some(part => part === `.` || part === `..`)) {
    return ``
  }
  const joined = parts.join(`/`)
  return /\.md$/i.test(joined) ? joined : `${joined}.md`
})

const fullSavePath = computed(() => normalizedTarget.value)

async function handleSaveFile() {
  if (!props.post || props.post.isFolder) {
    toast.error(`当前没有可保存的文档`)
    return
  }
  if (!vaultStore.isVaultWorkspace) {
    toast.error(`请先切换到仓库，再将内容保存为本地文件`)
    return
  }
  const target = normalizedTarget.value
  if (!target) {
    toast.error(`无效路径`)
    return
  }
  const existingPaths = collectFilePaths(treeNodes.value)
  const targetExists = existingPaths.has(target)
  const isCurrentFile = props.post.filePath === target
  if (targetExists && !isCurrentFile) {
    const ok = await confirm({
      title: `覆盖文件`,
      description: `要保存的 ${target} 文件已经存在，确定覆盖？`,
      confirmText: `覆盖`,
      cancelText: `取消`,
    })
    if (!ok) {
      return
    }
  }
  const ok = await vaultStore.saveAsCurrentPost(target, {
    overwrite: targetExists || isCurrentFile,
  })
  if (ok) {
    dialogVisible.value = false
  }
}

async function handleRefreshFolder() {
  await vaultStore.refreshCurrent()
  expandedPaths.value = new Set(collectFolderPaths(treeNodes.value))
}
</script>

<template>
  <Dialog v-model:open="dialogVisible">
    <DialogContent
      class="bg-card text-card-foreground h-dvh max-h-dvh w-full flex flex-col rounded-none shadow-xl sm:max-h-[80vh] sm:max-w-2xl sm:rounded-xl"
    >
      <DialogHeader class="space-y-1 flex flex-col items-start">
        <div class="space-x-1 flex items-center">
          <DialogTitle>另存文件</DialogTitle>
          <Button
            title="刷新"
            aria-label="刷新"
            variant="ghost"
            size="icon"
            @click="handleRefreshFolder"
          >
            <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': vaultStore.isBusy }" />
          </Button>
        </div>
        <DialogDescription>
          在当前仓库「{{ vaultStore.currentWorkspaceName }}」内选择保存路径
        </DialogDescription>
      </DialogHeader>

      <div class="custom-scroll space-y-3 folder-container mb-4 flex-1 overflow-y-auto pr-2">
        <div
          v-if="treeNodes.length === 0"
          class="text-muted-foreground flex flex-col items-center justify-center py-10 text-sm"
        >
          <FolderOpen class="mb-2 h-8 w-8 opacity-50" />
          仓库中还没有文件
        </div>
        <FolderTree
          v-else
          :nodes="treeNodes"
          :selected-path="fullSavePath"
          :expanded-paths="expandedPaths"
          @select="handleSelectFile"
          @select-folder="handleSelectFolder"
          @toggle-expand="handleToggleExpand"
        />
      </div>
      <div>
        <Label class="mb-1 block text-sm font-medium">当前路径：{{ fullSavePath || '未填写' }}</Label>
        <Input
          v-model="fileNameInput"
          placeholder="文件名：new-folder/filename.md"
          class="focus:border-gray-400 focus:ring-1 focus:ring-gray-300"
          @keyup.enter="handleSaveFile"
        />
      </div>

      <DialogFooter class="mt-2 flex flex-col gap-2 sm:flex-row">
        <Button variant="outline" class="w-full sm:w-auto" @click="dialogVisible = false">
          取消
        </Button>
        <Button variant="default" size="lg" class="w-full" @click="handleSaveFile">
          保存
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <component :is="dialog" />
</template>

<style scoped>
:root {
  --safe-bottom: env(safe-area-inset-bottom);
}

.folder-container {
  padding-bottom: calc(1rem + var(--safe-bottom));
  background-color: hsl(var(--background));
}

@media (pointer: coarse) {
  .custom-scroll::-webkit-scrollbar {
    width: 3px;
  }
}
.custom-scroll::-webkit-scrollbar {
  width: 6px;
}
.custom-scroll::-webkit-scrollbar-thumb {
  @apply rounded-full bg-gray-400/40 hover:bg-gray-400/60;
  @apply dark:bg-gray-500/40 dark:hover:bg-gray-500/70;
}
.custom-scroll {
  scrollbar-width: thin;
  scrollbar-color: rgb(156 163 175 / 0.4) transparent;
}
.dark .custom-scroll {
  scrollbar-color: rgb(107 114 128 / 0.4) transparent;
}
</style>
