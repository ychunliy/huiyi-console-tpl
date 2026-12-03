import axios from 'axios'
import { baseURL } from '@/utils/request'
import { handleUnauthorized } from '@/utils/session'
export const mediaRequest = axios.create({ baseURL, timeout: 600000 })
mediaRequest.interceptors.request.use(config => {
  const token = localStorage.getItem('token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})
mediaRequest.interceptors.response.use(
  response => response,
  async error => {
    if (axios.isAxiosError(error)) await handleUnauthorized(error, true)
    return Promise.reject(error)
  }
)
// Media uploads deliberately do not retry automatically to avoid duplicate uploads.
export interface MediaAsset {
  id: string; name: string; kind: 'image' | 'video'; type: string; series: string; model: string;
  typeTags: string[]; seriesTags: string[]; modelTags: string[];
  sourceTypeTags: string[]; themeTags: string[]; sourceTags: string[]; aspectRatioTags: string[]; vehicleBrandTags: string[];
  sourceType: string; aspectRatio: string; vehicleBrand: string; vehicleBrandModel: string;
  commercialUseStatus: string; commercialUseStatusTags: string[]; licenseTerm: string; operatorName: string;
  sku: string; theme: string; creator: string; source: string; platform: string;
  status: 'draft' | 'published'; size: number; createdAt: string; demo: boolean; coverUrl: string; url: string; originalName: string
  importedFromOss: boolean
}
export interface OssImportPage {
  bucket?: string
  scanned: number; skipped: number; alreadyImported: number; pending: number; added: number
  nextCursor: string | null; sample: { key: string; size: number }[]
}
export const mediaError = (error: unknown) => {
  if (!axios.isAxiosError(error)) return error instanceof Error ? error.message : '操作失败'
  if (error.response?.status === 404 && ['接口不存在', undefined].includes(error.response?.data?.message)) return 'ERP 后端尚未加载素材接口，请重启 ERP 后端服务'
  return error.response?.data?.message || '素材服务请求失败，请检查本地服务是否启动'
}
export const mediaEndpoint = '/api/media-admin'
export const SERIES_OPTIONS = ['GR-Pro', 'GR-Ultra', 'GR-Air', 'Accessory', 'Phone Case', 'Car Mount'] as const
export type MetadataField = 'type' | 'series' | 'model' | 'sku' | 'platform' | 'creator' | 'theme' | 'source' | 'sourceType' | 'aspectRatio' | 'vehicleBrand' | 'commercialUseStatus'
export type MetadataOptions = Record<MetadataField, string[]>
export async function previewBlob(asset: MediaAsset): Promise<string> {
  const path = asset.demo ? `/demo/${asset.id}.svg` : asset.coverUrl.replace(/^\/media\//, '/file/')
  if (!path) return ''
  const response = await mediaRequest.get(`${mediaEndpoint}${path}`, { responseType: 'blob' })
  return URL.createObjectURL(response.data)
}
