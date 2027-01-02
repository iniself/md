import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'

const AUTO_SAVE_DELAY = 800

/**
 * Vault files are the source of truth, so edits are written back to disk
 * after a short debounce. Drafts remain browser-local only.
 */
export function useFolderFileSync() {
  const store = useStore()
  const vaultStore = useVaultStore()

  let timer: ReturnType<typeof setTimeout> | null = null
  const pendingWrites = new Map<string, string>()

  async function flushPendingWrite() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    const workspace = vaultStore.workspace
    if (pendingWrites.size === 0 || workspace.kind !== `vault` || vaultStore.conflict) {
      pendingWrites.clear()
      return
    }
    const entries = [...pendingWrites.entries()]
    pendingWrites.clear()
    for (const [postId, content] of entries) {
      const post = store.getPostById(postId)
      if (!post || post.isFolder || !post.filePath || post.vaultId !== workspace.vaultId) {
        continue
      }
      await vaultStore.writePostContent(post, content)
    }
  }

  function scheduleWrite(postId: string, content: string) {
    if (!vaultStore.isVaultWorkspace || vaultStore.conflict) {
      return
    }
    vaultStore.markPostDirty(postId)
    pendingWrites.set(postId, content)
    if (timer) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      void flushPendingWrite()
    }, AUTO_SAVE_DELAY)
  }

  watch(
    () => {
      const post = store.getPostById(store.currentPostId)
      return {
        id: post?.id ?? ``,
        isFolder: !!post?.isFolder,
        content: post?.content ?? ``,
        contentLoaded: post?.contentLoaded,
      }
    },
    (val, oldVal) => {
      if (!vaultStore.isVaultWorkspace || val.isFolder || !val.id) {
        return
      }
      if (val.contentLoaded !== true) {
        return
      }
      if (oldVal && oldVal.id === val.id && oldVal.contentLoaded === false && val.contentLoaded === true) {
        return
      }
      if (oldVal && val.id === oldVal.id && val.content !== oldVal.content) {
        scheduleWrite(val.id, val.content)
      }
    },
  )

  watch(
    () => store.posts.filter(post => !post.isFolder).length,
    () => {
      if (vaultStore.isDraftsWorkspace) {
        vaultStore.updateDraftCount()
      }
    },
  )

  const removeSwitchHandler = vaultStore.onBeforeWorkspaceSwitch(flushPendingWrite)

  const handleVisibilityChange = () => {
    if (document.hidden) {
      void flushPendingWrite()
    }
  }
  document.addEventListener(`visibilitychange`, handleVisibilityChange)

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (pendingWrites.size === 0 && !vaultStore.hasUnsavedChanges() && !vaultStore.conflict) {
      return
    }
    event.preventDefault()
    event.returnValue = ``
  }
  window.addEventListener(`beforeunload`, handleBeforeUnload)

  onBeforeUnmount(() => {
    void flushPendingWrite()
    removeSwitchHandler()
    document.removeEventListener(`visibilitychange`, handleVisibilityChange)
    window.removeEventListener(`beforeunload`, handleBeforeUnload)
  })

  return {
    flushPendingWrite,
    setCurrentFilePath: (_filePath: string | null) => {},
  }
}
