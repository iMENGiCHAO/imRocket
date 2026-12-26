/** 订阅请求头编辑文本 ↔ 对象（渲染层共用；最终安全校验在主进程 request-options.ts） */
export function headersToText(headers: unknown): string {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return ''
  return Object.keys(headers as Record<string, unknown>)
    .map((k) => k + ': ' + String((headers as Record<string, unknown>)[k] ?? ''))
    .join('\n')
}

/** 解析每行 Name: Value；空行与 # 注释忽略；缺冒号时报中文错误 */
export function parseHeaderText(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const lines = String(text ?? '').replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const idx = line.indexOf(':')
    if (idx <= 0) throw new Error('第 ' + (i + 1) + ' 行格式应为 Name: Value')
    const name = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (!name) throw new Error('第 ' + (i + 1) + ' 行缺少请求头名称')
    out[name] = value
  }
  return out
}