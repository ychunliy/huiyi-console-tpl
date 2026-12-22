import request from '../utils/request'

export type ShippingFilter = 'all' | 'shipped' | 'unshipped'
export type StatsRange = 'all' | 7 | 30 | 90

export interface StatsTotals {
  orders: number
  refunds: number
  refundKnown: number
  refundRate: number | null
  amountOrders: number
  sales: number | null
  aov: number | null
}
export interface ShopStatsData {
  selectedCurrency: string | null
  performanceOnly: boolean
  rangeDays: StatsRange
  trendUnit: 'month' | 'day'
  period: { start: string | null; end: string | null; previousStart: string | null; previousEnd: string | null }
  platforms: string[]
  currencies: string[]
  totals: StatsTotals
  previous: StatsTotals
  deltas: Record<'orders' | 'sales' | 'aov' | 'refundRate', number | null>
  statuses: Array<{ key: string; count: number }>
  shopStats: Array<{
    id: string; shopName: string; platform: string; orders: number; pending: boolean
    sales: number | null; amountOrders: number; avgValue: number | null
    salesDelta: number | null; trendValues: number[]
  }>
  trend: Array<{ date: string; orders: number; sales: number | null }>
  topRegions: Array<{ name: string; count: number }>
  priceBands: Array<{ label: string; count: number }>
  coverage: {
    cOrders: number; bOrders: number; unassignedBOrders: number; unknownCurrencyOrders: number
    missingRefundOrders: number; undatedOrders: number
  }
}
export const getShopStats = (params: {
  rangeDays: StatsRange; platform: string; currency: string; shipping: ShippingFilter; performanceOnly: '0' | '1'
}, signal?: AbortSignal) => request.get<{ code: number; message?: string; data: ShopStatsData }>(
  '/api/shop-stats', { params, signal }
)
