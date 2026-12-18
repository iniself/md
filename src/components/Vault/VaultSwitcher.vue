<script setup lang="ts">
import {
  Check,
  FileText,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Loader2,
  RefreshCw,
  Settings,
  Trash2,
} from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import {
  MenubarContent,
  MenubarItem,
  MenubarLabel,
  MenubarMenu,
  MenubarSeparator,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from '@/components/ui/menubar'
import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import { useVaultPicker } from '@/composables/useVaultPicker'
import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'
import type { VaultSummary } from '@/types/vault'

const store = useStore()
const vaultStore = useVaultStore()
const { pickVault, dialog: pickerDialog } = useVaultPicker()
const { confirm, dialog: confirmDialog } = useCustomConfirmDialog()

const canUseVault = computed(() => {
  return vaultStore.isFileSystemAPISupported && !store.isElectron && !store.isTauri
})

async function handleSwitch(vault: VaultSummary) {
  if (vault.status === `missing`) {
    const ok = await vaultStore.relinkVault(vault.id)
    if (ok && !(vaultStore.workspace.kind === `vault` && vaultStore.workspace.vaultId === vault.id)) {
      await vaultStore.switchToVault(vault.id)
    }
    return
  }
  if (vaultStore.workspace.kind === `vault` && vaultStore.workspace.vaultId === vault.id) {
    return
  }
  const ok = await vaultStore.switchToVault(vault.id)
  if (!ok) {
    toast.error(`无法打开仓库「${vault.name}」`)
  }
}

async function handleRemoveVault(vault: VaultSummary) {
  const ok = await confirm({
    title: `移除仓库`,
    description: `仅从 Docs+ 的仓库列表中移除「${vault.name}」，不会删除磁盘上的任何文件。`,
    confirmText: `移除`,
    cancelText: `取消`,
  })
  if (ok) {
    await vaultStore.removeVault(vault.id)
  }
}
</script>

<template>
  <MenubarMenu v-if="canUseVault">
    <MenubarTrigger class="gap-1.5">
      <FolderKanban v-if="vaultStore.isVaultWorkspace" class="h-4 w-4" />
      <FileText v-else class="h-4 w-4" />
      <span class="max-w-36 truncate">{{ vaultStore.currentWorkspaceName }}</span>
    </MenubarTrigger>
    <MenubarContent align="start" class="min-w-64">
      <MenubarLabel class="text-muted-foreground text-xs">
        工作区
      </MenubarLabel>
      <MenubarItem
        :disabled="vaultStore.isBusy"
        @click="vaultStore.enterDrafts()"
      >
        <FileText class="mr-2 h-4 w-4" />
        <span class="flex-1">草稿区</span>
        <span v-if="vaultStore.draftCount > 0" class="text-muted-foreground text-xs">
          {{ vaultStore.draftCount }}
        </span>
        <Check v-if="vaultStore.isDraftsWorkspace" class="ml-2 h-4 w-4" />
      </MenubarItem>
      <MenubarSeparator />
      <MenubarLabel class="text-muted-foreground text-xs">
        仓库
      </MenubarLabel>
      <MenubarItem
        v-for="vault in vaultStore.vaults"
        :key="vault.id"
        :disabled="vaultStore.isBusy"
        @click="handleSwitch(vault)"
      >
        <Folder class="mr-2 h-4 w-4" />
        <span class="flex-1 truncate">{{ vault.name }}</span>
        <span
          v-if="vault.status !== 'ready'"
          class="text-muted-foreground ml-2 text-xs"
        >
          {{ vault.status === 'needs-permission' ? '需授权' : vault.status === 'missing' ? '已丢失' : '异常' }}
        </span>
        <Check
          v-if="vaultStore.workspace.kind === 'vault' && vaultStore.workspace.vaultId === vault.id"
          class="ml-2 h-4 w-4"
        />
      </MenubarItem>
      <div v-if="vaultStore.vaults.length === 0" class="text-muted-foreground px-2 py-1.5 text-xs">
        还没有仓库
      </div>
      <MenubarSeparator />
      <MenubarItem :disabled="vaultStore.isBusy" @click="pickVault('create')">
        <FolderPlus class="mr-2 h-4 w-4" />
        新建仓库
      </MenubarItem>
      <MenubarItem :disabled="vaultStore.isBusy" @click="pickVault('open')">
        <FolderOpen class="mr-2 h-4 w-4" />
        打开已有仓库
      </MenubarItem>
      <MenubarSeparator />
      <MenubarItem :disabled="vaultStore.isBusy" @click="vaultStore.refreshCurrent()">
        <Loader2 v-if="vaultStore.isBusy" class="animate-spin mr-2 h-4 w-4" />
        <RefreshCw v-else class="mr-2 h-4 w-4" />
        刷新当前工作区
      </MenubarItem>
      <MenubarSub v-if="vaultStore.vaults.length > 0">
        <MenubarSubTrigger>
          <Settings class="mr-2 h-4 w-4" />
          管理仓库
        </MenubarSubTrigger>
        <MenubarSubContent class="min-w-56">
          <MenubarItem
            v-for="vault in vaultStore.vaults"
            :key="vault.id"
            :disabled="vaultStore.isBusy"
            @click="handleRemoveVault(vault)"
          >
            <Trash2 class="mr-2 h-4 w-4" />
            <span class="truncate">移除 {{ vault.name }}</span>
          </MenubarItem>
        </MenubarSubContent>
      </MenubarSub>
    </MenubarContent>
  </MenubarMenu>
  <component :is="pickerDialog" />
  <component :is="confirmDialog" />
</template>
