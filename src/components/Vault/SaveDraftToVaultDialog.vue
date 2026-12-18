<script setup lang="ts">
import { FolderOpen, Loader2, RefreshCw } from 'lucide-vue-next'
import { computed, ref, watch } from 'vue'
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
import { Label } from '@/components/ui/label'
import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'
import type { VaultFolderNode, VaultSummary } from '@/types/vault'
import FolderPickerTree from './FolderPickerTree.vue'

const store = useStore()
const vaultStore = useVaultStore()

const selectedVaultId = ref(``)
const selectedFolderPath = ref(``)
const folderTree = ref<VaultFolderNode[]>([])
const expandedPaths = ref<Set<string>>(new Set())
const loadingTree = ref(false)
const treeLoaded = ref(false)
const treeError = ref(``)
let treeRequestId = 0

const dialogOpen = computed({
  get: () => vaultStore.saveDraftDialogOpen,
  set: (open: boolean) => {
    vaultStore.saveDraftDialogOpen = open
    if (!open) {
      vaultStore.saveDraftDialogDraftId = null
    }
  },
})

const draftPost = computed(() => {
  const id = vaultStore.saveDraftDialogDraftId
  return id ? store.getPostById(id) : undefined
})

const selectedVault = computed(() => {
  return vaultStore.vaults.find(vault => vault.id === selectedVaultId.value) ?? null
})

function collectFolderPaths(nodes: VaultFolderNode[], result: string[] = []): string[] {
  for (const node of nodes) {
    result.push(node.path)
    collectFolderPaths(node.children, result)
  }
  return result
}

function folderExists(nodes: VaultFolderNode[], path: string): boolean {
  return nodes.some(node => node.path === path || folderExists(node.children, path))
}

function pickDefaultVaultId() {
  const vaults = vaultStore.vaults
  return vaults.find(vault => vault.status === `ready`)?.id
    ?? vaults.find(vault => vault.status === `needs-permission`)?.id
    ?? vaults[0]?.id
    ?? ``
}

function applyDefaultSelection() {
  const draftId = vaultStore.saveDraftDialogDraftId
  const suggested = draftId ? vaultStore.getDraftSuggestedFolderPath(draftId) : ``
  selectedFolderPath.value = suggested && folderExists(folderTree.value, suggested)
    ? suggested
    : ``
}

async function loadTreeForVault(requestPermission = false, resetSelection = true) {
  const vaultId = selectedVaultId.value
  if (!vaultId) {
    folderTree.value = []
    treeLoaded.value = false
    return
  }
  const requestId = ++treeRequestId
  loadingTree.value = true
  treeError.value = ``
  try {
    const result = await vaultStore.getVaultFolderTree(vaultId, { requestPermission })
    if (requestId !== treeRequestId) {
      return
    }
    if (!result.ok) {
      folderTree.value = []
      treeLoaded.value = false
      if (result.status === `missing`) {
        treeError.value = `目标仓库文件夹不存在或已被移动`
      }
      else if (result.status === `error`) {
        treeError.value = `读取仓库目录失败`
      }
      else {
        treeError.value = ``
      }
      return
    }
    folderTree.value = result.tree
    treeLoaded.value = true
    expandedPaths.value = new Set(collectFolderPaths(result.tree))
    if (resetSelection || (selectedFolderPath.value && !folderExists(result.tree, selectedFolderPath.value))) {
      applyDefaultSelection()
    }
  }
  catch (error) {
    if (requestId !== treeRequestId) {
      return
    }
    console.error(`Failed to load vault folder tree:`, error)
    folderTree.value = []
    treeLoaded.value = false
    treeError.value = `读取仓库目录失败`
  }
  finally {
    if (requestId === treeRequestId) {
      loadingTree.value = false
    }
  }
}

watch(
  () => vaultStore.saveDraftDialogOpen,
  async (open) => {
    if (!open) {
      treeRequestId++
      folderTree.value = []
      expandedPaths.value = new Set()
      selectedFolderPath.value = ``
      loadingTree.value = false
      treeLoaded.value = false
      treeError.value = ``
      return
    }
    folderTree.value = []
    expandedPaths.value = new Set()
    selectedFolderPath.value = ``
    treeLoaded.value = false
    treeError.value = ``
    if (!vaultStore.vaults.some(vault => vault.id === selectedVaultId.value)) {
      selectedVaultId.value = pickDefaultVaultId()
    }
    else {
      await loadTreeForVault(false, true)
    }
  },
)

watch(selectedVaultId, async (newId, oldId) => {
  if (newId === oldId || !vaultStore.saveDraftDialogOpen) {
    return
  }
  folderTree.value = []
  expandedPaths.value = new Set()
  selectedFolderPath.value = ``
  treeLoaded.value = false
  treeError.value = ``
  await loadTreeForVault(false, true)
})

function handleSelectVault(vault: VaultSummary) {
  if (vault.status === `missing` || vault.status === `error`) {
    return
  }
  selectedVaultId.value = vault.id
}

function toggleExpand(path: string) {
  const next = new Set(expandedPaths.value)
  if (next.has(path)) {
    next.delete(path)
  }
  else {
    next.add(path)
  }
  expandedPaths.value = next
}

function handleRefreshTree() {
  void loadTreeForVault(false, false)
}

function handleAuthorizeTree() {
  void loadTreeForVault(true, true)
}

