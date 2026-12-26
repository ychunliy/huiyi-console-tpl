import request from '../utils/request'

export type ShippingFilter = 'all' | 'shipped' | 'unshipped' | 'paid'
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
export interface SalesMemberStats {
  name: string
  orders: number
  amountOrders: number
  sales: number | null
  avgValue: number | null
}
export interface ExchangeRateCoverage {
  incomplete: boolean
  missingCurrencyOrders: number
  missingRateOrders: number
  missingCurrencies: string[]
}
export interface ShopStatsSummary {
  totals: StatsTotals
  deltas: Record<'orders' | 'sales' | 'aov' | 'refundRate', number | null>
  statuses: Array<{ key: string; count: number }>
  trend: Array<{ date: string; orders: number; sales: number | null }>
  topRegions: Array<{ name: string; count: number }>
  priceBands: Array<{ label: string; count: number }>
  coverage: {
    unknownCurrencyOrders: number
    missingRefundOrders: number
    undatedOrders: number
  }
}
export interface ShopStatsData extends ShopStatsSummary {
  previous: StatsTotals
  selectedCurrency: string | null
  performanceOnly: boolean
  rangeDays: 'all' | number
  trendUnit: 'month' | 'day'
  period: { start: string | null; end: string | null; previousStart: string | null; previousEnd: string | null }
  platforms: string[]
  currencies: string[]
  exchangeRate?: {
    source: string | null
    status: 'not_needed' | 'unavailable' | 'fresh' | 'stale'
    quoteDateFrom: string | null
    quoteDateTo: string | null
    current: ExchangeRateCoverage
    previous: ExchangeRateCoverage
  }
  shopStats: Array<{
    id: string; shopName: string; platform: string; orders: number; pending: boolean
    sales: number | null; amountOrders: number; avgValue: number | null
    salesDelta: number | null; trendValues: number[]; members?: SalesMemberStats[]
  }>
  salesDetails?: Record<string, { summary: ShopStatsSummary; members: Record<string, ShopStatsSummary> }>
  coverage: ShopStatsSummary['coverage'] & { cOrders: number; bOrders: number; unassignedBOrders: number }
}
type StatsPeriod = { rangeDays: StatsRange } | { startDate: string; endDate: string }
export const getShopStats = (params: StatsPeriod & {
  platform: string; currency?: string; shipping: ShippingFilter; performanceOnly: '0' | '1'
}, signal?: AbortSignal) => request.get<{ code: number; message?: string; data: ShopStatsData }>(
  '/api/shop-stats', { params, signal }
)
