import type { PropertiesHyphen } from 'csstype'
import type { ReadTimeResults } from 'reading-time'

import fontawesome_css from '@fortawesome/fontawesome-free/css/all.min.css?inline'
import DOMPurify from 'isomorphic-dompurify'
import juice from 'juice'

import { Marked, marked } from 'marked'
import * as prettierPluginBabel from 'prettier/plugins/babel'
import * as prettierPluginEstree from 'prettier/plugins/estree'
import * as prettierPluginMarkdown from 'prettier/plugins/markdown'
import * as prettierPluginCss from 'prettier/plugins/postcss'
import { format } from 'prettier/standalone'
import { prefix } from '@/config/prefix'
import { fixGradientIDChangedByVivliostyle, getRuntime } from '@/lib/utils'
import type { Block, ExtendedProperties, Inline, Theme } from '@/types'
import type { RendererAPI } from '@/types/renderer-types'
import { addSpacingToMarkdown } from '@/utils/autoSpace'
import admonition_css from './admonition/index.css?inline'

import chatMessage_css from './chatMessage/index.css?inline'

import markedAlert from './MDAlert'
import markedEmoji from './MDEmoji'

import { MDKatex } from './MDKatex'
import { createPDFBody, createPDFScript, tailDoc } from './print/html'
import { getOrRenderInfographicSvg, getOrRenderMermaidSvg } from './svgResolver'

export function addPrefix(str: string) {
  return `${prefix}__${str}`
}

export function customizeTheme(theme: Theme, options: {
  fontSize?: number
  color?: string
  /** Body line height, unitless. */
  lineHeight?: string
  /** Multiplier for the vertical block margins defined by the theme. */
  blockSpacing?: string | number
}) {
  const newTheme = JSON.parse(JSON.stringify(theme))
  const { fontSize, color, lineHeight, blockSpacing } = options
  if (fontSize) {
    for (let i = 1; i <= 6; i++) {
      const v = newTheme.block[`h${i}`][`font-size`]
      newTheme.block[`h${i}`][`font-size`] = `${fontSize * Number.parseFloat(v)}px`
    }
  }
  if (color) {
    newTheme.base[`--md-primary-color`] = color
  }
  if (lineHeight) {
    newTheme.base[`line-height`] = lineHeight
  }
  if (blockSpacing !== undefined && blockSpacing !== `` && blockSpacing !== null) {
    const factor = Number(blockSpacing)
    if (Number.isFinite(factor)) {
      scaleThemeBlockSpacing(newTheme, factor)
    }
  }
  return newTheme as Theme
}

/**
 * Scale only the vertical part of margins by a unitless multiplier, keeping
 * each theme's own rhythm (an h2 stays further from the text than a paragraph).
 * Horizontal components (e.g. `auto`, `8px`) are left untouched so the result
 * stays a literal value that survives the WeChat paste without var()/calc().
 */
function scaleLengthToken(token: string, factor: number): string {
  if (factor === 1 || token === `` || token === `auto` || token === `0`) {
    return token
  }
  const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))([a-z%]+)?$/i.exec(token)
  if (!match) {
    return token
  }
  const [, num, unit] = match
  const scaled = Number.parseFloat(num) * factor
  if (!Number.isFinite(scaled)) {
    return token
  }
  const rounded = Math.round(scaled * 1000) / 1000
  return `${rounded}${unit ?? ``}`
}

function scaleMarginValue(value: unknown, factor: number): unknown {
  if (factor === 1 || typeof value !== `string`) {
    return value
  }
  const parts = value.split(/\s+/).filter(Boolean)
  if (parts.length === 0) {
    return value
  }
  // CSS margin shorthand: 1 value = all sides, 2 = vertical|horizontal,
  // 3 = top|horizontal|bottom, 4 = top|right|bottom|left.
  // Only the vertical indexes are scaled; horizontal ones stay untouched.
  let verticalIndexes = [0, 2]
  if (parts.length <= 2) {
    verticalIndexes = [0]
  }
  const scaled = parts.map((part, index) =>
    verticalIndexes.includes(index) ? scaleLengthToken(part, factor) : part,
  )
  return scaled.join(` `)
}

function scaleThemeBlockSpacing(theme: Theme, factor: number) {
  if (factor === 1) {
    return
  }
  const styles: ExtendedProperties[] = [...Object.values(theme.block), ...Object.values(theme.inline)]
  for (const style of styles) {
    if (!style) {
      continue
    }
    if (`margin` in style) {
      style.margin = scaleMarginValue(style.margin, factor) as typeof style.margin
    }
    if (`margin-top` in style) {
      style[`margin-top`] = scaleLengthToken(String(style[`margin-top`]), factor) as typeof style[`margin-top`]
    }
    if (`margin-bottom` in style) {
      style[`margin-bottom`] = scaleLengthToken(String(style[`margin-bottom`]), factor) as typeof style[`margin-bottom`]
    }
  }
}

