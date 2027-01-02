<script setup lang="ts">
import {
  ChevronRight,
  Edit3,
  Ellipsis,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  Info,
  Paperclip,
  PlusSquare,
  Save,
  Trash2,
} from 'lucide-vue-next'
import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'

interface TreeNode {
  id: string
  title: string
  content: string
  path: string
  history: {
    datetime: string
    content: string
  }[]
  createDatetime: Date
  updateDatetime: Date
  parentId?: string | null
  collapsed?: boolean
  isFolder?: boolean
  vaultId?: string | null
  filePath?: string | null
}

const props = defineProps<{
  // Parent node id, null means root level
  parentId: string | null
  // Sorted nodes
  sortedPosts: TreeNode[]
  startRenamePost: (id: string) => void
  openHistoryDialog: (id: string) => void
  openDetailDialog: (post: TreeNode) => void
  startDelPost: (id: string) => void
  dropTargetId: string | null
  setDropTargetId: (id: string | null) => void
  dragSourceId: string | null
  setDragSourceId: (id: string | null) => void
  handleDrop: (targetId: string | null) => void
  handleDragEnd: () => void
  openAddDialog: (parentId: string | null, mode: 'file' | 'folder') => void
}>()

const emit = defineEmits<{
  selectPost: [postId: string]
}>()

const store = useStore()
const vaultStore = useVaultStore()

function handleDragStart(id: string, e: DragEvent) {
  props.setDragSourceId(id)
  e.dataTransfer?.setData(`text/plain`, id)
  e.dataTransfer!.effectAllowed = `move`
}

function togglePostExpanded(postId: string) {
  const targetPost = store.posts.find(p => p.id === postId)
  if (!targetPost) {
    return
  }
  targetPost.collapsed = !targetPost.collapsed
  if (!store.autoCollapse) {
    return
  }
  const ancestors = new Set<string>()
  let parentId = targetPost.parentId ?? null
  while (parentId) {
    const parent = store.posts.find(p => p.id === parentId)
    if (!parent || !parent.isFolder) {
      break
    }
    ancestors.add(parent.id)
    parentId = parent.parentId ?? null
  }
  for (const item of store.posts) {
    if (!item.isFolder) {
      continue
    }
    if (item.id === postId) {
      continue
    }
    item.collapsed = !ancestors.has(item.id)
  }
}

function isHasChild(postId: string) {
  return props.sortedPosts.some(p => p.parentId === postId)
}

function handleNodeClick(post: TreeNode) {
  if (post.isFolder) {
    togglePostExpanded(post.id)
    return
  }
  emit(`selectPost`, post.id)
}

function handleNodeDrop(post: TreeNode) {
  if (!post.isFolder) {
    return
  }
  props.handleDrop(post.id)
}

function getSaveState(post: TreeNode) {
  if (post.isFolder || !post.vaultId) {
    return ``
  }
  return vaultStore.postSaveStates[post.id] ?? ``
}
</script>

