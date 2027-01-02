<script setup lang="ts">
import { Moon, Sun, SunMoon } from 'lucide-vue-next'
import PickColors, { type Format } from 'vue-pick-colors'
import {
  blockSpacingOptions,
  codeBlockThemeOptions,
  colorOptions,
  fontFamilyOptions,
  fontSizeOptions,
  legendOptions,
  lineHeightOptions,
  themeOptions,
  widthOptions,
} from '@/config'
import { useDisplayStore, useStore } from '@/stores'

const store = useStore()
const displayStore = useDisplayStore()

const { primaryColor } = storeToRefs(store)

function customStyle() {
  displayStore.toggleShowCssEditor()
  setTimeout(() => {
    store.cssEditor!.refresh()
  }, 50)
}

const isOpen = ref(false)

const addPostInputVal = ref(``)

watch(isOpen, () => {
  if (isOpen.value) {
    addPostInputVal.value = ``
  }
})

const pickColorsContainer = useTemplateRef<HTMLElement | undefined>(`pickColorsContainer`)
const format = ref<Format>(`rgb`)
const formatOptions = ref<Format[]>([`rgb`, `hex`, `hsl`, `hsv`])
const pdfLibOptions = computed<PdfLib[]>(() =>
  store.isElectron ? [`paged`, `vivliostyle`, `native`] : [`paged`, `vivliostyle`],
)
</script>

