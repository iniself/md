<script setup lang="ts">
import { BookOpenText, Heading, Signpost } from 'lucide-vue-next'
import DEFAULT_CONTENT from '@/assets/example/markdown.md?raw'
import { useStore } from '@/stores'
import { useVaultStore } from '@/stores/vault'

const aboutDialogVisible = ref(false)
const fundDialogVisible = ref(false)
const onboardingByMenu = ref(false)

const store = useStore()
const vaultStore = useVaultStore()
async function generateHelpContent() {
  const title = `Markdown语法`
  if (store.posts.some(post => post.title === title)) {
    return toast.error(`语法文档已存在。删掉可以重新生成`)
  }
  const created = await vaultStore.createFile(title, null, `${DEFAULT_CONTENT}`)
  if (created) {
    toast.success(`语法文档已经生成`)
  }
}
</script>

<template>
  <!-- 帮助菜单 -->
  <MenubarMenu>
    <MenubarTrigger>帮助</MenubarTrigger>
    <MenubarContent align="start">
      <MenubarCheckboxItem @click="aboutDialogVisible = true">
        <BookOpenText class="mr-2 h-4 w-4" />
        <span>关于 Docs<sup style="color:red">+</sup></span>
      </MenubarCheckboxItem>
      <!-- <MenubarCheckboxItem @click="fundDialogVisible = true"> -->
      <MenubarCheckboxItem @click="onboardingByMenu = true">
        <Signpost class="mr-2 h-4 w-4" />
        <span>新手指引</span>
      </MenubarCheckboxItem>
      <MenubarCheckboxItem @click="generateHelpContent()">
        <Heading class="mr-2 h-4 w-4" />
        <span>Markdown语法</span>
      </MenubarCheckboxItem>
    </MenubarContent>
  </MenubarMenu>

  <!-- 各弹窗挂载 -->
  <AboutDialog :visible="aboutDialogVisible" @close="aboutDialogVisible = false" />
  <FundDialog :visible="fundDialogVisible" @close="fundDialogVisible = false" />
  <OnboardingDialog v-model:onboarding-by-menu="onboardingByMenu" />
</template>
