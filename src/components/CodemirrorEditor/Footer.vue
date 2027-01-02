<script setup lang="ts">
import { BookOpenText, Clock, Columns2, Eye, Monitor, PenLine, Pilcrow, Smartphone, Trash2, TriangleAlert, Type } from 'lucide-vue-next'
import TrashDialog from '@/components/Vault/TrashDialog.vue'
import { ctrlSign, shiftSign } from '@/config'
import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'

const store = useStore()
const vaultStore = useVaultStore()
const { readingTime, viewMode, isMobile, previewDevice } = storeToRefs(store)

const currentPost = computed(() => store.getPostById(store.currentPostId))
const isTrashDialogOpen = ref(false)

function openTrashDialog(e: MouseEvent) {
  const target = e.currentTarget as HTMLElement | null
  target?.blur()
  isTrashDialogOpen.value = true
}

const saveIndicator = computed<{
  kind: `error` | `conflict`
  label: string
  message?: string
} | null>(() => {
  const post = currentPost.value
  if (!post || post.isFolder || vaultStore.isDraftsWorkspace) {
    return null
  }
  if (vaultStore.conflict?.postId === post.id) {
    return { kind: `conflict`, label: `内容冲突` }
  }
  const state = vaultStore.postSaveStates[post.id]
  if (state === `error`) {
    return {
      kind: `error`,
      label: `保存失败，点击重试`,
      message: vaultStore.postSaveErrors[post.id] || `保存失败`,
    }
  }
  return null
})

function retrySave() {
  if (saveIndicator.value?.kind === `error`) {
    void vaultStore.saveCurrentPost()
  }
}

const stats = computed(() => [
  { icon: Pilcrow, value: readingTime.value.words, tooltip: `词数` },
  { icon: Type, value: readingTime.value.chars, tooltip: `字符数` },
  { icon: Clock, value: `${readingTime.value.minutes} 分钟`, tooltip: `预计阅读时间` },
])

// 视图模式选项
const allViewModes = [
  { key: `edit` as const, icon: PenLine, label: `编辑` },
  { key: `split` as const, icon: Columns2, label: `双屏` },
  { key: `preview` as const, icon: Eye, label: `预览` },
]
const viewModes = computed(() =>
  isMobile.value ? allViewModes.filter(m => m.key !== `split`) : allViewModes,
)

function nextViewMode(viewMode: ViewMode) {
  const idx = viewModes.value.findIndex(i => i.key === viewMode)

  const safeIdx = idx === -1 ? 0 : idx
  const next = (safeIdx + 1) % viewModes.value.length
  store.setViewMode(viewModes.value[next].key)
}

function handleKeydown(e: KeyboardEvent) {
  if (
    (e.key.toLowerCase() === 'v' && e.ctrlKey && e.shiftKey)
    || (e.key.toLowerCase() === 'v' && e.metaKey && e.shiftKey)
  ) {
    e.preventDefault()
    nextViewMode(viewMode.value)
  }
}

onMounted(() => {
  document.addEventListener(`keydown`, handleKeydown)
})

// 是否显示设备切换（双屏/预览模式 + 非真实移动端）
const showDeviceToggle = computed(() => viewMode.value !== `edit` && !isMobile.value)
</script>