export function customCssWithTemplate(jsonString: Partial<Record<Block | Inline, PropertiesHyphen>>, color: string, theme: Theme) {
  const newTheme = customizeTheme(theme, { color })

  const mergeProperties = <T extends Block | Inline = Block>(target: Record<T, PropertiesHyphen>, source: Partial<Record<Block | Inline, PropertiesHyphen>>, keys: T[]) => {
    keys.forEach((key) => {
      if (source[key]) {
        target[key] = Object.assign(target[key] || {}, source[key])
      }
    })
  }

  const blockKeys: Block[] = [
    `container`,
    `h1`,
    `h2`,
    `h3`,
    `h4`,
    `h5`,
    `h6`,
    `code`,
    `code_pre`,
    `p`,
    `hr`,
    `blockquote`,
    `blockquote_note`,
    `blockquote_tip`,
    `blockquote_important`,
    `blockquote_warning`,
    `blockquote_caution`,
    `blockquote_p`,
    `blockquote_p_note`,
    `blockquote_p_tip`,
    `blockquote_p_important`,
    `blockquote_p_warning`,
    `blockquote_p_caution`,
    `blockquote_title`,
    `blockquote_title_note`,
    `blockquote_title_tip`,
    `blockquote_title_important`,
    `blockquote_title_warning`,
    `blockquote_title_caution`,
    `image`,
    `ul`,
    `ol`,
    `block_katex`,
  ]
  const inlineKeys: Inline[] = [`listitem`, `codespan`, `link`, `wx_link`, `strong`, `table`, `thead`, `td`, `footnote`, `figcaption`, `em`, `inline_katex`]

  mergeProperties(newTheme.block, jsonString, blockKeys)
  mergeProperties(newTheme.inline, jsonString, inlineKeys)
  return newTheme
}

/**
 * 将 CSS 字符串转换为 JSON 对象
 *
 * @param {string} css - CSS 字符串
 * @returns {object} - JSON 格式的 CSS
 */
