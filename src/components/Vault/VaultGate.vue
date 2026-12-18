<script setup lang="ts">
import {
  AlertTriangle,
  FileText,
  FolderOpen,
  FolderPlus,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-vue-next'
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import { useVaultPicker } from '@/composables/useVaultPicker'
import { useVaultStore } from '@/stores/vault'
import type { VaultSummary } from '@/types/vault'

const vaultStore = useVaultStore()
const { pickVault, dialog: pickerDialog } = useVaultPicker()
const { confirm, dialog: confirmDialog } = useCustomConfirmDialog()

const showError = computed(() => vaultStore.gateError)
const vaults = computed(() => vaultStore.vaults)
const pendingVault = computed(() => vaultStore.pendingVault)

async function handleSwitch(vault: VaultSummary) {
  if (vault.status === `missing`) {
    await vaultStore.relinkVault(vault.id)
    return
  }
  await vaultStore.switchToVault(vault.id)
}

async function handleRemove(vault: VaultSummary) {
  const ok = await confirm({
    title: `移除仓库`,
    description: `仅从 Docs+ 的仓库列表中移除「${vault.name}」，不会删除磁盘上的任何文件。`,
    confirmText: `移除`,
    cancelText: `取消`,
  })
  if (!ok) {
    return
  }
  await vaultStore.removeVault(vault.id)
}

function statusLabel(status: VaultSummary['status']) {
  switch (status) {
    case `ready`:
      return `可访问`
    case `needs-permission`:
      return `需要授权`
    case `missing`:
      return `文件夹不存在`
    default:
      return `异常`
  }
}
</script>

<template>
  <div class="bg-background text-foreground h-dvh w-full flex items-center justify-center overflow-auto p-4">
    <div v-if="vaultStore.gate === 'loading'" class="flex flex-col items-center gap-3">
      <Loader2 class="animate-spin text-primary h-8 w-8" />
      <p class="text-muted-foreground text-sm">
        正在准备仓库...
      </p>
    </div>

    <div v-else class="max-w-2xl w-full border rounded-xl p-6 shadow-sm">
      <div class="mb-5 flex items-start justify-between gap-4">
        <div>
          <h1 class="text-xl font-semibold">
            <template v-if="vaultStore.gate === 'needs-permission'">
              恢复仓库访问
            </template>
            <template v-else>
              Docs<sup style="color:red">+</sup> 仓库
            </template>
          </h1>
          <p class="text-muted-foreground mt-1 text-sm">
            <template v-if="vaultStore.gate === 'needs-permission'">
              浏览器需要你确认一次文件夹授权才能继续访问该仓库。
            </template>
            <template v-else>
              仓库对应本地文件夹，仓库内的文档都是真实的 Markdown 文件。草稿区则只保存在浏览器中。
            </template>
          </p>
        </div>
      </div>

      <div
        v-if="showError"
        class="bg-destructive/5 border-destructive/40 text-destructive mb-4 flex items-start gap-2 border rounded-md p-3 text-sm"
      >
        <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0" />
        <span>{{ showError }}</span>
      </div>

      <div v-if="vaultStore.gate === 'needs-permission'" class="space-y-4">
        <div class="bg-muted/40 flex items-center gap-3 border rounded-lg p-4">
          <FolderOpen class="h-5 w-5 shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="truncate font-medium">
              {{ pendingVault?.name || '上次打开的仓库' }}
            </div>
            <div class="text-muted-foreground text-xs">
              点击下方按钮后浏览器会请求该文件夹的读写权限
            </div>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button :disabled="vaultStore.isBusy" @click="vaultStore.unlockPendingVault()">
            <Loader2 v-if="vaultStore.isBusy" class="animate-spin mr-5 h-4 w-4" />
            继续访问
          </Button>
          <Button variant="outline" :disabled="vaultStore.isBusy" @click="vaultStore.gate = 'chooser'">
            选择其他仓库
          </Button>
          <Button variant="ghost" :disabled="vaultStore.isBusy" @click="vaultStore.enterDrafts()">
            进入草稿区
          </Button>
        </div>
      </div>

      <div v-else class="space-y-5">
        <div v-if="vaults.length" class="space-y-2">
          <div class="text-muted-foreground uppercase text-xs font-medium">
            已有仓库
          </div>
          <div class="space-y-2">
            <div
              v-for="vault in vaults"
              :key="vault.id"
              class="hover:bg-muted/40 flex items-center gap-3 border rounded-lg p-3 transition-colors"
            >
              <FolderOpen class="h-5 w-5 shrink-0" />
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium">
                  {{ vault.name }}
                </div>
                <div class="text-muted-foreground text-xs">
                  {{ statusLabel(vault.status) }}
                </div>
              </div>
              <Button
                v-if="vault.status === 'missing'"
                size="sm"
                variant="outline"
                :disabled="vaultStore.isBusy"
                @click="vaultStore.relinkVault(vault.id)"
              >
                <RefreshCw class="mr-1 h-3 w-3" />
                重新关联
              </Button>
              <Button
                v-else
                size="sm"
                variant="outline"
                :disabled="vaultStore.isBusy"
                @click="handleSwitch(vault)"
              >
                {{ vault.status === 'needs-permission' ? '授权并打开' : '打开' }}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                class="h-8 w-8 shrink-0"
                :disabled="vaultStore.isBusy"
                title="从列表移除"
                @click="handleRemove(vault)"
              >
                <Trash2 class="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap gap-2">
          <Button :disabled="vaultStore.isBusy || !vaultStore.isFileSystemAPISupported" @click="pickVault('create')">
            <FolderPlus class="mr-2 h-4 w-4" />
            选择文件夹创建仓库
          </Button>
          <Button variant="outline" :disabled="vaultStore.isBusy || !vaultStore.isFileSystemAPISupported" @click="pickVault('open')">
            <FolderOpen class="mr-2 h-4 w-4" />
            打开已有仓库
          </Button>
          <Button variant="ghost" :disabled="vaultStore.isBusy" @click="vaultStore.enterDrafts()">
            <FileText class="mr-2 h-4 w-4" />
            进入草稿区
            <span v-if="vaultStore.draftCount > 0" class="text-muted-foreground ml-1 text-xs">
              ({{ vaultStore.draftCount }})
            </span>
          </Button>
        </div>

        <p class="text-muted-foreground text-xs leading-relaxed">
          创建仓库会写入 <code>.docsplus/vault.json</code> 元数据文件；打开已有仓库需要文件夹中已存在该文件；移除仓库仅从 Docs+ 仓库列表中移除，不会删除本地文件。
          <template v-if="!vaultStore.isFileSystemAPISupported">
            当前浏览器不支持 File System Access API，请使用 Chrome、Edge 或 Opera 桌面版访问本地仓库。
          </template>
        </p>
      </div>
    </div>
  </div>
  <component :is="pickerDialog" />
  <component :is="confirmDialog" />
</template>