function statusText(status: string) {
  if (status === `needs-permission`) {
    return `需要授权`
  }
  if (status === `missing`) {
    return `文件夹已丢失`
  }
  if (status === `error`) {
    return `暂时无法访问`
  }
  return ``
}

async function handleSave() {
  if (!draftPost.value) {
    toast.error(`草稿不存在或已被移除`)
    return
  }
  if (!selectedVaultId.value) {
    toast.error(`请选择目标仓库`)
    return
  }
  await vaultStore.saveDraftToVault(draftPost.value.id, selectedVaultId.value, selectedFolderPath.value)
}
</script>

<template>
  <Dialog v-model:open="dialogOpen">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>保存草稿到仓库</DialogTitle>
        <DialogDescription>
          <template v-if="draftPost">
            将把草稿「{{ draftPost.title }}」保存为仓库中的 Markdown 文件，并从草稿区移除。
          </template>
          <template v-else>
            选择一个仓库保存当前草稿
          </template>
        </DialogDescription>
      </DialogHeader>

      <div v-if="vaultStore.vaults.length === 0" class="text-muted-foreground py-4 text-sm">
        还没有可用仓库，请先在顶部仓库菜单中创建或打开一个仓库。
      </div>

      <div v-else class="space-y-4">
        <div class="space-y-2">
          <Label class="text-sm font-medium">目标仓库</Label>
          <div class="space-y-1.5">
            <button
              v-for="vault in vaultStore.vaults"
              :key="vault.id"
              type="button"
              class="w-full flex items-center gap-2 border rounded-md px-3 py-2 text-left text-sm transition-colors"
              :class="[
                selectedVaultId === vault.id ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
                vault.status === 'missing' || vault.status === 'error' ? 'opacity-50 cursor-not-allowed' : '',
              ]"
              :disabled="vault.status === 'missing' || vault.status === 'error'"
              @click="handleSelectVault(vault)"
            >
              <span
                class="h-3.5 w-3.5 flex shrink-0 items-center justify-center border rounded-full"
                :class="selectedVaultId === vault.id ? 'border-primary' : 'border-muted-foreground/40'"
              >
                <span v-if="selectedVaultId === vault.id" class="bg-primary h-2 w-2 rounded-full" />
              </span>
              <span class="flex-1 truncate">{{ vault.name }}</span>
              <span
                v-if="vault.status !== 'ready'"
                class="text-muted-foreground text-xs"
              >
                {{ statusText(vault.status) }}
              </span>
            </button>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="flex items-center justify-between">
            <Label class="text-sm font-medium">目标文件夹</Label>
            <Button
              title="刷新目录"
              aria-label="刷新目录"
              variant="ghost"
              size="icon"
              class="h-7 w-7"
              :disabled="loadingTree || !selectedVaultId"
              @click="handleRefreshTree"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': loadingTree }" />
            </Button>
          </div>

          <div class="max-h-56 min-h-28 overflow-y-auto border rounded-md p-1">
            <div v-if="loadingTree" class="text-muted-foreground flex items-center justify-center gap-2 py-8 text-xs">
              <Loader2 class="animate-spin h-4 w-4" />
              正在读取仓库目录...
            </div>

            <div v-else-if="treeError" class="text-muted-foreground flex flex-col items-center gap-2 px-3 py-7 text-center text-xs">
              <span>{{ treeError }}</span>
              <Button size="sm" variant="outline" @click="handleRefreshTree">
                重试
              </Button>
            </div>

            <div
              v-else-if="selectedVault?.status === 'needs-permission' && !treeLoaded"
              class="flex flex-col items-center gap-2 px-3 py-4 text-center"
            >
              <p class="text-muted-foreground text-xs">
                需要授权后才能浏览该仓库的文件夹；不授权也可以直接保存到仓库根目录。
              </p>
              <Button size="sm" variant="outline" :disabled="vaultStore.isBusy" @click="handleAuthorizeTree">
                授权并加载目录
              </Button>
            </div>

            <template v-else>
              <button
                type="button"
                class="w-full flex items-center gap-1 rounded px-2 py-1.5 text-left text-sm transition-colors"
                :class="selectedFolderPath === '' ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-muted/60'"
                @click="selectedFolderPath = ''"
              >
                <span class="h-4 w-4 shrink-0" />
                <FolderOpen class="text-muted-foreground h-4 w-4 shrink-0" />
                <span>仓库根目录</span>
              </button>
              <div
                v-if="folderTree.length"
                class="border-border ml-4 border-l pl-1"
              >
                <FolderPickerTree
                  :nodes="folderTree"
                  :selected-path="selectedFolderPath"
                  :expanded-paths="expandedPaths"
                  @select="selectedFolderPath = $event"
                  @toggle-expand="toggleExpand"
                />
              </div>
              <div v-else-if="treeLoaded" class="text-muted-foreground px-2 py-3 text-xs">
                仓库里还没有子文件夹
              </div>
            </template>
          </div>

          <div class="text-muted-foreground text-xs">
            保存位置：<span class="text-foreground font-medium">{{ selectedFolderPath || '仓库根目录' }}</span>
          </div>
          <p class="text-muted-foreground text-xs">
            文件名与已有文件重名时会自动追加后缀。
          </p>
        </div>
      </div>

      <DialogFooter class="mt-2">
        <Button variant="outline" @click="dialogOpen = false">
          取消
        </Button>
        <Button
          :disabled="vaultStore.isBusy || vaultStore.vaults.length === 0 || !draftPost"
          @click="handleSave"
        >
          保存并打开
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