export function css2json(css: string): Partial<Record<Block | Inline, PropertiesHyphen>> {
  // 去除所有 CSS 注释
  css = css.replace(/\/\*[\s\S]*?\*\//g, ``)

  const json: Partial<Record<Block | Inline, PropertiesHyphen>> = {}

  // 辅助函数：将声明数组转换为对象
  const toObject = (array: any[]) =>
    array.reduce<{ [k: string]: string }>((obj, item) => {
      const [property, ...value] = item.split(`:`).map((part: string) => part.trim())
      if (property)
        obj[property] = value.join(`:`)
      return obj
    }, {})

  while (css.includes(`{`) && css.includes(`}`)) {
    const lbracket = css.indexOf(`{`)
    const rbracket = css.indexOf(`}`)

    // 获取声明块并转换为对象
    const declarations = css.substring(lbracket + 1, rbracket)
      .split(`;`)
      .map(e => e.trim())
      .filter(Boolean)

    // 获取选择器并去除空格
    const selectors = css.substring(0, lbracket)
      .split(`,`)
      .map(selector => selector.trim()) as (Block | Inline)[]

    const declarationObj = toObject(declarations)

    // 将声明对象关联到相应的选择器
    selectors.forEach((selector) => {
      json[selector] = { ...(json[selector] || {}), ...declarationObj }
    })

    // 处理下一个声明块
    css = css.slice(rbracket + 1).trim()
  }

  return json
}

/**
 * 将样式对象转换为 CSS 字符串
 * @param {ExtendedProperties} style - 样式对象
 * @returns {string} - CSS 字符串
 */
export function getStyleString(style: ExtendedProperties): string {
  return Object.entries(style ?? {}).map(([key, value]) => `${key}: ${value}`).join(`; `)
}

/**
 * 格式化内容
 * @param {string} content - 要格式化的内容
 * @param {'markdown' | 'css'} [type] - 内容类型，决定使用的解析器，默认为 'markdown'
 * @returns {Promise<string>} - 格式化后的内容
 */
export async function formatDoc(content: string, type: `markdown` | `css` = `markdown`): Promise<string> {
  const plugins = {
    markdown: [prettierPluginMarkdown, prettierPluginBabel, prettierPluginEstree],
    css: [prettierPluginCss],
  }
  const addSpaceContent = await addSpacingToMarkdown(content)

  const parser = type in plugins ? type : `markdown`
  const md = await format(addSpaceContent, {
    parser,
    plugins: plugins[parser],
  })
  return md.replace(/\\([!()[\]_`*~=])/g, `$1`)
}

export function sanitizeTitle(title: string) {
  const MAX_FILENAME_LENGTH = 100

  // Windows 禁止字符，包含所有平台非法字符合集
  const INVALID_CHARS = /[\\/:*?"<>|]/g

  if (!INVALID_CHARS.test(title) && title.length <= MAX_FILENAME_LENGTH) {
    return title.trim() || `untitled`
  }

  const replaced = title.replace(INVALID_CHARS, `_`).trim()
  const safe = replaced.length > MAX_FILENAME_LENGTH
    ? replaced.slice(0, MAX_FILENAME_LENGTH)
    : replaced

  return safe || `untitled`
}

/**
 * 导出原始 Markdown 文档
 * @param {string} doc - 文档内容
 * @param {string} title - 文档标题
 */
export function downloadMD(doc: string, title: string = `untitled`) {
  const safeTitle = sanitizeTitle(title)
  downloadFile(doc, `${safeTitle}.md`, `text/markdown;charset=utf-8`)
}

/**
 * 设置元素样式，确保导出时的样式正确
 * @param {Element} element - 要设置样式的元素
 */
function setStyles(element: Element) {
  /**
   * 获取一个 DOM 元素的所有样式，
   * @param {DOM 元素} element DOM 元素
   * @param {排除的属性} excludes 如果某些属性对结果有不良影响，可以使用这个参数来排除
   * @returns 行内样式拼接结果
   */
  function getElementStyles(element: Element, excludes = [`width`, `height`, `inlineSize`, `webkitLogicalWidth`, `webkitLogicalHeight`]) {
    const styles = getComputedStyle(element, null)
    return Object.entries(styles)
      .filter(
        ([key]) => {
          // 将驼峰转换为短横线格式
          const kebabKey = key.replace(/[A-Z]/g, match => `-${match.toLowerCase()}`)
          return styles.getPropertyValue(kebabKey) && !excludes.includes(key)
        },
      )
      .map(([key, value]) => {
        // 将驼峰转换为短横线格式
        const kebabKey = key.replace(/[A-Z]/g, match => `-${match.toLowerCase()}`)
        return `${kebabKey}:${value};`
      })
      .join(``)
  }

  switch (true) {
    case isPre(element):
    case isCode(element):
    case isSpan(element):
      element.setAttribute(`style`, getElementStyles(element))
  }
  if (element.children.length) {
    Array.from(element.children).forEach(child => setStyles(child))
  }

  // 判断是否是包裹代码块的 pre 元素
  function isPre(element: Element) {
    return (
      element.tagName === `PRE`
      && Array.from(element.classList).includes(`code__pre`)
    )
  }

  // 判断是否是包裹代码块的 code 元素
  function isCode(element: Element | null) {
    if (element == null) {
      return false
    }
    return element.tagName === `CODE`
  }

  // 判断是否是包裹代码字符的 span 元素
  function isSpan(element: Element) {
    return (
      element.tagName === `SPAN`
      && (isCode(element.parentElement)
        || isCode((element.parentElement!).parentElement))
    )
  }
}

/**
 * 处理HTML内容，应用样式和颜色变量
 * @param {string} primaryColor - 主色调
 * @returns {string} 处理后的HTML字符串
 */
function processHtmlContent(primaryColor: string): string {
  const element = document.querySelector(`#output`)!
  setStyles(element)

  return element.innerHTML
    .replace(/var\(--md-primary-color\)/g, primaryColor)
    .replace(/--md-primary-color:.+?;/g, ``)
}

/**
 * 导出 HTML 生成内容
 */
export function exportHTML(primaryColor: string, title: string = `untitled`) {
  const htmlStr = processHtmlContent(primaryColor)
  const fullHtml = `<html><head><meta charset="utf-8" /></head><body><div style="width: 750px; margin: auto;">${htmlStr}</div></body></html>`

  downloadFile(fullHtml, `${sanitizeTitle(title)}.html`, `text/html`)
}

export async function exportPureHTML(raw: string, title: string = `untitled`) {
  const safeTitle = sanitizeTitle(title)

  const marked = new Marked()
  marked.use(markedAlert({ withoutStyle: true }))
  marked.use(markedEmoji())
  marked.use(
    MDKatex({ nonStandard: true }, ``, ``),
  )
  const pureHtml = await marked.parse(raw)
  nextTick().then(() => {
    requestAnimationFrame(() => {
      getOrRenderMermaidSvg()
      getOrRenderInfographicSvg()
      downloadFile(pureHtml, `${safeTitle}.html`, `text/html`)
    })
  })
}

/**
 * 通用文件下载函数
 * @param content - 文件内容
 * @param filename - 文件名
 * @param mimeType - MIME 类型，默认为 text/plain
 */
export function downloadFile(content: string, filename: string, mimeType: string = `text/plain`) {
  const downLink = document.createElement(`a`)
  downLink.download = filename
  downLink.style.display = `none`

  let objectUrl: string | null = null
  // 检查是否是 base64 data URL
  if (content.startsWith(`data:`)) {
    downLink.href = content
  }
  else {
    const blob = new Blob([content], { type: mimeType })
    objectUrl = URL.createObjectURL(blob)
    downLink.href = objectUrl
  }

  document.body.appendChild(downLink)
  downLink.click()
  document.body.removeChild(downLink)

  // 延迟释放 blob URL，避免大文件下载尚未开始时被回收
  if (objectUrl) {
    setTimeout(() => URL.revokeObjectURL(objectUrl!), 5 * 60 * 1000)
  }
}

/**
 * 根据数据生成 Markdown 表格
 *
 * @param {object} options - 选项
 * @param {object} options.data - 表格数据
 * @param {number} options.rows - 行数
 * @param {number} options.cols - 列数
 * @returns {string} 生成的 Markdown 表格
 */
export function createTable({ data, rows, cols }: { data: { [k: string]: string }, rows: number, cols: number }): string {
  let table = ``
  for (let i = 0; i < rows + 2; ++i) {
    table += `| `
    const currRow = []
    for (let j = 0; j < cols; ++j) {
      const rowIdx = i > 1 ? i - 1 : i
      currRow.push(i === 1 ? `---` : data[`k_${rowIdx}_${j}`] || `     `)
    }
    table += currRow.join(` | `)
    table += ` |\n`
  }

  return table
}

export function toBase64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.readAsDataURL(file)
    reader.onload = () => resolve((reader.result as string).split(`,`).pop()!)
    reader.onerror = error => reject(error)
  })
}

export function extractAllCSSVariables(cssText: string) {
  const blocks = cssText.split(`}`)
  let result = ``

  for (const block of blocks) {
    const parts = block.split(`{`)
    if (parts.length !== 2)
      continue

    const selector = parts[0].trim()
    const body = parts[1]

    const vars = body
      .split(`;`)
      .map(line => line.trim())
      .filter(line => line.startsWith(`--`))

    if (vars.length > 0) {
      result += `${selector} {\n`
      result += vars.map(v => `  ${v};`).join(`\n`)
      result += `\n}\n\n`
    }
  }

  return result
}

/**
 * 导出 PDF 文档
 * @param {string} content
 */

declare global {
  interface Window {
    electronAPI?: {
      printHtmlToPdf: (
        title: string,
        electronPDF: string,
        options?: { waitForImages?: boolean, waitForPaged?: boolean },
      ) => Promise<any>
      printCurrentWindowToPDF: (title: string) => Promise<any>
    }
  }
}

export async function exportPDF(content: string) {
  const store = useStore()

  const pdfLib = store.pdfLib
  const pdfRuntime = await getRuntime(pdfLib)
  const htmlStr = content
  const hasChat = htmlStr.includes(`chat-container`)
  const chatVarCss = hasChat ? extractAllCSSVariables(chatMessage_css) : ``

  let safeTitle = ``

  if (store.currentPdfTitle) {
    safeTitle = sanitizeTitle(store.currentPdfTitle)
  }
  const printMargin = store.printMargin ? store.printMargin : `0px`

  const options = {
    topLeft: store.topLeft,
    topRight: store.topRight,
    bottomLeft: store.bottomLeft,
    bottomRight: store.bottomRight,
    isPageBreak: store.isPageBreak,
  }

  const electronAPI = window.electronAPI

  if (pdfRuntime.type === `native`) {
    if (store.isElectron && electronAPI) {
      const bodyDoc = createPDFBody(options, safeTitle, htmlStr, chatVarCss, printMargin, pdfLib)
      const htmlDoc = bodyDoc + tailDoc
      await electronAPI.printHtmlToPdf(store.posts[store.currentPostIndex].title, htmlDoc, {
        waitForPaged: false,
      })
      return
    }
    const defaultOptions = {
      topLeft: ``,
      topRight: ``,
      bottomLeft: ``,
      bottomRight: ``,
      isPageBreak: store.isPageBreak,
    }
    const bodyDoc = createPDFBody(defaultOptions, ``, htmlStr, chatVarCss, ``, pdfLib)
    const htmlDoc = bodyDoc + tailDoc
    const printWindow = window.open(``, `_blank`)
    if (!printWindow) {
      console.error(`无法打开打印窗口`)
      return
    }
    printWindow.document.write(`${htmlDoc}<script>
window.addEventListener('load', () => {
  setTimeout(() => {
    const closePrintWindow = () => {
      try { window.close() } catch (e) {}
    }
    window.onafterprint = closePrintWindow
    window.addEventListener('afterprint', closePrintWindow, { once: true })
    window.print()
    setTimeout(closePrintWindow, 500)
  }, 200)
})
</script>`)
    printWindow.document.close()
    return
  }

  if (pdfRuntime.type === `vivliostyle`) {
    const bodyDoc = createPDFBody(options, safeTitle, htmlStr, chatVarCss, printMargin, pdfLib)
    const scriptDoc = createPDFScript(pdfLib, {
      isElectron: store.isElectron,
      isTauri: store.isTauri,
      title: store.posts[store.currentPostIndex].title,
    })
    const htmlDoc = bodyDoc + scriptDoc + tailDoc
    if (store.isElectron && electronAPI) {
      await new Promise<void>((resolve, reject) => {
        pdfRuntime.print(htmlDoc, {
          title: safeTitle,
          printCallback: (iframeWin: Window) => {
            fixGradientIDChangedByVivliostyle(iframeWin)

            iframeWin.document.title = safeTitle
            const electronPDF = iframeWin.document.documentElement.outerHTML.replace(/onload="parent\.printInstance\.runInIframe\(window\)"/g, ``)
            electronAPI.printHtmlToPdf(store.posts[store.currentPostIndex].title, electronPDF).then(() => {
              const iframes = document.querySelectorAll(`iframe`)
              iframes.forEach(f => f.remove())
              resolve()
            }).catch((err: unknown) => {
              console.error(err)
              reject(err)
            })
          },
          errorCallback: (err: unknown) => {
            console.error(err)
            reject(err)
          },
        })
      })
    }
    else {
      const oldTitle = document.title
      document.title = safeTitle
      await new Promise<void>((resolve, reject) => {
        pdfRuntime.print(htmlDoc, {
          title: safeTitle,
          printCallback: async (iframeWin: Window) => {
            try {
              fixGradientIDChangedByVivliostyle(iframeWin)

              iframeWin.document.title = safeTitle
              iframeWin.print()
              document.title = oldTitle

              await new Promise<void>((innerResolve) => {
                const handler = (e: MessageEvent) => {
                  if (e.data?.type === `PRINT_DONE`) {
                    window.removeEventListener(`message`, handler)
                    document.querySelectorAll(`iframe`).forEach(f => f.remove())
                    innerResolve()
                  }
                }
                window.addEventListener(`message`, handler)
              })

              resolve()
            }
            catch (err) {
              reject(err)
            }
          },
          errorCallback: (err: unknown) => {
            document.title = oldTitle
            console.error(err)
            reject(err)
          },
        })
      })
    }
  }
  else if (pdfRuntime.type === `paged`) {
    const bodyDoc = createPDFBody(options, safeTitle, htmlStr, chatVarCss, printMargin, pdfLib, pdfRuntime.code)
    const scriptDoc = createPDFScript(pdfLib, {
      isElectron: store.isElectron,
      isTauri: store.isTauri,
      title: store.posts[store.currentPostIndex].title,
    })
    const htmlDoc = bodyDoc + scriptDoc + tailDoc
    if (store.isElectron && electronAPI) {
      try {
        await electronAPI.printHtmlToPdf(store.posts[store.currentPostIndex].title, htmlDoc)
      }
      catch (err) {
        console.error(err)
        throw err
      }
      return
    }

    const printWindow = window.open(``, `_blank`)
    if (!printWindow) {
      console.error(`无法打开打印窗口`)
      return
    }
    printWindow.document.write(htmlDoc)
    printWindow.document.close()
    await new Promise<void>((resolve) => {
      const handler = (event: MessageEvent) => {
        if (event.data?.type === `PRINT_DONE`) {
          printWindow.close()
          window.removeEventListener(`message`, handler)
          resolve()
        }
      }

      window.addEventListener(`message`, handler)
    })
  }
}

function renderPagedHtmlInOffscreenIframe(htmlDoc: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement(`iframe`)
    iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;opacity:0;pointer-events:none;`
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let onMessage: (event: MessageEvent) => void = () => {}
    const cleanup = () => {
      window.removeEventListener(`message`, onMessage)
      iframe.remove()
    }
    const finish = (error: Error | null, html?: string) => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      cleanup()
      if (error) {
        reject(error)
      }
      else {
        resolve(html || ``)
      }
    }
    onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || !event.data || typeof event.data !== `object`) {
        return
      }
      if (event.data.type === `PAGED_ERROR`) {
        finish(new Error(event.data.message || `Paged.js 渲染失败`))
        return
      }
      if (event.data.type !== `PAGED_READY`) {
        return
      }
      try {
        const doc = iframe.contentDocument
        if (!doc) {
          finish(new Error(`无法读取 Paged.js 渲染结果`))
          return
        }
        const html = doc.documentElement.outerHTML.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ``)
        finish(null, html)
      }
      catch (error) {
        finish(error instanceof Error ? error : new Error(`读取 Paged.js 渲染结果失败`))
      }
    }
    timer = setTimeout(() => finish(new Error(`Paged.js 渲染超时`)), 30000)
    window.addEventListener(`message`, onMessage)
    iframe.srcdoc = htmlDoc
    document.body.appendChild(iframe)
  })
}

export async function exportPDFByTauri(content: string) {
  const store = useStore()

  const pdfLib = store.pdfLib
  const pdfRuntime = await getRuntime(pdfLib)
  const htmlStr = content
  const hasChat = htmlStr.includes(`chat-container`)
  const chatVarCss = hasChat ? extractAllCSSVariables(chatMessage_css) : ``

  let safeTitle = ``

  if (store.currentPdfTitle) {
    safeTitle = sanitizeTitle(store.currentPdfTitle)
  }

  const printMargin = store.printMargin ? store.printMargin : `0px`

  const options = {
    topLeft: store.topLeft,
    topRight: store.topRight,
    bottomLeft: store.bottomLeft,
    bottomRight: store.bottomRight,
    isPageBreak: store.isPageBreak,
  }

  const exportTitle = safeTitle || store.posts[store.currentPostIndex]?.title || `output`

  if (pdfRuntime.type === `native`) {
    const defaultOptions = {
      topLeft: ``,
      topRight: ``,
      bottomLeft: ``,
      bottomRight: ``,
      isPageBreak: store.isPageBreak,
    }
    const bodyDoc = createPDFBody(defaultOptions, ``, htmlStr, chatVarCss, ``, pdfLib)
    const htmlDoc = bodyDoc + tailDoc
    try {
      await (window as any).__TAURI__.core.invoke(`export_pdf`, {
        title: exportTitle,
        html: htmlDoc,
      })
    }
    catch (err) {
      console.error(err)
    }
    return
  }

  if (pdfRuntime.type === `vivliostyle`) {
    const bodyDoc = createPDFBody(options, safeTitle, htmlStr, chatVarCss, printMargin, pdfLib)
    const scriptDoc = createPDFScript(pdfLib, {
      isElectron: store.isElectron,
      isTauri: store.isTauri,
      title: store.posts[store.currentPostIndex].title,
    })
    const htmlDoc = bodyDoc + scriptDoc + tailDoc
    document.title = safeTitle

    await new Promise<void>((resolve, reject) => {
      pdfRuntime.print(htmlDoc, {
        title: safeTitle,
        printCallback: (iframeWin: Window) => {
          fixGradientIDChangedByVivliostyle(iframeWin)

          iframeWin.document.title = safeTitle
          const printHtml = iframeWin.document.documentElement.outerHTML.replace(/onload="parent\.printInstance\.runInIframe\(window\)"/g, ``);
          (window as any).__TAURI__.core.invoke(`export_pdf`, {
            title: exportTitle,
            html: printHtml,
          }).then(() => {
            resolve()
            const iframes = document.querySelectorAll(`iframe`)
            iframes.forEach(f => f.remove())
          }).catch((err: unknown) => {
            console.error(err)
            reject(err)
          })
        },
        errorCallback: (err: unknown) => {
          console.error(err)
          reject(err)
        },
      })
    })
  }
  else if (pdfRuntime.type === `paged`) {
    const bodyDoc = createPDFBody(options, safeTitle, htmlStr, chatVarCss, printMargin, pdfLib, pdfRuntime.code)
    const scriptDoc = createPDFScript(pdfLib, {
      isElectron: store.isElectron,
      isTauri: store.isTauri,
      title: store.posts[store.currentPostIndex].title,
    })
    const htmlDoc = bodyDoc + scriptDoc + tailDoc

    try {
      const printHtml = await renderPagedHtmlInOffscreenIframe(htmlDoc)
      await (window as any).__TAURI__.core.invoke(`export_pdf`, {
        title: exportTitle,
        html: printHtml,
      })
    }
    catch (err) {
      console.error(err)
      throw err
    }
  }
}

export function checkImage(file: File) {
  // 先检查 MIME type
  const isImageType = /^image\/(?:png|jpeg|jpg|gif)$/i.test(file.type)

  // 检查文件名后缀
  const isValidSuffix = /\.(?:gif|jpe?g|png)$/i.test(file.name)
  if (!isImageType && !isValidSuffix) {
    return {
      ok: false,
      msg: `请上传 JPG/PNG/GIF 格式的图片`,
    }
  }

  // 检查文件大小
  const maxSizeMB = 10
  if (file.size > maxSizeMB * 1024 * 1024) {
    return {
      ok: false,
      msg: `由于公众号限制，图片大小不能超过 ${maxSizeMB}M`,
    }
  }

  return { ok: true, msg: `` }
}

/**
 * 移除左边多余空格
 * @param {string} str
 * @returns string
 */
export function removeLeft(str: string) {
  const lines = str.split(`\n`)
  // 获取应该删除的空白符数量
  const minSpaceNum = lines
    .filter(item => item.trim())
    .map(item => (item.match(/(^\s+)?/)!)[0].length)
    .sort((a, b) => a - b)[0]
  // 删除空白符
  return lines.map(item => item.slice(minSpaceNum)).join(`\n`)
}

/**
 * Mark the whole horizontal slider subtree as width-exempt for WeChat.
 * WeChat's paste checker evaluates nested blocks individually, so the
 * attribute has to be present on every element, not only on the root.
 */
export function markWeChatSliderWidthExemptions(root: Document | HTMLElement) {
  const scope = root instanceof Document ? root.body : root
  const sliders = Array.from(scope.querySelectorAll<HTMLElement>(`section[style*="overflow-x: scroll"]`))
  if (!sliders.length) {
    return
  }

  sliders.forEach((slider) => {
    // Find the top-level slider block inside the article container.
    const topContainer = slider.closest(`body > section`)
    let block: Element = slider
    if (topContainer && topContainer !== slider) {
      while (block.parentElement && block.parentElement !== topContainer) {
        block = block.parentElement
      }
    }

    // WeChat may evaluate every nested block separately, so mark them all.
    block.setAttribute(`data-ignore-width`, ``)
    block.querySelectorAll(`*`).forEach(el => el.setAttribute(`data-ignore-width`, ``))
  })
}

export function solveWeChatImage(doc: Document, mode: string) {
  const images = doc.getElementsByTagName(`img`)
  if (mode === `txt`) {
    Array.from(images).forEach((image) => {
      const src = image.getAttribute(`src`) || ``
      if (src.includes(`wsrv.nl`) && src.includes(`url=`) && src.includes(`qpic`)) {
        try {
          const urlParam = new URL(src).searchParams.get(`url`)
          if (urlParam) {
            const decoded = decodeURIComponent(urlParam)
            image.setAttribute(`src`, decoded)
          }
        }
        catch (err) {
          console.warn(`无法解析图片 URL:`, src, err)
        }
      }
    })
  }
}

const ALL_CSS = `
${admonition_css}
${chatMessage_css}
`

function mergeCss(html: string, needFontawesomeClass: boolean, mermaidStyle: string = ``): string {
  let css = ALL_CSS + mermaidStyle
  if (needFontawesomeClass) {
    css += fontawesome_css
  }

  return juice(`<style>${css}</style>\n${html}`, {
    inlinePseudoElements: true,
    preserveImportant: true,
    preserveFontFaces: false,
  })
}

function mergeCssWhenToHtmlFile(html: string, needFontawesomeClass: boolean): string {
  if (needFontawesomeClass) {
    html = juice(`<style>${fontawesome_css}</style>\n${html}`, {
      inlinePseudoElements: true,
      preserveImportant: true,
      preserveFontFaces: false,
    })
  }
  return html
}

function modifyHtmlStructure(htmlString: string): string {
  const tempDiv = document.createElement(`div`)
  tempDiv.innerHTML = htmlString

  // 移动 `li > ul` 和 `li > ol` 到 `li` 后面
  tempDiv.querySelectorAll(`li > ul, li > ol`).forEach((originalItem) => {
    originalItem.parentElement!.insertAdjacentElement(`afterend`, originalItem)
  })

  return tempDiv.innerHTML
}

function createEmptyNode(): HTMLElement {
  const node = document.createElement(`p`)
  node.style.fontSize = `0`
  node.style.lineHeight = `0`
  node.style.margin = `0`
  node.innerHTML = `&nbsp;`
  return node
}

function checkNeedFontawesomeClass(doc: HTMLElement) {
  const svgs = doc.querySelectorAll(`svg.svg-inline--fa`)
  if (!svgs.length) {
    return false
  }
  return [...svgs].some(el => el.classList.length > 2)
}

export function processClipboardContent(primaryColor: string, isSvgBackgroundless: boolean) {
  const clipboardDiv = document.getElementById(`output`)!

  const mermaidStyle = Array.from(
    clipboardDiv.querySelectorAll(`.mermaid-diagram svg style`),
  )
    .map(el => el.textContent || ``)
    .join(`\n`)

  clipboardDiv
    .querySelectorAll(`.mermaid-diagram svg style`)
    .forEach(el => el.remove())

  // 先合并 CSS 和修改 HTML 结构
  clipboardDiv.innerHTML = modifyHtmlStructure(mergeCss(clipboardDiv.innerHTML, checkNeedFontawesomeClass(clipboardDiv), mermaidStyle))

  // 处理样式和颜色变量
  clipboardDiv.innerHTML = clipboardDiv.innerHTML
    .replace(/([^-])top:(.*?)em/g, `$1transform: translateY($2em)`)
    .replace(/hsl\(var\(--foreground\)\)/g, `#3f3f3f`)
    .replace(/var\(--blockquote-background\)/g, `#f7f7f7`)
    .replace(/var\(--md-primary-color\)/g, primaryColor)
    .replace(/--md-primary-color:.+?;/g, ``)
    .replace(
      /<span class="nodeLabel"([^>]*)><p[^>]*>(.*?)<\/p><\/span>/g,
      `<span class="nodeLabel"$1>$2</span>`,
    )
    .replace(
      /<span class="edgeLabel"([^>]*)><p[^>]*>(.*?)<\/p><\/span>/g,
      `<span class="edgeLabel"$1>$2</span>`,
    )

  // 添加空白节点用于兼容 SVG 复制
  const beforeNode = createEmptyNode()
  const afterNode = createEmptyNode()
  clipboardDiv.insertBefore(beforeNode, clipboardDiv.firstChild)
  clipboardDiv.appendChild(afterNode)

  // 兼容 Mermaid
  const nodes = clipboardDiv.querySelectorAll(`.nodeLabel`)
  nodes.forEach((node) => {
    const parent = node.parentElement!
    const xmlns = parent.getAttribute(`xmlns`)!
    const style = parent.getAttribute(`style`)!
    const section = document.createElement(`section`)
    section.setAttribute(`xmlns`, xmlns)
    section.setAttribute(`style`, style)
    section.innerHTML = parent.innerHTML

    const grand = parent.parentElement!
    // 清空父元素
    grand.innerHTML = ``
    grand.appendChild(section)
  })

  // fix: mermaid 部分文本颜色被 stroke 覆盖
  const container = clipboardDiv.querySelector(`.mermaid-diagram`)

  if (container && !isSvgBackgroundless) {
    const tspans = container.querySelectorAll<SVGElement>(`svg tspan`)

    tspans.forEach((tspan) => {
      tspan.style.setProperty(`fill`, `#333333`, `important`)
      tspan.style.setProperty(`color`, `#333333`, `important`)
      tspan.style.setProperty(`stroke`, `none`, `important`)
    })
  }
}

export function processClipboardToHtmlFile(_primaryColor: string, isSvgBackgroundless: boolean = false) {
  const clipboardDiv = document.getElementById(`output`)!

  const hljsStyle = document.getElementById(`hljs`)
  const hljsCssText = hljsStyle ? hljsStyle.innerHTML : ``

  clipboardDiv.innerHTML = modifyHtmlStructure(mergeCssWhenToHtmlFile(clipboardDiv.innerHTML, checkNeedFontawesomeClass(clipboardDiv)))

  clipboardDiv.innerHTML = clipboardDiv.innerHTML
    .replace(/([^-])top:(.*?)em/g, `$1transform: translateY($2em)`)
    .replace(
      /<span class="nodeLabel"([^>]*)><p[^>]*>(.*?)<\/p><\/span>/g,
      `<span class="nodeLabel"$1>$2</span>`,
    )
    .replace(
      /<span class="edgeLabel"([^>]*)><p[^>]*>(.*?)<\/p><\/span>/g,
      `<span class="edgeLabel"$1>$2</span>`,
    )

  const beforeNode = createEmptyNode()
  const afterNode = createEmptyNode()
  clipboardDiv.insertBefore(beforeNode, clipboardDiv.firstChild)
  clipboardDiv.appendChild(afterNode)

  const nodes = clipboardDiv.querySelectorAll(`.nodeLabel`)
  nodes.forEach((node) => {
    const parent = node.parentElement!
    const xmlns = parent.getAttribute(`xmlns`)!
    const style = parent.getAttribute(`style`)!
    const section = document.createElement(`section`)
    section.setAttribute(`xmlns`, xmlns)
    section.setAttribute(`style`, style)
    section.innerHTML = parent.innerHTML

    const grand = parent.parentElement!
    grand.innerHTML = ``
    grand.appendChild(section)
  })

  const container = clipboardDiv.querySelector(`.mermaid-diagram`)

  if (container && !isSvgBackgroundless) {
    const tspans = container.querySelectorAll<SVGElement>(`svg tspan`)

    tspans.forEach((tspan) => {
      tspan.style.setProperty(`fill`, `#333333`, `important`)
      tspan.style.setProperty(`color`, `#333333`, `important`)
      tspan.style.setProperty(`stroke`, `none`, `important`)
    })
  }

  const hasAdmonition = clipboardDiv.querySelector(`.admonition`)
  const hasChat = clipboardDiv.querySelector(`.chat-container`)

  return [
    hasAdmonition && admonition_css,
    hasChat && chatMessage_css,
    hljsCssText,
  ].filter(Boolean).join(``)
}

export function renderMarkdown(raw: string, renderer: RendererAPI) {
  // 解析 front-matter 和正文
  const { markdownContent, readingTime }
    = renderer.parseFrontMatterAndContent(raw)

  // marked -> html
  let html = marked.parse(markdownContent) as string

  nextTick().then(() => {
    requestAnimationFrame(() => {
      getOrRenderMermaidSvg()
      getOrRenderInfographicSvg()
    })
  })

  // XSS 处理
  // Local sticker images use blob:/data: URLs, which the default URI
  // allowlist would strip. Extend it without weakening other schemes.
  html = DOMPurify.sanitize(html, {
    ADD_TAGS: [`mp-common-profile`],
    ADD_ATTR: [`target`, `rel`, `data-emoji-id`, `data-asset-id`, `class`, `style`],
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  })

  return { html, readingTime }
}

export function postProcessHtml(baseHtml: string, reading: ReadTimeResults, renderer: RendererAPI): string {
  // 阅读时间及字数统计
  let html = baseHtml
  html = renderer.buildReadingTime(reading) + html
  // 去除第一行的 margin-top
  html = html.replace(/(style=".*?)"/, `$1;margin-top: 0"`)
  // 引用脚注
  html += renderer.buildFootnotes()
  // 附加的一些 style
  html += renderer.buildAddition()
  if (renderer.getOpts().isMacCodeBlock) {
    html += `
        <style>
          .hljs.code__pre > .mac-sign {
            display: flex;
          }
        </style>
      `
  }
  html += `
    <style>
      .code__pre {
        padding: 0 !important;
      }

      .hljs.code__pre code {
        display: -webkit-box;
        padding: 0.5em 1em 1em;
        overflow-x: auto;
        text-indent: 0;
      }
      h2 strong {
        color: inherit !important;
      }
    </style>
  `
  // 包裹 HTML
  return renderer.createContainer(html)
}

export function modifyHtmlContent(content: string, renderer: RendererAPI): string {
  const {
    markdownContent,
    readingTime: readingTimeResult,
  } = renderer.parseFrontMatterAndContent(content)

  let html = marked.parse(markdownContent) as string
  html = DOMPurify.sanitize(html, {
    ADD_TAGS: [`mp-common-profile`],
    ADD_ATTR: [`target`, `rel`],
  })
  return postProcessHtml(html, readingTimeResult, renderer)
}

export function delwsrv(src: string): string {
  if (src.includes(`wsrv.nl`) && src.includes(`url=`)) {
    try {
      const urlParam = new URL(src).searchParams.get(`url`)
      if (urlParam) {
        const decoded = decodeURIComponent(urlParam)
        return decoded
      }
    }
    catch (err) {
      console.warn(`无法解析图片 URL:`, src, err)
    }
  }
  return src
}

export async function withMinDuration<T>(
  task: Promise<T>,
  minMs = 300,
): Promise<T> {
  const start = Date.now()
  const result = await task
  const elapsed = Date.now() - start

  if (elapsed < minMs) {
    await new Promise(resolve => setTimeout(resolve, minMs - elapsed))
  }

  return result
}

export function splitPath(p: string, sep: string) {
  const isDir = p.endsWith(sep)

  const normalized = p.replace(new RegExp(`${sep}+$`), ``)
  const parts: string[] = normalized.split(sep).filter(Boolean)

  if (isDir) {
    return {
      type: `dir`,
      parentFolder: parts,
      filename: null,
    }
  }

  return {
    type: `file`,
    parentFolder: parts.slice(0, -1),
    filename: parts.at(-1) ?? null,
  }
}

/**
 * 转义 HTML 特殊字符
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, `&amp;`) // 转义 &
    .replace(/</g, `&lt;`) // 转义 <
    .replace(/>/g, `&gt;`) // 转义 >
    .replace(/"/g, `&quot;`) // 转义 "
    .replace(/'/g, `&#39;`) // 转义 '
}

/**
 * 首字母大写
 */
export function ucfirst(str: string) {
  return str.slice(0, 1).toUpperCase() + str.slice(1).toLowerCase()
}

export function simpleHash(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return Math.abs(hash).toString(36)
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }

  const kb = bytes / 1024

  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`
  }

  const mb = kb / 1024

  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`
  }

  const gb = mb / 1024

  return `${gb.toFixed(1)} GB`
}
