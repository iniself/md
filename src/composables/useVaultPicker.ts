import { toast } from 'vue-sonner'
import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import { useVaultStore } from '@/stores/vault'

export function useVaultPicker() {
  const vaultStore = useVaultStore()
  const { confirm, dialog } = useCustomConfirmDialog()

  async function pickVault(mode: 'create' | 'open') {
    if (vaultStore.isBusy) {
      return
    }
    const picked = await vaultStore.pickVaultDirectory()
    if (!picked) {
      return
    }
    if (mode === `open` && !picked.meta) {
      const ok = await confirm({
        title: `不是 Docs+ 仓库`,
        description: `「${picked.handle.name}」中没有 .docsplus/vault.json，不是已有仓库。是否将它初始化为新仓库并打开？`,
        confirmText: `创建并打开`,
        cancelText: `取消`,
      })
      if (!ok) {
        return
      }
    }
    else if (mode === `create` && picked.meta) {
      toast.info(`「${picked.handle.name}」已是仓库，将直接打开`)
    }
    else if (!picked.meta) {
      const ok = await confirm({
        title: `创建仓库`,
        description: `将在「${picked.handle.name}」中创建 .docsplus/vault.json 作为仓库元数据，是否继续？`,
        confirmText: `创建`,
        cancelText: `取消`,
      })
      if (!ok) {
        return
      }
    }
    await vaultStore.addPickedVault(picked.handle)
  }

  return {
    pickVault,
    dialog,
  }
}
