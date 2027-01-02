<script setup lang="ts">
import { RotateCcw, Trash2 } from 'lucide-vue-next'
import { useCustomConfirmDialog } from '@/composables/useCustomConfirmDialog'
import { useVaultStore } from '@/stores/vault'
import type { TrashEntryView } from '@/types/vault'

const open = defineModel<boolean>('open', { default: false })
const vaultStore = useVaultStore()
const { confirm, dialog: confirmDialog } = useCustomConfirmDialog()

const entries = ref<TrashEntryView[]>([])
const loading = ref(false)
const busy = ref(false)
const typeFilter = ref<`all` | `document` | `asset`>(`all`)

const documentCount = computed(() => entries.value.filter(entry => entry.kind !== `asset`).length)
const assetCount = computed(() => entries.value.filter(entry => entry.kind === `asset`).length)
const filteredEntries = computed(() => {
  if (typeFilter.value === `document`) {
    return entries.value.filter(entry => entry.kind !== `asset`)
  }
  if (typeFilter.value === `asset`) {
    return entries.value.filter(entry => entry.kind === `asset`)
  }
  return entries.value
})

async function refresh() {
  loading.value = true
  try {
    entries.value = await vaultStore.listTrashEntries()
  }
  catch (error) {
    console.error(`Failed to load trash entries:`, error)
    toast.error(`加载回收站失败`)
  }
  finally {
    loading.value = false
  }
}

watch(open, (value) => {
  if (value) {
    void refresh()
  }
})

function formatTime(timestamp: number) {
  return new Date(timestamp).toLocaleString(`zh-CN`)
}

function getKindLabel(entry: TrashEntryView) {
  if (entry.source === `drafts`) {
    if (entry.kind === `asset`) {
      return `草稿附件`
    }
    return entry.kind === `folder` ? `草稿文件夹` : `草稿`
  }
  if (entry.kind === `asset`) {
    return `附件`
  }
  return entry.kind === `folder` ? `文件夹` : `文档`
}

async function restoreEntry(id: string) {
  busy.value = true
  try {
    await vaultStore.restoreTrashEntry(id)
    await refresh()
  }
  finally {
    busy.value = false
  }
}

async function removeEntry(id: string) {
  const ok = await confirm({
    title: `永久删除`,
    description: `此操作不可恢复，确定要永久删除吗？`,
    confirmText: `永久删除`,
  })
  if (!ok) {
    return
  }
  busy.value = true
  try {
    await vaultStore.permanentlyDeleteTrashEntry(id)
    await refresh()
  }
  finally {
    busy.value = false
  }
}

async function clearAll() {
  const ok = await confirm({
    title: `清空回收站`,
    description: `此操作将永久删除回收站内所有内容，且不可恢复，是否继续？`,
    confirmText: `清空`,
  })
  if (!ok) {
    return
  }
  busy.value = true
  try {
    await vaultStore.emptyTrash()
    await refresh()
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>回收站</DialogTitle>
        <DialogDescription>
          删除的内容会保留 90 天，过期后自动永久删除
        </DialogDescription>
      </DialogHeader>
      <div class="flex items-center gap-1.5">
        <button
          v-for="option in [
            { key: 'all' as const, label: `全部`, count: entries.length },
            { key: 'document' as const, label: `文档`, count: documentCount },
            { key: 'asset' as const, label: `附件`, count: assetCount },
          ]"
          :key="option.key"
          type="button"
          class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors"
          :class="typeFilter === option.key
            ? 'bg-primary text-primary-foreground'
            : 'text-muted-foreground hover:bg-accent hover:text-foreground'"
          @click="typeFilter = option.key"
        >
          <span>{{ option.label }}</span>
          <span class="opacity-70">{{ option.count }}</span>
        </button>
      </div>
      <div class="max-h-[50vh] min-h-24 overflow-y-auto">
        <div v-if="loading" class="text-muted-foreground py-8 text-center text-sm">
          加载中...
        </div>
        <div v-else-if="entries.length === 0" class="text-muted-foreground py-8 text-center text-sm">
          回收站是空的
        </div>
        <div v-else-if="filteredEntries.length === 0" class="text-muted-foreground py-8 text-center text-sm">
          暂无{{ typeFilter === `asset` ? `附件` : `文档` }}
        </div>
        <div v-else class="space-y-2">
          <div
            v-for="entry in filteredEntries"
            :key="entry.id"
            class="flex items-center gap-2 border rounded p-2"
          >
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium">
                {{ entry.name }}
              </div>
              <div class="text-muted-foreground truncate text-xs" :title="entry.originalPath">
                {{ getKindLabel(entry) }} · {{ entry.originalPath }} · {{ formatTime(entry.deletedAt) }}
              </div>
            </div>
            <Button size="xs" variant="outline" :disabled="busy" @click="restoreEntry(entry.id)">
              <RotateCcw class="mr-1 size-3.5" />恢复
            </Button>
            <Button
              size="xs"
              variant="destructive"
              class="dark:bg-red-600 dark:hover:bg-red-500"
              :disabled="busy"
              @click="removeEntry(entry.id)"
            >
              <Trash2 class="mr-1 size-3.5" />删除
            </Button>
          </div>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="open = false">
          关闭
        </Button>
        <Button
          variant="destructive"
          class="dark:bg-red-600 dark:hover:bg-red-500"
          :disabled="busy || entries.length === 0"
          @click="clearAll"
        >
          清空回收站
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <component :is="confirmDialog" />
</template>
