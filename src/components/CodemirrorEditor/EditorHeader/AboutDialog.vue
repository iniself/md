<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { MoreDetail } from '@/utils/versionCheck'
import { checkVersion, compareVersions, fetchMoreDetail } from '@/utils/versionCheck'
import { version } from '../../../../package.json'

const props = defineProps({
  visible: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([`close`])

const defaultMoreDetail = `https://mp.weixin.qq.com/mp/appmsgalbum?__biz=MzE5ODI1MTI4Mg==&action=getalbum&album_id=4386558940369502209`

function onUpdate(val: boolean) {
  if (!val) {
    emit(`close`)
  }
}

const links = ref([
  { label: `桌面应用`, url: `https://github.com/iniself/md/releases` },
  { label: `Github`, url: `https://github.com/iniself/md/` },
  { label: `了解更多`, url: defaultMoreDetail },
])

const validLinks = computed(() => links.value.filter(link => !!link.url))

function applyMoreDetail(detail: MoreDetail | null) {
  // On a successful response, an empty or missing url hides the link.
  // Only fall back to the default link when the request itself failed.
  const url = detail
    ? (typeof detail.url === `string` ? detail.url.trim() : ``)
    : defaultMoreDetail
  links.value = links.value.map(link => link.label === `了解更多` ? { ...link, url } : link)
}

type VersionCheckState = `idle` | `checking` | `latest` | `update` | `error`
const versionState = ref<VersionCheckState>(`idle`)
const latestVersion = ref(``)
const releaseUrl = ref(``)

async function runVersionCheck(force = false) {
  if (versionState.value === `checking`) {
    return
  }
  versionState.value = `checking`
  const detail = await fetchMoreDetail()
  applyMoreDetail(detail)
  try {
    const info = await checkVersion({ currentVersion: version, detail, force })
    latestVersion.value = info.version
    releaseUrl.value = info.releaseUrl
    versionState.value = compareVersions(info.version, version) > 0 ? `update` : `latest`
  }
  catch (error) {
    console.error(`检查更新失败:`, error)
    versionState.value = `error`
  }
}

watch(
  () => props.visible,
  (val) => {
    if (val) {
      runVersionCheck()
    }
  },
)

function onRedirect(url: string) {
  window.open(url, `_blank`)
}
</script>

<template>
  <Dialog :open="props.visible" @update:open="onUpdate">
    <DialogContent>
      <DialogHeader>
        <DialogTitle class="flex items-baseline gap-2">
          <span>Docs<sup style="color:red">+</sup></span>
          <span class="text-muted-foreground text-xs font-normal"><i>Based on Doocs</i></span>
        </DialogTitle>
      </DialogHeader>
      <div class="text-center">
        <h3 class="flex flex-wrap items-center justify-center gap-2">
          <b>一款多功能 Markdown 编辑器</b>
          <span class="bg-primary/10 text-primary border-primary/20 inline-flex items-center border rounded-full px-2 py-0.5 text-xs font-medium leading-none">
            v{{ version }}
          </span>
        </h3>
        <div class="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs">
          <span v-if="versionState === `latest`" class="text-muted-foreground">已是最新版本</span>
          <template v-else-if="versionState === `update`">
            <span class="text-muted-foreground">发现新版本</span>
            <button
              type="button"
              class="text-primary cursor-pointer font-medium underline underline-offset-2"
              @click="onRedirect(releaseUrl)"
            >
              v{{ latestVersion }}
            </button>
          </template>
          <span v-else-if="versionState === `error`" class="text-muted-foreground">检查更新失败，请检查网络后重试</span>
          <Button
            variant="outline"
            size="xs"
            class="text-xs"
            :disabled="versionState === `checking`"
            @click="runVersionCheck(true)"
          >
            {{ versionState === `checking` ? `检查中…` : `检查更新` }}
          </Button>
        </div>
        <div class="flex">
          <img
            class="mx-auto my-5"
            src="/assets/images/auiwechat.png"
            alt="Docs+ Markdown 编辑器"
            style="width: 40%"
          >
          <img
            class="mx-auto my-5"
            src="/assets/images/thanks.jpg"
            alt="Docs+ Markdown 编辑器"
            style="width: 40%; height: 40%; align-self: center;"
          >
        </div>
      </div>
      <DialogFooter class="sm:justify-evenly">
        <Button
          v-for="link in validLinks"
          :key="link.url"
          @click="onRedirect(link.url)"
        >
          {{ link.label }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
