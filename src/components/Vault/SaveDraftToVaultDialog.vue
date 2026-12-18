<script setup lang="ts">
import { computed, watch } from 'vue'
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
import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'

const store = useStore()
const vaultStore = useVaultStore()

const selectedVaultId = ref(``)
const folderPath = ref(``)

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

watch(
  () => vaultStore.saveDraftDialogOpen,
  (open) => {
    if (!open) {
      return
    }
    if (!vaultStore.vaults.some(vault => vault.id === selectedVaultId.value)) {
      selectedVaultId.value = vaultStore.vaults.find(vault => vault.status !== `missing` && vault.status !== `error`)?.id
        ?? vaultStore.vaults[0]?.id
        ?? ``
    }
    const draftId = vaultStore.saveDraftDialogDraftId
    folderPath.value = draftId ? vaultStore.getDraftSuggestedFolderPath(draftId) : ``
  },
)

function statusText(status: string) {
  if (status === `needs-permission`) {
    return `点击保存时授权`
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
  await vaultStore.saveDraftToVault(draftPost.value.id, selectedVaultId.value, folderPath.value)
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
              @click="selectedVaultId = vault.id"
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
          <Label class="text-sm font-medium">目标目录（可选）</Label>
          <Input
            v-model="folderPath"
            placeholder="留空保存到仓库根目录，例如：笔记/项目"
            @keyup.enter="handleSave"
          />
          <p class="text-muted-foreground text-xs">
            子目录不存在时会自动创建；文件名与已有文件重名时会自动追加后缀。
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
