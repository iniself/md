<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useVaultStore } from '@/stores/vault'

const vaultStore = useVaultStore()

const open = computed({
  get: () => !!vaultStore.legacyImageMigration,
  set: (value: boolean) => {
    if (!value && vaultStore.legacyImageMigration?.phase !== `running`) {
      if (vaultStore.legacyImageMigration?.phase === `prompt`) {
        vaultStore.deferLegacyImageMigration()
      }
      else {
        vaultStore.closeLegacyImageMigrationDialog()
      }
    }
  },
})

const migration = computed(() => vaultStore.legacyImageMigration)
const percent = computed(() => {
  const state = migration.value
  if (!state || state.total === 0) {
    return 0
  }
  return Math.min(100, Math.round((state.processed / state.total) * 100))
})
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-md" :show-close="migration?.phase !== 'running'">
      <DialogHeader>
        <DialogTitle>
          {{ migration?.phase === 'done' ? '迁移完成' : '发现旧本地图床图片' }}
        </DialogTitle>
        <DialogDescription v-if="migration?.phase === 'prompt'">
          发现 {{ migration.total }} 处旧本地图床图片引用，将复制到仓库 assets/legacy/ 并更新 Markdown 链接。原始图片目录不会被删除。
        </DialogDescription>
        <DialogDescription v-else-if="migration?.phase === 'running'">
          正在迁移旧本地图床图片到当前仓库...
        </DialogDescription>
        <DialogDescription v-else-if="migration?.phase === 'done'">
          成功迁移 {{ migration.total - migration.failed }} 张图片，跳过 {{ migration.failed }} 张。
        </DialogDescription>
      </DialogHeader>

      <div v-if="migration?.phase === 'running' || migration?.phase === 'done'" class="space-y-2">
        <div class="bg-muted h-2 w-full overflow-hidden rounded-full">
          <div
            class="bg-primary h-full rounded-full transition-all"
            :style="{ width: `${percent}%` }"
          />
        </div>
        <div class="text-muted-foreground text-xs">
          {{ migration.processed }} / {{ migration.total }}
        </div>
      </div>

      <DialogFooter v-if="migration?.phase === 'prompt'">
        <Button variant="outline" @click="vaultStore.deferLegacyImageMigration()">
          稍后再说
        </Button>
        <Button @click="vaultStore.startLegacyImageMigration()">
          开始迁移
        </Button>
      </DialogFooter>
      <DialogFooter v-else-if="migration?.phase === 'done'">
        <Button @click="vaultStore.closeLegacyImageMigrationDialog()">
          完成
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
