<script setup lang="ts">
import { ChevronRight, Folder, FolderOpen } from 'lucide-vue-next'
import type { VaultFolderNode } from '@/types/vault'

interface Props {
  nodes: VaultFolderNode[]
  selectedPath?: string
  expandedPaths?: Set<string>
  level?: number
}

const props = withDefaults(defineProps<Props>(), {
  level: 0,
  expandedPaths: () => new Set<string>(),
})

const emit = defineEmits<{
  select: [path: string]
  toggleExpand: [path: string]
}>()

function isExpanded(path: string) {
  return props.expandedPaths.has(path)
}

function handleSelect(path: string) {
  emit(`select`, path)
  if (!isExpanded(path)) {
    emit(`toggleExpand`, path)
  }
}
</script>

<template>
  <div>
    <template v-for="node in nodes" :key="node.path">
      <button
        type="button"
        class="w-full flex items-center gap-1 rounded px-2 py-1.5 text-left text-sm transition-colors"
        :class="selectedPath === node.path ? 'bg-primary/10 text-primary font-medium' : 'hover:bg-muted/60'"
        :style="{ paddingLeft: `${level * 16 + 8}px` }"
        @click="handleSelect(node.path)"
      >
        <span
          class="h-4 w-4 flex shrink-0 items-center justify-center"
          :class="node.children.length ? 'opacity-100' : 'opacity-0'"
          @click.stop="node.children.length && emit('toggleExpand', node.path)"
        >
          <ChevronRight
            class="h-4 w-4 transition-transform"
            :class="{ 'rotate-90': isExpanded(node.path) }"
          />
        </span>
        <FolderOpen v-if="isExpanded(node.path)" class="text-muted-foreground h-4 w-4 shrink-0" />
        <Folder v-else class="text-muted-foreground h-4 w-4 shrink-0" />
        <span class="truncate">{{ node.name }}</span>
      </button>

      <FolderPickerTree
        v-if="isExpanded(node.path) && node.children.length"
        :nodes="node.children"
        :selected-path="selectedPath"
        :expanded-paths="expandedPaths"
        :level="level + 1"
        @select="emit('select', $event)"
        @toggle-expand="emit('toggleExpand', $event)"
      />
    </template>
  </div>
</template>
