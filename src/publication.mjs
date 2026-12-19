const reserved = new Set(['about', 'archive', 'media', 'admin']);
const privateData = /-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_\w{20,}|gh[pousr]_[a-z0-9]{25,}|AKIA[A-Z0-9]{16}|(?:api[_-]?key|authorization|access[_-]?token|password|secret)\s*[:=]\s*["']?[^\s"']{10,}|(?:vless|ss|anytls|trojan):\/\/|https?:\/\/[^/\s]+:[^/@\s]+@/i;

export function checkPost(slug, raw) {
  if (!/^[a-z0-9-]{1,64}$/.test(slug) || reserved.has(slug)) {
    throw Error('文章路径无效或与内置页面冲突。');
  }
  if (privateData.test(raw)) {
    throw Error('文章包含疑似凭据或私人连接，请脱敏后再构建。');
  }
}
