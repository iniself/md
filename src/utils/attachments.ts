const MARKDOWN_SENSITIVE_RE = /[% ()<>[\]#?"]/g
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
// Characters invalid on Windows (also avoided cross-platform) and control chars.
// eslint-disable-next-line no-control-regex
const INVALID_FILENAME_RE = /[\\/:*?"<>|\u0000-\u001F]/

export function encodeMarkdownAttachmentPath(path: string): string {
  return path
    .split(`/`)
    .map(segment => segment.replace(MARKDOWN_SENSITIVE_RE, char =>
      `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, `0`)}`))
    .join(`/`)
}

export function decodeMarkdownAttachmentPath(path: string): string {
  try {
    return decodeURIComponent(path)
  }
  catch {
    return path
  }
}

export function escapeMarkdownLinkText(text: string): string {
  return text.replace(/([\\[\]])/g, `\\$1`)
}

export function validateAttachmentFileName(name: string): string | null {
  const raw = name || ``
  if (!raw.trim()) {
    return `文件名不能为空`
  }
  if (raw === `.` || raw === `..`) {
    return `文件名不合规`
  }
  if (INVALID_FILENAME_RE.test(raw)) {
    return `文件名包含跨平台非法字符（\\ / : * ? " < > |），请重命名后重试`
  }
  if (/[ .]$/.test(raw)) {
    return `文件名不能以空格或点结尾，请重命名后重试`
  }
  if (WINDOWS_RESERVED_RE.test(raw)) {
    return `文件名使用了系统保留名称，请重命名后重试`
  }
  if (raw.length > 200) {
    return `文件名过长，请重命名后重试`
  }
  return null
}

export function splitFileName(name: string): { base: string, ext: string } {
  const idx = name.lastIndexOf(`.`)
  if (idx <= 0) {
    return { base: name, ext: `` }
  }
  return { base: name.slice(0, idx), ext: name.slice(idx) }
}
