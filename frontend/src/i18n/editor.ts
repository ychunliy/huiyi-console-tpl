import { i18nAddResources, i18nChangeLanguage, i18nGetResources } from '@wangeditor/editor'
import { i18n, type Locale } from './index'

// Reuse the editor's resource keys so toolbar labels and dialogs share our UI language.
const registered = new Set<string>()
function translateResources(source: Record<string, unknown>, language: Locale): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key,
    typeof value === 'string' ? i18n.global.t(value, {}, { locale: language })
      : translateResources(value as Record<string, unknown>, language)
  ]))
}
export function syncEditorLanguage(language: Locale) {
  if (language !== 'zh-CN' && language !== 'en' && !registered.has(language)) {
    i18nAddResources(language, translateResources(i18nGetResources('zh-CN'), language))
    registered.add(language)
  }
  i18nChangeLanguage(language)
}
