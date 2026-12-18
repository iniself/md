<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { Toaster } from '@/components/ui/sonner'
import VaultGate from '@/components/Vault/VaultGate.vue'
import { useFolderFileSync } from '@/composables/useFolderFileSync'
import { useVaultStore } from '@/stores/vault'
import CodemirrorEditor from '@/views/CodemirrorEditor.vue'

const store = useStore()
const vaultStore = useVaultStore()
useFolderFileSync()

let removeExternalWatchers: (() => void) | null = null

function handleKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === `s`) {
    e.preventDefault()
    void vaultStore.saveCurrentPost()
  }

  if (
    (e.key.toLowerCase() === 'o' && e.ctrlKey && e.shiftKey)
    || (e.key.toLowerCase() === 'o' && e.metaKey && e.shiftKey)
  ) {
    e.preventDefault()
    store.toggleLeftPanelMode()
  }

  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === `KeyU`) {
    e.preventDefault()
    store.commandPaletteWorkspaceView = true
    store.openedCommandPalette = true
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === `p`) {
    e.preventDefault()
    store.exportPdfDialogVisible = !store.exportPdfDialogVisible
  }

  if (
    (e.key.toLowerCase() === 'b' && e.ctrlKey && e.shiftKey)
    || (e.key.toLowerCase() === 'b' && e.metaKey && e.shiftKey)
  ) {
    e.preventDefault()
    store.isOpenLeftSlider = !store.isOpenLeftSlider
  }
}

onMounted(async () => {
  const raw = localStorage.getItem(`localConfig`)
  const config = raw ? JSON.parse(raw) : null
  if (config && (config.port || config.imagePath)) {
    if (store.isElectron && (window as any).electronAPI) {
      (window as any).electronAPI.setLocalImageArgs(config)
    }
    if (store.isTauri && (window as any).__TAURI__) {
      (window as any).__TAURI__.core.invoke(`set_local_image_args`, { path: config.imagePath, port: config.port })
    }
  }
  document.addEventListener(`keydown`, handleKeydown)
  removeExternalWatchers = vaultStore.setupExternalChangeWatchers()
  await vaultStore.init()
})

onBeforeUnmount(() => {
  document.removeEventListener(`keydown`, handleKeydown)
  removeExternalWatchers?.()
})
</script>

<template>
  <AppSplash />
  <CodemirrorEditor v-if="vaultStore.gate === 'ready'" />
  <VaultGate v-else />
  <Toaster
    rich-colors
    position="top-center"
    :theme="store.isDark ? 'dark' : 'light'"
  />
</template>

<style lang="less">
html,
body,
#app {
  width: 100vw;
  height: 100vh;
  margin: 0;
  padding: 0;
}

// 抵消下拉菜单开启时带来的样式
body {
  pointer-events: initial !important;
}

::-webkit-scrollbar {
  width: 6px;
  height: 6px;
  background-color: #ffffff;
}

::-webkit-scrollbar-track {
  border-radius: 6px;
  background-color: rgba(200, 200, 200, 0.3);
}

::-webkit-scrollbar-thumb {
  border-radius: 6px;
  background-color: rgba(144, 146, 152, 0.5);
}

/* CSS-hints */
.CodeMirror-hints {
  position: absolute;
  z-index: 10;
  overflow-y: auto;
  margin: 0;
  padding: 2px;
  border-radius: 4px;
  max-height: 20em;
  min-width: 200px;
  font-size: 12px;
  font-family: monospace;

  color: #333333;
  background-color: #ffffff;
  box-shadow:
    0 4px 8px 0 rgba(0, 0, 0, 0.12),
    0 2px 4px 0 rgba(0, 0, 0, 0.08);
}

.CodeMirror-hint {
  margin-top: 10px;
  padding: 4px 6px;
  border-radius: 2px;
  white-space: pre;
  color: #000000;
  cursor: pointer;

  &:first-of-type {
    margin-top: 0;
  }
  &:hover {
    background: #f0f0f0;
  }
}
.search-match {
  background-color: #ffeb3b; /* 所有匹配项颜色 */
}
.current-match {
  background-color: #ff5722; /* 当前匹配项更鲜艳的颜色 */
}
</style>