<template>
  <div v-for="post in props.sortedPosts.filter(p => (props.parentId == null && p.parentId == null) || p.parentId === props.parentId)" :key="post.id">
    <a
      :data-post-id="post.id"
      class="w-full inline-flex cursor-pointer items-center gap-1 rounded p-2 text-sm transition-colors"
      :class="[
        // eslint-disable-next-line vue/prefer-separate-static-class
        'hover:text-primary-foreground hover:bg-primary',
        {
          'bg-primary text-primary-foreground shadow-sm': store.currentPostId === post.id && !post.isFolder,
          'opacity-50': props.dragSourceId === post.id,
          'outline-2 outline-dashed outline-primary border-gray-200 bg-gray-400/50 dark:border-gray-200 dark:bg-gray-500/50':
            props.dropTargetId === post.id && post.isFolder,
        },
      ]"
      draggable="true"
      @dragstart="handleDragStart(post.id, $event)"
      @dragend="props.handleDragEnd"
      @drop.stop.prevent="handleNodeDrop(post)"
      @dragover.stop.prevent="post.isFolder && props.setDropTargetId(post.id)"
      @dragleave.stop.prevent="props.setDropTargetId(null)"
      @click="handleNodeClick(post)"
    >
      <Button
        size="xs"
        variant="ghost"
        class="h-max p-0.5"
        :class="post.isFolder ? 'opacity-100' : 'opacity-0'"
        @click.stop="post.isFolder && togglePostExpanded(post.id)"
      >
        <ChevronRight
          class="size-4 transition-transform"
          :class="{ 'rotate-90': !post.collapsed }"
        />
      </Button>

      <TooltipProvider :delay-duration="200">
        <Tooltip>
          <TooltipTrigger as-child>
            <span class="min-w-0 flex flex-1 items-center gap-1.5">
              <template v-if="post.isFolder">
                <FolderOpen v-if="!post.collapsed && isHasChild(post.id)" class="inline size-4 shrink-0" />
                <Folder v-else class="inline size-4 shrink-0" />
              </template>
              <Paperclip v-else-if="post.vaultId" class="inline size-4 shrink-0" />
              <FileText v-else class="inline size-4 shrink-0" />
              <span class="truncate">{{ post.title }}</span>
              <span
                v-if="getSaveState(post)"
                class="ml-auto h-1.5 w-1.5 shrink-0 rounded-full"
                :class="getSaveState(post) === 'error'
                  ? 'bg-destructive'
                  : 'bg-amber-500 animate-pulse'"
                :title="getSaveState(post) === 'error' ? '保存失败' : '未保存'"
              />
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {{ post.title }}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button
            size="xs"
            variant="ghost"
            class="ml-auto h-max p-0.5"
            @click.stop
          >
            <Ellipsis class="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <template v-if="post.isFolder">
            <DropdownMenuItem @click.stop="props.openAddDialog(post.id, 'file')">
              <PlusSquare class="mr-2 size-4" /> 新建文件
            </DropdownMenuItem>
            <DropdownMenuItem @click.stop="props.openAddDialog(post.id, 'folder')">
              <FolderPlus class="mr-2 size-4" /> 新建文件夹
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </template>
          <DropdownMenuItem
            v-if="!post.isFolder && !post.vaultId"
            @click.stop="vaultStore.openSaveDraftDialog(post.id)"
          >
            <Save class="mr-2 size-4" /> 保存到仓库...
          </DropdownMenuItem>
          <DropdownMenuItem @click.stop="props.startRenamePost(post.id)">
            <Edit3 class="mr-2 size-4" /> 重命名
          </DropdownMenuItem>
          <DropdownMenuItem v-if="!post.isFolder" @click.stop="props.openHistoryDialog(post.id)">
            <History class="mr-2 size-4" /> 历史记录
          </DropdownMenuItem>
          <DropdownMenuItem @click.stop="props.openDetailDialog(post)">
            <Info class="mr-2 size-4" /> 更多信息
          </DropdownMenuItem>
          <DropdownMenuItem
            class="text-red-600 focus:bg-red-50 dark:text-red-400 focus:text-red-600 dark:focus:bg-red-500/15 dark:focus:text-red-400"
            @click.stop="props.startDelPost(post.id)"
          >
            <Trash2 class="mr-2 size-4" /> 删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </a>

    <div
      v-if="post.isFolder && isHasChild(post.id) && !post.collapsed"
      class="space-y-1 ml-4 mt-1 border-l-2 border-gray-300 pl-1 dark:border-gray-700"
    >
      <PostItem
        :parent-id="post.id"
        :sorted-posts="props.sortedPosts"
        :start-rename-post="props.startRenamePost"
        :open-history-dialog="props.openHistoryDialog"
        :open-detail-dialog="props.openDetailDialog"
        :start-del-post="props.startDelPost"
        :drag-source-id="props.dragSourceId"
        :set-drag-source-id="props.setDragSourceId"
        :drop-target-id="props.dropTargetId"
        :set-drop-target-id="props.setDropTargetId"
        :handle-drag-end="props.handleDragEnd"
        :handle-drop="props.handleDrop"
        :open-add-dialog="props.openAddDialog"
        @select-post="emit('selectPost', $event)"
      />
    </div>
  </div>
</template>