<template>
  <footer
    class="text-muted-foreground flex select-none items-center overflow-hidden px-3 py-1 text-xs"
  >
    <TooltipProvider :delay-duration="300">
      <!-- 左侧 -->
      <div class="max-w-[60%] min-w-0 flex shrink-0 items-center gap-2 overflow-hidden sm:gap-3">
        <div class="tabular-nums min-w-0 flex items-center gap-1">
          <BookOpenText class="size-3 shrink-0 opacity-60" />
          <span class="truncate">
            {{ currentPost?.title }}
          </span>
        </div>
        <Tooltip v-if="saveIndicator">
          <TooltipTrigger as-child>
            <button
              v-if="saveIndicator.kind === 'error'"
              type="button"
              class="text-destructive flex shrink-0 cursor-pointer items-center gap-1 hover:underline"
              :title="saveIndicator.message"
              @click="retrySave"
            >
              <TriangleAlert class="size-3" />
              <span>{{ saveIndicator.label }}</span>
            </button>
            <span
              v-else
              class="flex shrink-0 items-center gap-1 whitespace-nowrap text-amber-600 dark:text-amber-400"
            >
              <span class="h-1.5 w-1.5 rounded-full bg-amber-500" />
              <span class="hidden sm:inline">{{ saveIndicator.label }}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" :side-offset="6" class="text-muted-foreground text-xs">
            <span>{{ saveIndicator.message || saveIndicator.label }}</span>
          </TooltipContent>
        </Tooltip>
      </div>

      <!-- 右侧：统计信息 -->
      <div class="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
        <!-- 视图模式切换 -->
        <div class="border-border/60 flex items-center border rounded-md p-0.5">
          <Tooltip v-for="mode in viewModes" :key="mode.key">
            <TooltipTrigger as-child>
              <button
                :aria-label="mode.label"
                class="flex cursor-pointer items-center rounded-sm px-1.5 py-0.5 transition-all duration-200"
                :class="viewMode === mode.key
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'"
                @click="store.setViewMode(mode.key)"
              >
                <component :is="mode.icon" class="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" :side-offset="6" class="text-muted-foreground text-xs">
              <div class="mx-auto mb-3 w-full text-center">
                {{ mode.label }}模式
              </div>
              <div class="flex items-center gap-1 text-xs text-gray-500">
                <kbd
                  v-for="key in [ctrlSign, shiftSign, 'V']"
                  :key="key"
                  class="border rounded bg-gray-50 px-1.5 py-0.5 text-[10px] font-mono shadow-sm"
                >
                  {{ key }}
                </kbd>
              </div>
            </TooltipContent>
          </Tooltip>
        </div>

        <!-- 设备切换（双屏/预览下可用，真实移动端隐藏） -->
        <Tooltip v-if="!isMobile">
          <TooltipTrigger as-child>
            <button
              :aria-label="previewDevice === 'mobile' ? '移动端预览' : '桌面端预览'"
              class="flex cursor-pointer items-center rounded-sm px-1.5 py-0.5 transition-all duration-200"
              :class="showDeviceToggle
                ? 'text-muted-foreground hover:bg-accent hover:text-foreground opacity-100'
                : 'pointer-events-none opacity-0'"
              @click="store.togglePreviewDevice()"
            >
              <Monitor v-if="previewDevice === 'desktop'" class="size-3" />
              <Smartphone v-else class="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" :side-offset="6" class="text-muted-foreground text-xs">
            <p>{{ previewDevice === 'mobile' ? '移动端预览' : '桌面端预览' }}</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip v-if="!isTrashDialogOpen">
          <TooltipTrigger as-child>
            <button
              type="button"
              aria-label="回收站"
              class="text-muted-foreground hover:bg-accent hover:text-foreground flex cursor-pointer items-center rounded-sm px-1.5 py-0.5 transition-all duration-200"
              @click="openTrashDialog"
            >
              <Trash2 class="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" :side-offset="6" class="text-muted-foreground text-xs">
            <p>回收站</p>
          </TooltipContent>
        </Tooltip>
        <button
          v-else
          type="button"
          aria-label="回收站"
          class="text-muted-foreground hover:bg-accent hover:text-foreground flex cursor-pointer items-center rounded-sm px-1.5 py-0.5 transition-all duration-200"
          @click="isTrashDialogOpen = true"
        >
          <Trash2 class="size-3" />
        </button>

        <span class="text-border hidden sm:block">·</span>

        <!-- 统计项（小屏隐藏） -->
        <Tooltip v-for="stat in stats" :key="stat.tooltip">
          <TooltipTrigger as-child>
            <span class="tabular-nums hidden cursor-default items-center gap-1 sm:flex">
              <component :is="stat.icon" class="size-3 opacity-60" />
              {{ stat.value }}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" :side-offset="6" class="text-muted-foreground text-xs">
            <p>{{ stat.tooltip }}</p>
          </TooltipContent>
        </Tooltip>
        <span class="text-border hidden sm:block">·</span>
      </div>
    </TooltipProvider>
  </footer>
  <TrashDialog v-model:open="isTrashDialogOpen" />
</template>