<template>
  <div
    class="relative overflow-hidden border-l-2 border-gray/20 bg-white transition-width duration-300 dark:bg-[#191919]"
    :class="[store.isOpenRightSlider ? 'w-100' : 'w-0 border-l-0']"
  >
    <div
      class="space-y-4 h-full overflow-auto p-4 transition-transform" :class="{
        'translate-x-0': store.isOpenRightSlider,
        'translate-x-full': !store.isOpenRightSlider,
      }"
    >
      <div class="space-y-2">
        <h2>主题</h2>
        <div class="grid grid-cols-3 justify-items-center gap-2">
          <Button
            v-for="{ label, value } in themeOptions" :key="value" class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.theme === value,
            }" @click="store.themeChanged(value)"
          >
            {{ label }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>字体</h2>
        <div class="grid grid-cols-3 justify-items-center gap-2">
          <Button
            v-for="{ label, value } in fontFamilyOptions" :key="value" variant="outline" class="w-full"
            :class="{ 'border-black dark:border-white border-2': store.fontFamily === value }" @click="store.fontChanged(value)"
          >
            {{ label }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>字号</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            v-for="{ value, desc } in fontSizeOptions" :key="value" variant="outline" class="w-full" :class="{
              'border-black dark:border-white border-2': store.fontSize === value,
            }" @click="store.sizeChanged(value)"
          >
            {{ desc }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>行高</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            v-for="{ label, value, desc } in lineHeightOptions" :key="value" variant="outline" class="w-full" :title="desc" :class="{
              'border-black dark:border-white border-2': store.lineHeight === value,
            }" @click="store.lineHeightChanged(value)"
          >
            {{ label }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>段间距</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            v-for="{ label, value, desc } in blockSpacingOptions" :key="value" variant="outline" class="w-full" :title="desc" :class="{
              'border-black dark:border-white border-2': store.blockSpacing === value,
            }" @click="store.blockSpacingChanged(value)"
          >
            {{ label }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>主题色</h2>
        <div class="grid grid-cols-3 justify-items-center gap-2">
          <Button
            v-for="{ label, value } in colorOptions" :key="value" class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.primaryColor === value,
            }" @click="store.colorChanged(value)"
          >
            <span
              class="mr-2 inline-block h-4 w-4 rounded-full" :style="{
                background: value,
              }"
            />
            {{ label }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>自定义主题色</h2>
        <div ref="pickColorsContainer">
          <PickColors
            v-if="pickColorsContainer" v-model:value="primaryColor" show-alpha :format="format"
            :format-options="formatOptions" :theme="store.isDark ? 'dark' : 'light'"
            :popup-container="pickColorsContainer" @change="store.colorChanged"
          />
        </div>
      </div>
      <div class="space-y-2">
        <h2>代码块主题</h2>
        <div>
          <Select v-model="store.codeBlockTheme" @update:model-value="store.codeBlockThemeChanged">
            <SelectTrigger>
              <SelectValue placeholder="Select a code block theme" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="{ label, value } in codeBlockThemeOptions" :key="label" :value="value">
                {{ label }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div class="space-y-2">
        <h2>图注格式</h2>
        <div class="grid grid-cols-3 justify-items-center gap-2">
          <Button
            v-for="{ label, value } in legendOptions" :key="value" class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.legend === value,
            }" @click="store.legendChanged(value)"
          >
            {{ label }}
          </Button>
        </div>
      </div>

      <div class="space-y-2">
        <h2>启用 wsrv 图片代理</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.useWsrv,
            }" @click="!store.useWsrv && store.useWsrvChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.useWsrv,
            }" @click="store.useWsrv && store.useWsrvChanged()"
          >
            关闭
          </Button>
        </div>
      </div>

      <div class="space-y-2">
        <h2>Mac 代码块</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isMacCodeBlock,
            }" @click="!store.isMacCodeBlock && store.macCodeBlockChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isMacCodeBlock,
            }" @click="store.isMacCodeBlock && store.macCodeBlockChanged()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>AI 助手</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.showAIAssistant,
            }" @click="!store.showAIAssistant && store.aiAssistantChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.showAIAssistant,
            }" @click="store.showAIAssistant && store.aiAssistantChanged()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>AI 工具箱</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.showAIToolbox,
            }" @click="!store.showAIToolbox && store.aiToolboxChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.showAIToolbox,
            }" @click="store.showAIToolbox && store.aiToolboxChanged()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>发布</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.showPublish,
            }" @click="!store.showPublish && store.publishChanged()"
          >
            显示
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.showPublish,
            }" @click="store.showPublish && store.publishChanged()"
          >
            隐藏
          </Button>
        </div>
      </div>

      <div class="space-y-2">
        <h2>微信外链转底部引用</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isCiteStatus,
            }" @click="!store.isCiteStatus && store.citeStatusChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isCiteStatus,
            }" @click="store.isCiteStatus && store.citeStatusChanged()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>段落首行缩进</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isUseIndent,
            }" @click="!store.isUseIndent && store.useIndentChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isUseIndent,
            }" @click="store.isUseIndent && store.useIndentChanged()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>段落对齐</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isJustify,
            }" @click="store.isJustify && store.justifyChanged()"
          >
            靠左对齐
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isJustify,
            }" @click="!store.isJustify && store.justifyChanged()"
          >
            两端对齐
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>表头格式</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isCenterHeader,
            }" @click="!store.isCenterHeader && store.centerHeaderChanged()"
          >
            居中
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isCenterHeader,
            }" @click="store.isCenterHeader && store.centerHeaderChanged()"
          >
            靠左
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <h2>自动折叠</h2>
          <Popover>
            <PopoverTrigger as-child>
              <button>
                ?
              </button>
            </PopoverTrigger>
            <PopoverContent class="w-64 text-sm">
              <div class="space-y-2">
                <div class="font-bold">
                  自动折叠说明：
                </div>
                <p>开启：打开文件或文件夹时自动折叠其他目录，只展开当前路径。</p>
                <p>关闭：仍会定位并展开当前文件路径，但不会折叠其他目录。</p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.autoCollapse,
            }" @click="!store.autoCollapse && store.autoCollapseChanged(true)"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.autoCollapse,
            }" @click="store.autoCollapse && store.autoCollapseChanged(false)"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <h2>PDF分页</h2>
          <Popover>
            <PopoverTrigger as-child>
              <button>
                ?
              </button>
            </PopoverTrigger>
            <PopoverContent class="w-64 text-sm">
              <div class="space-y-2">
                <div class="font-bold">
                  PDF如何分页：
                </div>
                <p>自动：根据 H1 标题自动分页</p>
                <p>手动：根据输入的 +++ 分页</p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isPageBreak,
            }" @click="!store.isPageBreak && store.pageBreakChanged()"
          >
            自动
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isPageBreak,
            }" @click="store.isPageBreak && store.pageBreakChanged()"
          >
            手动
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <h2>PDF排版引擎</h2>
          <Popover>
            <PopoverTrigger as-child>
              <button>
                ?
              </button>
            </PopoverTrigger>
            <PopoverContent class="w-64 text-sm">
              <div class="space-y-2">
                <div class="font-bold">
                  PDF引擎：
                </div>
                <p>建议 paged，除非导出 PDF 有明显问题</p>
                <p>原生为 Electron 浏览器原生排版。</p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            v-for="value in pdfLibOptions" :key="value" variant="outline" class="w-full"
            :class="{ 'border-black dark:border-white border-2': store.pdfLib === value }" @click="store.pdfLibChanged(value)"
          >
            {{ value === 'vivliostyle' ? 'vivlio' : value === 'native' ? '原生' : value }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <h2>SVG兼容模式</h2>
          <Popover>
            <PopoverTrigger as-child>
              <button>
                ?
              </button>
            </PopoverTrigger>
            <PopoverContent class="w-64 text-sm">
              <div class="space-y-2">
                <div class="font-bold">
                  兼容模式说明：
                </div>
                <p>当 SVG 需要导出文件或则复制到微信公众号时，需要开启兼容模式。</p>
                <p>💡 仅对 mermaid 和 infograhpic 有效</p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isSvgCompatibility,
            }" @click="!store.isSvgCompatibility && store.svgCompatibilityChanged()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isSvgCompatibility,
            }" @click="store.isSvgCompatibility && store.svgCompatibilityChanged()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <div class="flex items-center gap-2">
          <h2>SVG背景</h2>
          <Popover>
            <PopoverTrigger as-child>
              <button>
                ?
              </button>
            </PopoverTrigger>
            <PopoverContent class="w-64 text-sm">
              <div class="space-y-2">
                <div class="font-bold">
                  背景说明：
                </div>
                <p>该设置用于适配深色和浅色主题。</p>
                <p>“移除”的 SVG 透明。采用 Docs<sup style="color:red">+</sup> 主题色作为 SVG 主题颜色。</p>
                <p>“保留“则有白色背景，效果类似深色主题下的一张有白色背景的图片。</p>
                <p>💡 仅兼容模式开启时有效</p>
              </div>
            </PopoverContent>
          </Popover>
        </div>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            :disabled="!store.isSvgCompatibility"
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isSvgBackgroundless,
            }" @click="!store.isSvgBackgroundless && store.svgBackgroundlessChanged()"
          >
            移除
          </Button>
          <Button
            :disabled="!store.isSvgCompatibility"
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isSvgBackgroundless,
            }" @click="store.isSvgBackgroundless && store.svgBackgroundlessChanged()"
          >
            保留
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>自定义 CSS 面板</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': displayStore.isShowCssEditor,
            }" @click="!displayStore.isShowCssEditor && customStyle()"
          >
            开启
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !displayStore.isShowCssEditor,
            }" @click="displayStore.isShowCssEditor && customStyle()"
          >
            关闭
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>编辑区位置</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.isEditOnLeft,
            }" @click="!store.isEditOnLeft && store.toggleEditOnLeft()"
          >
            左侧
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': !store.isEditOnLeft,
            }" @click="store.isEditOnLeft && store.toggleEditOnLeft()"
          >
            右侧
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>预览模式</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            v-for="{ label, desc, value } in widthOptions" :key="value" class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.previewWidth === value,
            }" @click="store.previewWidthChanged(label, value)"
          >
            {{ desc }}
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <h2>模式</h2>
        <div class="grid grid-cols-5 justify-items-center gap-2">
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.themeMode === 'auto',
            }" @click="store.setThemeMode('auto')"
          >
            <SunMoon class="h-4 w-4" />
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.themeMode === 'light',
            }" @click="store.setThemeMode('light')"
          >
            <Sun class="h-4 w-4" />
          </Button>
          <Button
            class="w-full" variant="outline" :class="{
              'border-black dark:border-white border-2': store.themeMode === 'dark',
            }" @click="store.setThemeMode('dark')"
          >
            <Moon class="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div class="space-y-2">
        <Button variant="destructive" @click="store.resetStyleConfirm">
          重置样式
        </Button>
      </div>
    </div>
  </div>
</template>
