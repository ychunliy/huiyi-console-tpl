// 编辑时保留原始路径；仅在展示和预览时拼接服务地址。
export function parseImageField(value: unknown): string[] {
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return []
    try {
      value = JSON.parse(text)
    } catch {
      value = text.split(/,\s*(?=https?:\/\/|\/?uploads\/)/i)
    }
  }
  const paths = Array.isArray(value) ? value : [value]
  return paths.filter((item): item is string => typeof item === 'string' && !!item.trim())
}

export function imageSources(value: unknown, baseURL: string) {
  const base = baseURL.replace(/\/+$/, '')
  return parseImageField(value).flatMap((raw, index) => {
    const path = raw.trim()
    if (/^https?:\/\//i.test(path)) return [{ index, src: path }]
    // 飞书文件标识不是可直接访问的地址，不参与预览，也不从编辑数据中移除。
    if (/^[a-z0-9]+$/i.test(path) || /^[a-z][\w+.-]*:/i.test(path)) return []
    return [{ index, src: `${base}/${path.replace(/^\/+/, '')}` }]
  })
}
