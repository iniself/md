<script setup lang="ts">
import { ListOrdered, TableOfContents } from 'lucide-vue-next'

const store = useStore()
</script>

<template>
  <MenubarMenu>
    <MenubarTrigger @click="store.toggleLeftPanelMode()">
      <template v-if="store.isOpenLeftSlider && store.isOpenTocSlider">
        <TableOfContents class="mr-1 size-5" />
        文章大纲
      </template>
      <template v-if="store.isOpenLeftSlider && store.isOpenPostSlider">
        <ListOrdered class="mr-1 size-5" />
        文件列表
      </template>
    </MenubarTrigger>
  </MenubarMenu>
</template>
