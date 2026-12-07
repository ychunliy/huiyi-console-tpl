import { computed, watch } from 'vue'
import { createI18n } from 'vue-i18n'
import zhCN from 'element-plus/es/locale/lang/zh-cn'
import en from 'element-plus/es/locale/lang/en'
import fr from 'element-plus/es/locale/lang/fr'
import it from 'element-plus/es/locale/lang/it'
import de from 'element-plus/es/locale/lang/de'
import es from 'element-plus/es/locale/lang/es'
import ja from 'element-plus/es/locale/lang/ja'
import { uiMessages } from './catalog'

export const languages = [
  { code: 'zh-CN', label: '中文' }, { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' }, { code: 'it', label: 'Italiano' },
  { code: 'de', label: 'Deutsch' }, { code: 'es', label: 'Español' },
  { code: 'ja', label: '日本語' }
] as const
export type Locale = typeof languages[number]['code']
export function normalizeLocale(value: string | null | undefined): Locale | undefined {
  const base = value?.trim().toLowerCase().split(/[-_]/)[0]
  return base === 'zh' ? 'zh-CN' : languages.find(item => item.code === base)?.code
}
function initialLocale(): Locale {
  return (navigator.languages?.length ? navigator.languages : [navigator.language]).map(normalizeLocale).find(Boolean) || 'en'
}
export const i18n = createI18n({
  legacy: false,
  globalInjection: true,
  locale: initialLocale(),
  fallbackLocale: 'en',
  missingWarn: false,
  fallbackWarn: false,
  warnHtmlMessage: false,
  messages: uiMessages
})
export const { t, te, locale } = i18n.global
const elementLanguages = { 'zh-CN': zhCN, en, fr, it, de, es, ja }
export const elementLocale = computed(() => elementLanguages[locale.value as Locale] || en)
function syncBrowserLocale() { locale.value = initialLocale() }
window.addEventListener('languagechange', syncBrowserLocale)
window.addEventListener('pageshow', syncBrowserLocale)
const stopWatching = watch(locale, language => { document.documentElement.lang = language }, { immediate: true })
if (import.meta.hot) import.meta.hot.dispose(() => {
  stopWatching()
  window.removeEventListener('languagechange', syncBrowserLocale)
  window.removeEventListener('pageshow', syncBrowserLocale)
})
