<template>
  <div class="shop-stats">
    <!-- 页头 -->
    <div class="page-head">
      <div class="head-left">
        <h1>{{ $t("店铺数据概览") }}</h1>
        <p>{{ $t("各店铺订单与销售表现概览") }}</p>
      </div>
      <div class="head-right">
        <el-select v-model="platformFilter" class="platform-select order-platform" :aria-label="$t('平台')" @change="changePlatform">
          <el-option :label="$t('全部平台')" value="all" />
          <el-option v-for="key in report?.platforms" :key="key" :label="platformName(key)" :value="key" />
        </el-select>
        <el-select v-model="currencyFilter" class="platform-select" :aria-label="$t('展示币种')"
          :placeholder="$t('展示币种')" :disabled="loading || !currencyOptions.length" @change="load">
          <el-option v-for="code in currencyOptions" :key="code" :label="code" :value="code" />
        </el-select>
        <el-select v-model="shippingFilter" class="platform-select" :aria-label="$t('订单状态')" @change="load">
          <el-option v-if="canFilterBShipping" :label="$t('全部发货状态')" value="all" />
          <el-option :label="$t('已发货')" value="shipped" />
          <el-option v-if="canFilterBShipping" :label="$t('未发货')" value="unshipped" />
          <el-option v-if="canFilterPaid" :label="$t('已付款')" value="paid" />
        </el-select>
        <el-popover v-model:visible="datePickerOpen" trigger="click" placement="bottom-start"
          width="auto" :persistent="false">
          <template #reference>
            <el-button class="date-trigger" :aria-label="$t('选择日期') + '：' + dateFilterLabel" :aria-expanded="datePickerOpen">
              <el-icon><Calendar /></el-icon>
              <span>{{ dateFilterLabel }}</span>
              <el-icon><ArrowDown /></el-icon>
            </el-button>
          </template>
          <div class="date-panel" @keydown.esc.stop="datePickerOpen = false">
            <div class="date-shortcuts">
              <el-button v-for="{ value, label } in datePresets" :key="value" size="small"
                :type="dateFilter === value ? 'primary' : 'default'"
                :aria-pressed="dateFilter === value" @click="setDateFilter(value)">{{ $t(label) }}</el-button>
            </div>
            <el-date-picker-panel v-if="datePickerOpen" :model-value="dateRange" type="daterange"
              value-format="YYYY-MM-DD" :disabled-date="isFutureDate" :border="false" single-panel
              @update:model-value="setCustomRange" />
          </div>
        </el-popover>
      </div>
    </div>

    <div class="report-body" v-loading="loading">
      <el-empty v-if="errorMessage" :description="errorMessage">
        <el-button type="primary" @click="load">{{ $t('重试') }}</el-button>
      </el-empty>
      <template v-else-if="report">
        <div class="report-info">
          <span v-if="report.period.start">{{ report.period.start }}<template v-if="report.period.end !== report.period.start"> 至 {{ report.period.end }}</template></span>
          <span v-if="chartSummary?.coverage.undatedOrders" class="notice">{{ chartSummary.coverage.undatedOrders }} 单无日期，不计入趋势</span>
          <span v-if="selectedMember || selectedTeam">{{ chartScopeText }} · {{ orderCount(chartOrders) }}</span>
          <span v-else-if="!showMemberSales">C端 {{ report.coverage.cOrders }} 单 · B端 {{ report.coverage.bOrders }} 单</span>
          <span v-if="!showMemberSales && report.coverage.unassignedBOrders" class="notice">B端 {{ report.coverage.unassignedBOrders }} 单未归组，未纳入统计</span>
          <span v-if="hasChartSales">{{ currency }} 金额统计 {{ chartSummary?.totals.amountOrders }} 单</span>
          <span v-if="exchangeRate && rateDate" :class="{ notice: exchangeRate.status === 'stale' }">
            {{ exchangeRate.status === 'stale' ? '使用上次可用汇率' : '参考汇率' }}：{{ exchangeRate.source }} · 报价日期 {{ rateDate }}
          </span>
          <el-popover trigger="click" placement="bottom" :width="310">
            <template #reference><el-button link type="primary">{{ $t('统计口径') }}</el-button></template>
            <div class="report-rules">
              <p>C端按下单日期和店铺统计。B端按业务日期统计，只纳入成功匹配到五个销售组的订单，已核准视为已发货。优先匹配 U9 销售业务员，缺失时取业务员。占比按当前纳入统计的订单总数计算。<template v-if="report.period.previousStart">上期：{{ report.period.previousStart }} 至 {{ report.period.previousEnd }}。</template></p>
              <p>C端默认统计「已发货」，不含「已完成」。「已付款」单独查看 Shopify 和天猫已付款未发货、亚马逊已完成支付授权待发货、京东和抖音已付款待审核，不含B端。B端「已发货」含已发货、已完成和已核准；「未发货」含待付款、待发货。</p>
              <p>全部平台默认显示 CNY，也可选本期实际参与金额统计的币种。切换展示币种不会过滤订单。本期与上期按同一份最新市场参考汇率折算；历史报表金额也会随汇率变化，财务对账以原始订单金额为准。</p>
              <p>C端按可核实的实付统计，不把支付授权或应付金额当实付；B端销售额取订单总额及对应的核算币种。客单价按计入金额的单数计算。缺少原币种或汇率时，不展示该期的金额汇总。</p>
              <p>退款率为有退款金额的订单数 ÷ 当前范围内的订单数，B端按退货金额判断。{{ chartSummary?.coverage.missingRefundOrders ?? 0 }} 单缺少退款金额；全部缺失时显示 —。</p>
            </div>
          </el-popover>
          <el-checkbox v-if="platformFilter !== 'b2b'" v-model="performanceOnly" @change="load">C端金额仅计业绩单</el-checkbox>
        </div>
        <div v-if="rateNotices.length" class="report-fx-notice" role="status">
          <div v-for="notice in rateNotices" :key="notice">{{ notice }}</div>
        </div>
        <el-empty v-if="!totalOrders && !(platformFilter === 'b2b' && report.salesDetails)" :description="$t('当前筛选条件下暂无订单')" />
        <template v-else>
          <!-- KPI -->
          <div v-if="chartSummary" class="kpi-grid">
            <div v-for="k in kpis" :key="k.key" class="kpi-card">
              <div class="kpi-top">
                <span class="kpi-label">{{ $t(k.label) }}</span>
                <span class="kpi-dot" :style="{ background: k.color }"></span>
              </div>
              <div class="kpi-value">
                {{ k.value }}<span v-if="k.suffix" class="kpi-affix"> {{ k.suffix }}</span>
              </div>
              <div v-if="report.period.previousStart" class="kpi-delta" :class="deltaClass(k)">
                <template v-if="k.delta !== null">
                  <span v-if="k.delta" class="delta-arrow">{{ k.delta >= 0 ? '▲' : '▼' }}</span>
                  <span>{{ Math.abs(k.delta).toFixed(1) }}%</span>
                </template>
                <span v-else class="delta-none">—</span>
                <span class="delta-hint">{{ $t("较上一周期") }}</span>
              </div>
            </div>
          </div>

          <!-- 第一行：店铺表现 + 状态环形 -->
          <div class="chart-row">
            <section class="panel span-8">
              <header class="panel-head group-head">
                <div>
                  <h3>{{ $t(performanceTitle) }}</h3>
                  <p class="panel-desc">{{ rankingSummary }}</p>
                </div>
                <div v-if="hasSales || platformFilter === 'b2b'" class="metric-switch">
                  <button type="button" class="metric-orders" :class="{ active: !bySales && !showMemberSales }"
                    :aria-pressed="!bySales && !showMemberSales" @click="setRankingMetric('orders')">{{ $t('订单量') }}</button>
                  <button v-if="hasSales" type="button" class="metric-sales" :class="{ active: bySales }"
                    :aria-pressed="bySales" @click="setRankingMetric('sales')">{{ $t('销售额') }}</button>
                  <button v-if="platformFilter === 'b2b'" type="button" class="metric-orders" :class="{ active: showMemberSales }"
                    :aria-pressed="showMemberSales" @click="setRankingMetric('members')">{{ $t('个人销售') }}</button>
                </div>
              </header>
              <div v-if="isSalesScope" class="sales-filters">
                <el-select v-model="teamFilter" filterable :aria-label="$t('销售组')" @change="changeSalesTeam">
                  <el-option :label="$t('全部销售组')" value="" />
                  <el-option v-for="team in groups" :key="team.id" :label="team.shopName" :value="team.id" :disabled="team.pending" />
                </el-select>
                <el-select v-if="showMemberSales" :model-value="selectedMember?.key ?? ''" filterable
                  :aria-label="$t('个人销售')" :placeholder="$t('暂无可统计成员')" :disabled="!memberSales.length" @change="selectMember">
                  <el-option v-for="member in memberSales" :key="member.key"
                    :label="selectedTeam ? member.name : member.name + ' · ' + member.teamName" :value="member.key" />
                </el-select>
              </div>
              <div v-if="showMemberSales" class="shop-list member-panel">
                <table v-if="memberSales.length" :aria-label="$t('个人销售')">
                  <thead>
                    <tr>
                      <th scope="col">{{ $t('姓名') }}</th>
                      <th scope="col">{{ $t('销售组') }}</th>
                      <th scope="col">{{ $t('订单量') }}</th>
                      <th scope="col">{{ $t('销售额') }}{{ currency ? ' · ' + currency : '' }}</th>
                      <th scope="col">{{ $t('平均客单价') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="member in memberSales" :key="member.key" :class="{ 'is-selected': selectedMember?.key === member.key }">
                      <th scope="row">
                        <button v-if="report.salesDetails" type="button" class="scope-link"
                          :aria-pressed="selectedMember?.key === member.key" @click="selectMember(member.key)">{{ member.name }}</button>
                        <template v-else>{{ member.name }}</template>
                      </th>
                      <td>{{ member.teamName }}</td>
                      <td>{{ member.orders.toLocaleString(locale) }}</td>
                      <td>{{ formatMoney(member.sales) }}</td>
                      <td>{{ formatMoney(member.avgValue) }}</td>
                    </tr>
                  </tbody>
                </table>
                <p v-else class="member-empty">{{ $t('暂无可统计成员') }}</p>
              </div>
              <div v-else class="shop-list" :class="{ 'teams-only': teamsOnly && !bySales }">
                <div v-for="(s, i) in shopStats" :key="s.id" class="shop-row">
                  <span class="rank" :class="{ 'is-top': i < 3 && !s.pending && (!bySales || s.sales !== null) }">{{ s.pending || (bySales && s.sales === null) ? '—' : i + 1 }}</span>
                  <div class="shop-meta">
                    <div class="shop-name" :title="s.shopName">
                      <button v-if="platformFilter === 'b2b' && report.salesDetails && !s.pending" type="button" class="scope-link"
                        :aria-pressed="selectedTeam?.id === s.id" @click="selectTeam(s.id)">{{ s.shopName }}</button>
                      <template v-else>{{ s.shopName }}</template>
                    </div>
                    <div v-if="!teamsOnly || bySales" class="shop-sub">
                      <span v-if="!teamsOnly" class="platform-chip" :style="{ color: s.color, background: s.colorSoft }">{{ s.platformLabel }}</span>
                      <span v-if="bySales && !s.pending">{{ s.orders.toLocaleString(locale) }} {{ $t('单') }}</span>
                      <span v-if="bySales && s.sales !== null" class="sep">·</span>
                      <span v-if="bySales && s.sales !== null">{{ $t('客单') }} {{ formatMoney(s.avgValue) }}</span>
                    </div>
                  </div>
                  <div class="shop-bar">
                    <div class="bar-track">
                      <div class="bar-fill" :style="{ width: s.barWidth + '%', background: s.color }"></div>
                    </div>
                  </div>
                  <div v-if="s.pending" class="shop-sales order-share">{{ $t('待同步') }}</div>
                  <div v-else class="shop-sales">
                    <div class="value">{{ bySales ? formatMoney(s.sales) : s.orders.toLocaleString(locale) + ' ' + $t('单') }}</div>
                    <div v-if="!bySales" class="order-share">{{ (s.orders / (totalOrders || 1) * 100).toFixed(1) }}%</div>
                    <div v-else-if="s.salesDelta !== null" class="delta" :class="s.salesDelta >= 0 ? 'up' : 'down'">
                      {{ s.salesDelta === 0 ? '' : s.salesDelta > 0 ? '▲' : '▼' }} {{ Math.abs(s.salesDelta).toFixed(1) }}%
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section class="panel span-4">
              <header class="panel-head">
                <div>
                  <h3>{{ $t("订单状态分布") }}</h3>
                  <p v-if="isSalesScope" class="panel-desc">{{ chartScopeText }}</p>
                </div>
              </header>
              <el-empty v-if="showMemberSales && !selectedMember" :description="$t('暂无可统计成员')" :image-size="72" />
              <div v-else class="donut-wrap">
                <svg class="donut" viewBox="0 0 160 160" @pointermove="hoverDonut" @pointerleave="clearHover">
                  <g transform="rotate(-90 80 80)">
                    <circle cx="80" cy="80" r="58" fill="none" stroke="#f1f5f9" stroke-width="20" />
                    <circle
                      v-for="seg in statusSegments" :key="seg.key"
                      cx="80" cy="80" r="58" fill="none"
                      :stroke="seg.color" :stroke-width="hover?.status === seg.key ? 24 : 20"
                      :opacity="hover?.status && hover.status !== seg.key ? 0.45 : 1"
                      :stroke-dasharray="seg.dash" :stroke-dashoffset="seg.offset"
                    />
                  </g>
                  <text x="80" y="76" text-anchor="middle" class="donut-num">{{ chartOrders }}</text>
                  <text x="80" y="97" text-anchor="middle" class="donut-cap">{{ $t("总订单") }}</text>
                </svg>
                <ul class="donut-legend">
                  <li v-for="seg in statusSegments" :key="seg.key" :class="{ highlighted: hover?.status === seg.key }"
                    @pointermove="hoverStatus($event, seg)" @pointerleave="clearHover">
                    <span class="dot" :style="{ background: seg.color }"></span>
                    <span class="lg-label">{{ $t(seg.label) }}</span>
                    <span class="lg-val">{{ seg.count }}</span>
                    <span class="lg-pct">{{ seg.percent }}%</span>
                  </li>
                </ul>
              </div>
            </section>
          </div>

          <!-- 第二行：订单趋势 + 地区 -->
          <div class="chart-row">
            <section class="panel span-7">
              <header class="panel-head">
                <div>
                  <h3>{{ $t("订单趋势") }}</h3>
                  <p class="panel-desc">{{ trendScope }} · {{ chartScopeText }}{{ metric === 'sales' && currency ? ' · ' + currency : '' }}</p>
                </div>
                <div class="metric-switch">
                  <button
                    type="button"
                    class="metric-orders"
                    :class="{ active: metric === 'orders' }"
                    @click="setTrendMetric('orders')"
                  ><span class="metric-dot"></span>{{ $t("订单量") }}</button>
                  <button
                    type="button"
                    class="metric-sales"
                    :class="{ active: metric === 'sales' }"
                    @click="setTrendMetric('sales')"
                  ><span class="metric-dot"></span>{{ $t("销售额") }}</button>
                </div>
              </header>
              <el-empty v-if="!chartOrders" :description="$t('当前筛选条件下暂无订单')" :image-size="72" />
              <el-empty v-else-if="!trend.length" :description="$t('暂无带日期的订单')" :image-size="72" />
              <el-empty v-else-if="metric === 'sales' && !hasChartSales" :description="noSales" :image-size="72" />
              <div v-else class="chart-body">
                <svg class="chart-svg" viewBox="0 0 760 260" preserveAspectRatio="xMidYMid meet"
                  @pointermove="hoverTrend($event, 'trend')" @pointerleave="clearHover">
                  <defs>
                    <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" :stop-color="metricColor" stop-opacity="0.28" />
                      <stop offset="100%" :stop-color="metricColor" stop-opacity="0" />
                    </linearGradient>
                  </defs>
                  <!-- 网格与 Y 轴 -->
                  <g v-for="(t, i) in trendYLabels" :key="`gy-${i}`">
                    <line
                      :x1="CH.l" :y1="t.y" :x2="CH.w - CH.r" :y2="t.y"
                      stroke="#eef2f7" stroke-width="1"
                    />
                    <text :x="CH.l - 10" :y="t.y + 4" text-anchor="end" class="axis-text">{{ t.label }}</text>
                  </g>
                  <!-- X 轴刻度 -->
                  <text
                    v-for="(t, i) in trendXLabels" :key="`gx-${i}`"
                    :x="t.x" :y="CH.h - 8" text-anchor="middle" class="axis-text"
                  >{{ t.label }}</text>
                  <!-- 面积 + 折线 -->
                  <path :d="trendAreaPath" fill="url(#trendFill)" />
                  <path :d="trendLinePath" fill="none" :stroke="metricColor" stroke-width="2.5" stroke-linejoin="round" />
                  <circle
                    v-for="(p, i) in trendPoints" :key="`pt-${i}`"
                    :cx="p.x" :cy="p.y" :r="trend.length <= 7 ? 3.5 : 0"
                    fill="#fff" :stroke="metricColor" stroke-width="2"
                  />
                  <g v-if="hover?.chart === 'trend' && hover.point" class="chart-cursor">
                    <line :x1="hover.point.x" :x2="hover.point.x" :y1="CH.t" :y2="CH.h - CH.b" />
                    <circle :cx="hover.point.x" :cy="hover.point.y" r="5" :fill="hover.point.color" />
                  </g>
                </svg>
              </div>
            </section>

            <section class="panel span-5">
              <header class="panel-head">
                <div>
                  <h3>{{ $t("收货地区 TOP 6") }}</h3>
                  <p v-if="isSalesScope" class="panel-desc">{{ chartScopeText }}</p>
                </div>
                <span class="panel-hint">{{ $t("按订单数") }}</span>
              </header>
              <el-empty v-if="!topRegions.length" :description="$t('当前筛选条件下暂无订单')" :image-size="72" />
              <ul v-else class="region-list">
                <li v-for="r in topRegions" :key="r.name">
                  <span class="rg-name" :title="r.name">{{ r.name }}</span>
                  <div class="rg-track">
                    <div class="rg-fill" :style="{ width: r.pct + '%' }"></div>
                  </div>
                  <span class="rg-val">{{ r.count }}</span>
                  <span class="rg-pct">{{ r.share }}%</span>
                </li>
              </ul>
            </section>
          </div>

          <!-- 第三行：多店铺趋势 + 客单价分布 -->
          <div class="chart-row">
            <section class="panel span-7">
              <header class="panel-head">
                <div>
                  <h3>{{ $t(groupTrendTitle) }}</h3>
                  <p v-if="isSalesScope" class="panel-desc">{{ chartScopeText }}</p>
                </div>
                <span class="panel-hint">{{ trendScope }}<template v-if="multiBySales"> · {{ currency }}</template></span>
              </header>
              <el-empty v-if="!chartOrders" :description="$t('当前筛选条件下暂无订单')" :image-size="72" />
              <el-empty v-else-if="!trend.length" :description="$t('暂无带日期的订单')" :image-size="72" />
              <el-empty v-else-if="multiBySales && !hasChartSales" :description="noSales" :image-size="72" />
              <div v-else class="chart-body">
                <svg class="chart-svg" viewBox="0 0 760 260" preserveAspectRatio="xMidYMid meet"
                  @pointermove="hoverTrend($event, 'multi')" @pointerleave="clearHover">
                  <g v-for="(t, i) in multiYLabels" :key="`my-${i}`">
                    <line
                      :x1="CH.l" :y1="t.y" :x2="CH.w - CH.r" :y2="t.y"
                      stroke="#eef2f7" stroke-width="1"
                    />
                    <text :x="CH.l - 10" :y="t.y + 4" text-anchor="end" class="axis-text">{{ t.label }}</text>
                  </g>
                  <text
                    v-for="(t, i) in trendXLabels" :key="`mx-${i}`"
                    :x="t.x" :y="CH.h - 8" text-anchor="middle" class="axis-text"
                  >{{ t.label }}</text>
                  <g v-for="s in multiSeries" :key="s.id" :data-series="s.id"
                    :opacity="hover?.series && hover.series !== s.id ? 0.28 : 1">
                    <circle v-if="s.point" :cx="s.point.x" :cy="s.point.y" r="3.5" :fill="s.color" />
                    <path v-else :d="s.path" fill="none" :stroke="s.color" :stroke-width="hover?.series === s.id ? 3.5 : 2" stroke-linejoin="round" opacity="0.92" />
                  </g>
                  <g v-if="hover?.chart === 'multi' && hover.point" class="chart-cursor">
                    <line :x1="hover.point.x" :x2="hover.point.x" :y1="CH.t" :y2="CH.h - CH.b" />
                    <circle :cx="hover.point.x" :cy="hover.point.y" r="5" :fill="hover.point.color" />
                  </g>
                </svg>
                <ul class="line-legend">
                  <li v-for="s in multiSeries" :key="s.id" :class="{ highlighted: hover?.series === s.id }"
                    @pointermove="hoverSeries($event, s)" @pointerleave="clearHover">
                    <span class="line-dash" :style="{ background: s.color }"></span>
                    <span class="lg-label">{{ s.label }}</span>
                  </li>
                </ul>
              </div>
            </section>

            <section class="panel span-5">
              <header class="panel-head">
                <div>
                  <h3>{{ $t("客单价分布") }}</h3>
                  <p v-if="isSalesScope" class="panel-desc">{{ chartScopeText }}</p>
                </div>
                <span class="panel-hint">{{ currency }} {{ $t('按订单金额分档') }}</span>
              </header>
              <el-empty v-if="!hasChartSales" :description="noSales" :image-size="72" />
              <div v-else class="price-chart">
                <div class="price-bars">
                  <div v-for="b in priceBands" :key="b.label" class="price-item"
                    @pointermove="hoverBand($event, b)" @pointerleave="clearHover">
                    <span class="price-count">{{ b.count }}</span>
                    <div class="price-track">
                      <div class="price-bar" :style="{ height: b.height + '%' }"></div>
                    </div>
                    <span class="price-label">{{ b.label }}</span>
                  </div>
                </div>
                <p v-if="topPriceBand" class="price-note">
                  {{ $t("主价格带") }} <strong>{{ topPriceBand.label }}</strong>{{ $t("，占") }} {{ topPriceBand.share }}%
                </p>
              </div>
            </section>
          </div>
        </template>
      </template>
    </div>
    <Teleport to="body">
      <div v-if="hover" class="chart-tooltip" role="tooltip" :style="hover.position">
        <strong>{{ hover.title }}</strong>
        <div v-for="(row, i) in hover.rows" :key="i" class="tip-row" :class="{ emphasis: row.active }">
          <i :style="{ background: row.color }"></i>
          <span>{{ row.label }}</span>
          <b>{{ row.value }}</b>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { ArrowDown, Calendar } from '@element-plus/icons-vue'
import { isAxiosError } from 'axios'
import { locale, t } from '@/i18n'
import { PAID_ORDER_PLATFORMS, PLATFORM_LABELS, STATUS_LABELS } from '@/api/order'
import { hasModule } from '@/utils/access'
import { getShopStats, type ShopStatsData, type ShippingFilter, type StatsRange } from '@/api/shopStats'

const datePresets: { value: StatsRange; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
  { value: 90, label: '近 90 天' }
]
type DateFilter = StatsRange | [string, string]
const dateFilter = ref<DateFilter>('all')
const datePickerOpen = ref(false)
const dateRange = computed(() => Array.isArray(dateFilter.value) ? dateFilter.value : null)
const dateFilterLabel = computed(() => {
  const value = dateFilter.value
  if (!Array.isArray(value)) return t(datePresets.find(preset => preset.value === value)?.label ?? '全部时间')
  return value[0] === value[1] ? value[0] : `${value[0]} ${t('至')} ${value[1]}`
})
const platformFilter = ref('all')
const currencyFilter = ref('CNY')
const bShippingFilter = ref<Exclude<ShippingFilter, 'paid'>>('all')
const cShippingFilter = ref<'shipped' | 'paid'>('shipped')
const performanceOnly = ref(false)
const metric = ref<'orders' | 'sales'>('orders')
type RankingMetric = 'orders' | 'sales' | 'members'
const rankingMetric = ref<RankingMetric>()
const teamFilter = ref('')
const memberFilter = ref('')
const report = shallowRef<ShopStatsData>()
const loading = ref(true)
const errorMessage = ref('')
let pending: AbortController | undefined
const currencyOptions = computed(() => {
  const codes = report.value?.currencies ?? []
  return platformFilter.value === 'all' ? ['CNY', ...codes.filter(code => code !== 'CNY')] : codes
})

const canFilterBShipping = computed(() => platformFilter.value === 'b2b' ||
  (platformFilter.value === 'all' && hasModule('b2b_orders') && (report.value?.platforms.includes('b2b') ?? true)))
const canFilterPaid = computed(() => hasModule('orders') && PAID_ORDER_PLATFORMS.has(platformFilter.value))
const shippingFilter = computed<ShippingFilter>({
  get: () => canFilterPaid.value && cShippingFilter.value === 'paid' ? 'paid'
    : canFilterBShipping.value ? bShippingFilter.value : 'shipped',
  set: value => {
    cShippingFilter.value = value === 'paid' ? 'paid' : 'shipped'
    if (value !== 'paid' && canFilterBShipping.value) bShippingFilter.value = value
  }
})

const beijingDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
})
function isFutureDate(date: Date) {
  const parts = beijingDay.formatToParts(new Date())
  const year = Number(parts.find(part => part.type === 'year')?.value)
  const month = Number(parts.find(part => part.type === 'month')?.value)
  const day = Number(parts.find(part => part.type === 'day')?.value)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) > Date.UTC(year, month - 1, day)
}

function setDateFilter(value: DateFilter) {
  datePickerOpen.value = false
  if (dateFilter.value === value || (Array.isArray(value) && value[0] === dateRange.value?.[0] && value[1] === dateRange.value?.[1])) return
  dateFilter.value = value
  void load()
}

function setCustomRange(value: unknown) {
  if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string') {
    setDateFilter([value[0], value[1]])
  }
}

function changePlatform() {
  rankingMetric.value = undefined
  teamFilter.value = ''
  memberFilter.value = ''
  if (platformFilter.value === 'b2b') metric.value = 'orders'
  currencyFilter.value = platformFilter.value === 'all' ? 'CNY' : ''
  if (!canFilterPaid.value) cShippingFilter.value = 'shipped'
  load()
}

async function load() {
  clearHover()
  pending?.abort()
  const controller = new AbortController()
  pending = controller
  loading.value = true
  errorMessage.value = ''
  const date = dateFilter.value
  const [startDate, endDate] = Array.isArray(date) ? date : []
  try {
    const { data } = await getShopStats({
      ...(Array.isArray(date) ? { startDate: date[0], endDate: date[1] } : { rangeDays: date }),
      platform: platformFilter.value,
      ...(currencyFilter.value ? { currency: currencyFilter.value } : {}),
      shipping: shippingFilter.value,
      performanceOnly: performanceOnly.value ? '1' : '0'
    }, controller.signal)
    if (controller.signal.aborted) return
    if (data.code !== 200 || !data.data) throw new Error('Invalid report')
    if (startDate && endDate && (data.data.rangeDays === 'all' || data.data.period.start !== startDate || data.data.period.end !== endDate)) {
      throw new Error('Requested date range not returned')
    }
    if (platformFilter.value === 'b2b' && !data.data.salesDetails) {
      throw new Error('B2B report does not include sales details')
    }
    currencyFilter.value = data.data.selectedCurrency ?? (platformFilter.value === 'all' ? 'CNY' : '')
    report.value = data.data
    if (teamFilter.value && !selectedTeam.value) {
      teamFilter.value = ''
      memberFilter.value = ''
    }
    if (showMemberSales.value) memberFilter.value = selectedMember.value?.key ?? ''
    if (!hasSales.value) metric.value = 'orders'
  } catch (error) {
    if (controller.signal.aborted) return
    errorMessage.value = (isAxiosError(error) && error.response?.data?.message) || t('店铺数据加载失败，请重试')
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}
let refreshTimer: number | undefined
let active = false
async function refreshWhileOpen(first = false) {
  if (first || (!loading.value && !document.hidden)) await load()
  if (active) refreshTimer = window.setTimeout(() => void refreshWhileOpen(), 60 * 60 * 1000)
}
onMounted(() => {
  active = true
  void refreshWhileOpen(true)
})
onUnmounted(() => {
  active = false
  window.clearTimeout(refreshTimer)
  pending?.abort()
})

const platformName = (key: string) => key === 'b2b' ? t('B端订单') : t(PLATFORM_LABELS[key] || key)
const platformScopeText = computed(() => platformFilter.value === 'all' ? t('全部平台') : platformName(platformFilter.value))
const currency = computed(() => report.value?.selectedCurrency || '')
const totalOrders = computed(() => report.value?.totals.orders ?? 0)
const hasSales = computed(() => report.value?.totals.sales != null)
const exchangeRate = computed(() => report.value?.exchangeRate)
const rateDate = computed(() => {
  const fx = exchangeRate.value
  if (!fx?.quoteDateFrom) return ''
  return fx.quoteDateTo && fx.quoteDateTo !== fx.quoteDateFrom
    ? fx.quoteDateFrom + ' 至 ' + fx.quoteDateTo : fx.quoteDateFrom
})
const rateNotices = computed(() => {
  const fx = exchangeRate.value
  if (!fx) return []
  const notices = []
  if (fx.status === 'unavailable') notices.push('暂时无法获取参考汇率。')
  for (const [period, blocked] of [['本期', fx.current], ['上期', fx.previous]] as const) {
    if (!blocked.incomplete) continue
    const details = []
    if (blocked.missingCurrencyOrders) details.push(`${blocked.missingCurrencyOrders} 单未标原币种`)
    if (blocked.missingRateOrders) {
      const pairs = blocked.missingCurrencies.map(code => code + '→' + currency.value).join('、')
      details.push(`${blocked.missingRateOrders} 单无法换算${pairs ? '（' + pairs + '）' : ''}`)
    }
    notices.push(`${period}${details.join('，')}，${period === '本期' ? '金额暂不显示' : '金额环比暂不显示'}，订单数不受影响。`)
  }
  return notices
})
const noSales = computed(() => {
  if (!chartOrders.value) return t('当前筛选条件下暂无订单')
  if (exchangeRate.value?.current.incomplete) return '缺少订单币种或汇率，暂不显示金额'
  if (chartOrders.value && chartSummary.value?.coverage.unknownCurrencyOrders === chartOrders.value) return t('本期订单均未标注币种，无法统计金额')
  return [currency.value, t('当前条件下没有可统计金额的订单')].filter(Boolean).join(' · ')
})
const money = computed(() => new Intl.NumberFormat(locale.value, {
  minimumFractionDigits: 2, maximumFractionDigits: 2
}))
const formatMoney = (value: number | null) => value === null ? '—' : money.value.format(value)
const kpis = computed(() => {
  if (!chartSummary.value) return []
  const { totals, deltas } = chartSummary.value
  return [
    { key: 'orders', label: '订单总数', value: totals.orders.toLocaleString(locale.value), suffix: t('单'), color: '#3b82f6', delta: deltas?.orders ?? null },
    { key: 'sales', label: '销售额', value: formatMoney(totals.sales), suffix: totals.sales === null ? '' : currency.value, color: '#10b981', delta: deltas?.sales ?? null },
    { key: 'aov', label: '平均客单价', value: formatMoney(totals.aov), suffix: totals.aov === null ? '' : currency.value, color: '#8b5cf6', delta: deltas?.aov ?? null },
    { key: 'refund', label: '退款率', value: totals.refundRate?.toFixed(1) ?? '—', suffix: totals.refundRate === null ? '' : '%', color: '#f59e0b', delta: deltas?.refundRate ?? null }
  ]
})
const deltaClass = (k: { key: string; delta: number | null }) => {
  if (!k.delta) return 'flat'
  return (k.key === 'refund' ? k.delta < 0 : k.delta > 0) ? 'up' : 'down'
}

const STATUS_COLORS: Record<string, string> = {
  pending: '#f59e0b', paid: '#3b82f6', shipped: '#06b6d4', completed: '#10b981', cancelled: '#ef4444', other: '#94a3b8'
}
const CIRC = 2 * Math.PI * 58
const statusSegments = computed(() => {
  let offset = 0
  const paidOnly = shippingFilter.value === 'paid'
  return (chartSummary.value?.statuses ?? []).filter(({ key }) => paidOnly ? key === 'paid' : canFilterBShipping.value || key === 'shipped').map(({ key, count }) => {
    const fraction = count / (chartOrders.value || 1)
    const segment = {
      key, label: key === 'paid' && paidOnly ? '已付款' : STATUS_LABELS[key] || key, color: STATUS_COLORS[key], count,
      percent: (fraction * 100).toFixed(1), dash: `${fraction * CIRC} ${CIRC}`, offset: -offset
    }
    offset += fraction * CIRC
    return segment
  })
})
const palette = ['#3b82f6', '#0d9488', '#8b5cf6', '#ea580c', '#db2777', '#0891b2', '#65a30d', '#b45309', '#4f46e5', '#dc2626', '#475569', '#a21caf', '#0284c7', '#16a34a', '#ca8a04']
// 后端按来源、平台和名称分组，销售组与同名店铺各自保留。
const groups = computed(() => report.value?.shopStats ?? [])
const teamCount = computed(() => groups.value.filter(group => group.platform === 'b2b').length)
const storeCount = computed(() => groups.value.length - teamCount.value)
const teamsOnly = computed(() => teamCount.value > 0 && !storeCount.value)
const performanceTitle = computed(() => showMemberSales.value ? '个人销售' : teamsOnly.value ? '销售组表现' : teamCount.value ? '店铺与销售组表现' : '店铺表现')
const groupTrendTitle = computed(() => {
  if (isSalesScope.value) {
    if (showMemberSales.value) return multiBySales.value ? '个人销售趋势' : '个人订单趋势'
    if (multiBySales.value) return '销售组销售额趋势'
  }
  return teamsOnly.value ? '各销售组订单趋势' : teamCount.value ? '店铺与销售组订单趋势' : '各店铺订单趋势'
})
const groupSummary = computed(() => [
  storeCount.value && storeCount.value + ' ' + t('家店铺'),
  teamCount.value && teamCount.value + ' ' + t('个销售组')
].filter(Boolean).join(' · '))
// 混合展示时默认按订单量比较，避免缺少币种的销售组在销售额榜单上没有排名。
const bySales = computed(() => hasSales.value && (rankingMetric.value ?? (teamCount.value ? 'orders' : 'sales')) === 'sales')
const showMemberSales = computed(() => platformFilter.value === 'b2b' && rankingMetric.value === 'members')
const isSalesScope = computed(() => platformFilter.value === 'b2b' && !!report.value?.salesDetails)
const selectedTeam = computed(() => isSalesScope.value ? groups.value.find(team => !team.pending && team.id === teamFilter.value) : undefined)
const memberSales = computed(() => (selectedTeam.value ? [selectedTeam.value] : groups.value).flatMap(team => team.pending ? [] : (team.members ?? []).map(member => ({
  ...member, key: JSON.stringify([team.id, member.name]), teamName: team.shopName, teamId: team.id
}))).sort((a, b) => (b.sales ?? -Infinity) - (a.sales ?? -Infinity) || b.orders - a.orders || a.name.localeCompare(b.name, locale.value)))
const selectedMember = computed(() => {
  if (!isSalesScope.value || !showMemberSales.value) return
  return memberSales.value.find(member => member.key === memberFilter.value) ??
    memberSales.value.find(member => member.orders > 0) ?? memberSales.value[0]
})
const chartSummary = computed(() => {
  const data = report.value
  const member = selectedMember.value
  const team = selectedTeam.value
  if (showMemberSales.value) return member ? data?.salesDetails?.[member.teamId]?.members[member.name] : undefined
  if (team) return data?.salesDetails?.[team.id]?.summary
  return data
})
const chartOrders = computed(() => chartSummary.value?.totals.orders ?? 0)
const hasChartSales = computed(() => chartSummary.value?.totals.sales != null)
const chartScopeText = computed(() => {
  const member = selectedMember.value
  if (member) return member.teamName + ' · ' + member.name
  if (showMemberSales.value) return t('暂无可统计成员')
  if (selectedTeam.value) return selectedTeam.value.shopName
  if (isSalesScope.value) return t('全部销售组')
  return platformScopeText.value + t('合计')
})
const multiBySales = computed(() => isSalesScope.value && metric.value === 'sales')

function setRankingMetric(value: RankingMetric) {
  if (value !== 'members' && selectedMember.value) teamFilter.value = selectedMember.value.teamId
  rankingMetric.value = value
  memberFilter.value = value === 'members' ? selectedMember.value?.key ?? '' : ''
  if (platformFilter.value === 'b2b') {
    setTrendMetric(value === 'sales' || (value === 'members' && hasChartSales.value) ? 'sales' : 'orders')
  } else clearHover()
}
function setTrendMetric(value: 'orders' | 'sales') {
  metric.value = value
  clearHover()
}
function changeSalesTeam() {
  memberFilter.value = ''
  if (showMemberSales.value) memberFilter.value = selectedMember.value?.key ?? ''
  clearHover()
}
function selectTeam(id: string) {
  teamFilter.value = teamFilter.value === id ? '' : id
  changeSalesTeam()
}
function selectMember(key: string) {
  memberFilter.value = key
  clearHover()
}

const rankingSummary = computed(() => {
  const byAmount = showMemberSales.value ? memberSales.value.some(member => member.sales !== null) : bySales.value
  return [groupSummary.value, byAmount && currency.value, t(byAmount ? '按销售额排序' : '按订单数')].filter(Boolean).join(' · ')
})
const shopStats = computed(() => {
  const shops = bySales.value ? groups.value : [...groups.value].sort((a, b) => b.orders - a.orders || a.id.localeCompare(b.id))
  const ids = shops.map(shop => shop.id).sort()
  const colors = new Map(ids.map((id, i) => [id, palette[i % palette.length]]))
  const weight = (s: typeof shops[number]) => bySales.value ? s.sales ?? 0 : s.orders
  const max = Math.max(...shops.map(weight), 1)
  return [...shops].sort((a, b) => Number(a.pending) - Number(b.pending)).map(shop => {
    const color = colors.get(shop.id)!
    return { ...shop, platformLabel: platformName(shop.platform), color, colorSoft: `${color}15`, barWidth: weight(shop) / max * 100 }
  })
})

// ===== 图表通用几何 =====

const CH = { w: 760, h: 260, l: 48, r: 20, t: 18, b: 30 }
const innerW = CH.w - CH.l - CH.r
const innerH = CH.h - CH.t - CH.b

const toPoints = (values: number[], max: number) => {
  const n = values.length
  return values.map((v, i) => {
    const rawY = CH.t + (1 - v / (max || 1)) * innerH
    return {
      x: n > 1 ? CH.l + (i / (n - 1)) * innerW : CH.l + innerW / 2,
      y: Math.min(CH.h - CH.b, Math.max(CH.t, rawY))
    }
  })
}

const smoothPath = (pts: Array<{ x: number; y: number }>) => {
  if (!pts.length) return ''
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`
  let d = `M ${pts[0].x} ${pts[0].y}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2] || p2
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = Math.min(CH.h - CH.b, Math.max(CH.t, p1.y + (p2.y - p0.y) / 6))
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = Math.min(CH.h - CH.b, Math.max(CH.t, p2.y - (p3.y - p1.y) / 6))
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`
  }
  return d
}

const niceMax = (v: number) => {
  if (v <= 0) return 1
  const exp = Math.pow(10, Math.floor(Math.log10(v)))
  const base = v / exp
  // 细阶梯避免 593 被抬到 1000、曲线被压扁
  const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
  const step = steps.find((s) => s >= base) ?? 10
  return step * exp
}

const metricColor = computed(() => metric.value === 'orders' ? '#3b82f6' : '#10b981')
const trend = computed(() => chartSummary.value?.trend ?? [])
const trendScope = computed(() => {
  const data = report.value
  if (!data) return ''
  if (dateRange.value?.length && data.period.start && data.period.end) {
    const { start, end } = data.period
    if (start === end) return start
    return `${start} ${t('至')} ${end}${data.trendUnit === 'month' ? ' · ' + t('按月') : ''}`
  }
  if (data.rangeDays !== 'all') return data.rangeDays + ' ' + t('天')
  return t('全部时间') + ' · ' + (data.trendUnit === 'month' ? t('按月') : t('按天'))
})
const trendValues = computed(() => trend.value.map(day => day[metric.value] ?? 0))
const axisMax = (values: number[]) => 4 * niceMax(Math.ceil(Math.max(1, ...values) / 4))
const trendMax = computed(() => axisMax(trendValues.value))
const trendPoints = computed(() => toPoints(trendValues.value, trendMax.value))
const trendLinePath = computed(() => smoothPath(trendPoints.value))
const trendAreaPath = computed(() => trend.value.length < 2 ? '' : `${trendLinePath.value} L ${CH.w - CH.r} ${CH.h - CH.b} L ${CH.l} ${CH.h - CH.b} Z`)
const yLabels = (max: number) => [0, 0.25, 0.5, 0.75, 1].map(fraction => ({
  y: CH.t + (1 - fraction) * innerH,
  label: (max * fraction).toLocaleString(locale.value, { notation: 'compact' })
}))
const trendYLabels = computed(() => yLabels(trendMax.value))
const trendXLabels = computed(() => {
  const days = trend.value
  if (!days.length) return []
  const ticks = days.length <= 7 ? days.length : 6
  return Array.from({ length: ticks }, (_, i) => {
    const index = Math.round(i * (days.length - 1) / Math.max(1, ticks - 1))
    return { x: trendPoints.value[index].x, label: report.value?.trendUnit === 'month' ? days[index].date : days[index].date.slice(5) }
  })
})
const multiData = computed(() => {
  const details = report.value?.salesDetails
  const valuesFor = (data: ShopStatsData['trend']) => data.map(day => multiBySales.value ? day.sales ?? 0 : day.orders)
  if (isSalesScope.value && showMemberSales.value && details) {
    const member = selectedMember.value, summary = chartSummary.value
    if (!member || !summary || !member.orders || (multiBySales.value && member.sales === null)) return []
    return [{ id: member.key, color: metricColor.value, label: member.name, title: chartScopeText.value,
      orders: member.orders, sales: member.sales, values: valuesFor(summary.trend) }]
  }
  return shopStats.value.filter(shop => !shop.pending && (!selectedTeam.value || shop.id === selectedTeam.value.id) &&
    (!multiBySales.value || shop.sales !== null)).map(shop => {
    const platform = shop.platform === 'shopify' ? t('独立站') : shop.platformLabel
    const label = teamsOnly.value || shop.shopName.includes(platform) ? shop.shopName : `${shop.shopName}（${platform}）`
    return {
      id: shop.id, color: shop.color, label, title: `${shop.platformLabel} · ${shop.shopName}`,
      orders: shop.orders, sales: shop.sales,
      values: multiBySales.value && details ? valuesFor(details[shop.id].summary.trend) : shop.trendValues
    }
  })
})
const multiMax = computed(() => axisMax(multiData.value.map(series => Math.max(...series.values))))
const multiYLabels = computed(() => yLabels(multiMax.value))
const multiSeries = computed(() => multiData.value.map(series => {
  const points = toPoints(series.values, multiMax.value)
  return { ...series, points, path: smoothPath(points), point: points.length === 1 ? points[0] : null }
}))
const topRegions = computed(() => {
  const regions = chartSummary.value?.topRegions ?? []
  return regions.map(({ name, count }) => ({
    name, count, pct: count / regions[0].count * 100, share: (count / (chartOrders.value || 1) * 100).toFixed(1)
  }))
})
const priceBands = computed(() => {
  const bands = chartSummary.value?.priceBands ?? []
  const max = Math.max(...bands.map(b => b.count), 1)
  return bands.map(band => ({
    ...band, height: band.count / max * 100,
    share: (band.count / (chartSummary.value?.totals.amountOrders || 1) * 100).toFixed(1)
  }))
})
const topPriceBand = computed(() => priceBands.value.slice().sort((a, b) => b.count - a.count)[0])

// 图表统一使用视口坐标定位浮层；SVG 数据点按实际缩放和留白反算。
type TipRow = { label: string; value: string; color: string; active?: boolean }
type Highlight = {
  chart?: 'trend' | 'multi'
  series?: string
  status?: string
  point?: { x: number; y: number; color: string }
}
const hover = shallowRef<Highlight & { title: string; rows: TipRow[]; position: Record<string, string> }>()
const clearHover = () => { hover.value = undefined }
const orderCount = (count: number) => count.toLocaleString(locale.value) + ' ' + t('单')
const salesValue = (amount: number | null) => amount === null ? '—' : formatMoney(amount) + ' ' + currency.value
function showTip(event: PointerEvent, title: string, rows: TipRow[], highlight: Highlight = {}) {
  const { clientX: x, clientY: y } = event
  const position = {
    left: Math.max(8, Math.min(x + 16, window.innerWidth - 328)) + 'px',
    ...(y < window.innerHeight / 2 ? { top: y + 14 + 'px' } : { bottom: window.innerHeight - y + 14 + 'px' })
  }
  hover.value = { title, rows, position, ...highlight }
}
function svgPosition(event: PointerEvent) {
  const matrix = (event.currentTarget as SVGSVGElement).getScreenCTM()
  return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
}

type Segment = typeof statusSegments.value[number]
function hoverStatus(event: PointerEvent, selected?: Segment) {
  const rows = (selected ? [selected] : statusSegments.value).map(seg => ({
    label: t(seg.label), value: orderCount(seg.count) + ' · ' + seg.percent + '%', color: seg.color
  }))
  showTip(event, t('总订单') + ' · ' + orderCount(chartOrders.value), rows, { status: selected?.key })
}
function hoverDonut(event: PointerEvent) {
  const p = svgPosition(event)
  if (!p) return clearHover()
  const dx = p.x - 80, dy = p.y - 80
  const radius = Math.hypot(dx, dy)
  if (radius > 71) return clearHover()
  if (radius < 46) return hoverStatus(event)
  // 圆环从十二点方向顺时针绘制；按实际弧长定位，跳过零单扇区。
  const length = (Math.atan2(dx, -dy) / (Math.PI * 2) + 1) % 1 * CIRC
  hoverStatus(event, statusSegments.value.find(seg => seg.count && length < -seg.offset + seg.count / chartOrders.value * CIRC))
}
function hoverBand(event: PointerEvent, band: typeof priceBands.value[number]) {
  showTip(event, currency.value + ' · ' + band.label, [
    { label: t('订单量'), value: orderCount(band.count) + ' · ' + band.share + '%', color: '#3b82f6' }
  ])
}
function hoverSeries(event: PointerEvent, series: typeof multiSeries.value[number]) {
  showTip(event, series.title, [{ label: trendScope.value,
    value: multiBySales.value ? salesValue(series.sales) : orderCount(series.orders), color: series.color }], { series: series.id })
}
function hoverTrend(event: PointerEvent, chart: 'trend' | 'multi') {
  const p = svgPosition(event)
  if (!p || !trend.value.length) return clearHover()
  const fraction = Math.max(0, Math.min(1, (p.x - CH.l) / innerW))
  const index = Math.round(fraction * (trend.value.length - 1))
  const day = trend.value[index]
  const total = { label: t('订单量'), value: orderCount(day.orders), color: '#3b82f6' }
  if (chart === 'trend') {
    const rows = [total]
    if (day.sales !== null) rows.push({ label: t('销售额'), value: formatMoney(day.sales) + ' ' + currency.value, color: '#10b981' })
    if (metric.value === 'sales') rows.reverse()
    showTip(event, day.date, rows, { chart, point: { ...trendPoints.value[index], color: metricColor.value } })
    return
  }
  // 优先命中实际曲线，其次选最近的数据点。只展示前五和选中的序列，避免几十家店铺撑满屏幕。
  const series = multiSeries.value
  if (!series.length) return clearHover()
  const hit = (event.target as Element).closest('[data-series]')?.getAttribute('data-series')
  const distance = (s: typeof series[number]) => Math.abs(s.points[index].y - p.y)
  const selected = series.find(s => s.id === hit) ?? series.reduce((a, b) => distance(a) <= distance(b) ? a : b)
  const top = [...series].sort((a, b) => b.values[index] - a.values[index]).slice(0, 5)
  if (!top.includes(selected)) top.push(selected)
  const rows = top.map(s => ({ label: s.label, value: multiBySales.value ? salesValue(s.values[index]) : orderCount(s.values[index]),
    color: s.color, active: s === selected }))
  showTip(event, day.date + ' · ' + t('合计') + ' ' + (multiBySales.value ? salesValue(day.sales) : total.value), rows, {
    chart, series: selected.id, point: { ...selected.points[index], color: selected.color }
  })
}
onMounted(() => {
  window.addEventListener('scroll', clearHover, true)
  window.addEventListener('resize', clearHover)
})
onUnmounted(() => {
  window.removeEventListener('scroll', clearHover, true)
  window.removeEventListener('resize', clearHover)
})
</script>

<style lang="scss" scoped>
@mixin panel {
  background: #fff;
  border-radius: 18px;
  border: 1px solid rgba(148, 163, 184, 0.18);
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.04),
    0 18px 36px -24px rgba(15, 23, 42, 0.28);
}

.shop-stats {
  padding: 20px 0 28px;
  min-height: 100%;
}

.report-body { min-height: 280px; }
.report-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  margin: -8px 0 14px;
  color: #475569;
  font-size: 13px;
  .notice { color: #92400e; }
  .el-checkbox { margin-left: auto; }
}
.report-rules p { margin: 6px 0; line-height: 1.65; }
.report-fx-notice {
  margin-bottom: 14px;
  padding: 10px 14px;
  background: #fffbeb;
  color: #92400e;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.6;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 20px;

  h1 {
    font-size: 24px;
    font-weight: 700;
    color: #0f172a;
    margin: 0 0 6px;
    letter-spacing: -0.4px;
  }

  p {
    font-size: 13px;
    color: #94a3b8;
    margin: 0;
  }

  .head-right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .date-trigger {
    max-width: 100%;
    min-height: 36px;
    border-radius: 10px;
    border-color: rgba(148, 163, 184, 0.22);

    :deep(> span) { gap: 8px; }
  }

  .platform-select {
    width: 132px;

    &.order-platform { width: 168px; }

    :deep(.el-select__wrapper) {
      min-height: 36px;
      border-radius: 10px;
      background: #fff;
      box-shadow: 0 0 0 1px rgba(148, 163, 184, 0.22) inset;

      &.is-focused {
        box-shadow: 0 0 0 1px #3b82f6 inset, 0 0 0 4px rgba(59, 130, 246, 0.12);
      }
    }
  }

}

.date-panel {
  max-width: calc(100vw - 40px);

  :deep(.el-date-range-picker.single-panel) { max-width: 100%; }
  :deep(.el-date-range-picker__content) { padding: 8px 0 0; }

  .date-shortcuts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--el-border-color-lighter);

    .el-button { margin-left: 0; }
  }
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px;
  margin-bottom: 18px;
}

.kpi-card {
  @include panel;
  padding: 20px 22px;
  position: relative;
  overflow: hidden;

  .kpi-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .kpi-label {
    font-size: 13px;
    color: #94a3b8;
    font-weight: 500;
  }

  .kpi-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    opacity: 0.85;
  }

  .kpi-value {
    font-size: 28px;
    font-weight: 700;
    color: #0f172a;
    letter-spacing: -0.6px;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }

  .kpi-affix {
    font-size: 15px;
    font-weight: 600;
    color: #64748b;
    margin-left: 4px;
  }

  .kpi-delta {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: 10px;
    font-size: 12px;
    font-weight: 600;

    &.up {
      color: #059669;
    }

    &.down {
      color: #dc2626;
    }

    &.flat {
      color: #94a3b8;
    }

    .delta-arrow {
      font-size: 10px;
    }

    .delta-hint {
      margin-left: 4px;
      font-weight: 400;
      color: #64748b;
    }
  }
}

.chart-row {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 18px;
  margin-bottom: 18px;
}

.span-4 {
  grid-column: span 4;
}
.span-5 {
  grid-column: span 5;
}
.span-7 {
  grid-column: span 7;
}
.span-8 {
  grid-column: span 8;
}

.panel {
  @include panel;
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  min-width: 0;

  .panel-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 6px;

    h3 {
      font-size: 16px;
      font-weight: 700;
      color: #0f172a;
      margin: 0;
      letter-spacing: -0.2px;
    }
  }

  .panel-desc {
    font-size: 12px;
    color: #94a3b8;
    margin: 4px 0 0;
  }

  .panel-hint {
    font-size: 12px;
    color: #94a3b8;
    white-space: nowrap;
  }
}

.metric-switch {
  display: flex;
  padding: 3px;
  border-radius: 10px;
  background: #f1f5f9;
  flex-shrink: 0;

  button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: none;
    background: transparent;
    padding: 5px 12px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 600;
    color: #64748b;
    cursor: pointer;
    transition: all 0.2s ease;

    .metric-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      opacity: 0.4;
      transition: opacity 0.2s ease;
    }

    &.metric-orders .metric-dot {
      background: #3b82f6;
    }

    &.metric-sales .metric-dot {
      background: #10b981;
    }

    &.active {
      background: #fff;
      box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);

      .metric-dot {
        opacity: 1;
      }
    }

    &.metric-orders.active {
      color: #3b82f6;
    }

    &.metric-sales.active {
      color: #059669;
    }
  }
}

.chart-body {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.chart-svg {
  width: 100%;
  height: auto;
  overflow: visible;
}

.chart-svg { cursor: crosshair; }
.chart-cursor {
  pointer-events: none;
  line { stroke: #94a3b8; stroke-dasharray: 5 4; stroke-width: 1.5; }
  circle { stroke: #fff; stroke-width: 2; }
}

.chart-tooltip {
  position: fixed;
  z-index: 4000;
  pointer-events: none;
  width: max-content;
  max-width: min(320px, calc(100vw - 16px));
  box-sizing: border-box;
  padding: 11px 14px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.96);
  color: #fff;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  overflow-wrap: anywhere;

  strong { display: block; font-size: 13px; margin-bottom: 5px; }
  .tip-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 2px 0;
    color: #cbd5e1;
    i { width: 8px; height: 8px; flex-shrink: 0; border-radius: 50%; }
    b { margin-left: auto; padding-left: 8px; color: #fff; white-space: nowrap; }
    &.emphasis { color: #fff; font-weight: 700; background: #ffffff18; border-radius: 4px; }
  }
}
.donut-legend li.highlighted, .line-legend li.highlighted { color: #0f172a; font-weight: 700; }
.price-item:hover .price-bar { background: #2563eb; }

.axis-text {
  font-size: 10px;
  fill: #94a3b8;
}

/* ---------- 环形图 ---------- */

.donut-wrap {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: 1;
  padding-top: 4px;
}

.donut {
  width: 148px;
  height: 148px;
  flex-shrink: 0;
}

.donut-num {
  font-size: 20px;
  font-weight: 700;
  fill: #0f172a;
}

.donut-cap {
  font-size: 10px;
  fill: #94a3b8;
}

.donut-legend {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;

  li {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: #475569;

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 2px;
      flex-shrink: 0;
    }

    .lg-label {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .lg-val {
      font-weight: 600;
      color: #0f172a;
      font-variant-numeric: tabular-nums;
    }

    .lg-pct {
      width: 44px;
      text-align: right;
      color: #94a3b8;
      font-variant-numeric: tabular-nums;
    }
  }
}

/* ---------- 店铺表现 ---------- */

.group-head {
  flex-wrap: wrap;

  .metric-switch { margin-left: auto; }
}

.sales-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0 4px;

  .el-select { width: min(210px, 100%); }
}

.scope-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;

  &:hover, &[aria-pressed="true"] {
    color: #2563eb;
    text-decoration: underline;
  }
}

.teams-only .shop-row {
  padding: 10px 0;

  .shop-meta { width: 32%; }
  .shop-sales {
    display: flex;
    align-items: baseline;
    justify-content: flex-end;
    gap: 10px;
    min-width: 110px;
  }
  .order-share { min-width: 42px; }
}

.order-share {
  color: #64748b;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.shop-list {
  max-height: 448px;
  overflow-y: auto;
  padding-right: 6px;
  display: flex;
  flex-direction: column;
  margin-top: 6px;
}

.shop-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 0;
  border-bottom: 1px solid #f4f7fb;

  &:last-child {
    border-bottom: none;
    padding-bottom: 2px;
  }

  .rank {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12px;
    font-weight: 700;
    color: #94a3b8;
    background: #f1f5f9;
    flex-shrink: 0;

    &.is-top {
      color: #fff;
      background: linear-gradient(135deg, #3b82f6 0%, #60a5fa 100%);
    }
  }

  .shop-meta {
    width: 232px;
    flex-shrink: 0;
    min-width: 0;
  }

  .shop-name {
    font-size: 14px;
    font-weight: 600;
    color: #1e293b;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .shop-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 5px;
    font-size: 12px;
    color: #94a3b8;

    .sep {
      color: #e2e8f0;
    }
  }

  .platform-chip {
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 600;
  }

  .shop-bar {
    flex: 1;
    min-width: 0;
  }

  .bar-track {
    height: 7px;
    border-radius: 999px;
    background: #f1f5f9;
    overflow: hidden;
  }

  .bar-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.35s ease;
  }

  .shop-sales {
    min-width: 78px;
    text-align: right;
    flex-shrink: 0;

    .value {
      font-size: 14px;
      font-weight: 700;
      color: #0f172a;
      font-variant-numeric: tabular-nums;
    }

    .delta {
      margin-top: 3px;
      font-size: 11px;
      font-weight: 600;

      &.up {
        color: #059669;
      }
      &.down {
        color: #dc2626;
      }
    }
  }
}

.member-panel {
  display: block;
  border-radius: 8px;
  overflow: auto;

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  th, td { padding: 8px 10px; text-align: right; white-space: nowrap; }
  tr > :nth-child(-n+2) { text-align: left; }
  thead { color: #64748b; }
  thead th { position: sticky; top: 0; background: #f8fafc; }
  tbody tr { border-top: 1px solid #e2e8f0; }
  tbody tr.is-selected { background: #eff6ff; }
  tbody th { color: #334155; font-weight: 500; }

  .member-empty { margin: 4px 0; color: #64748b; font-size: 12px; }
}

/* ---------- 地区 ---------- */

.region-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 12px;

  li {
    display: grid;
    grid-template-columns: 22% 1fr 46px 44px;
    align-items: center;
    gap: 10px;
    font-size: 12px;
  }

  .rg-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: #475569;
    font-weight: 500;
  }

  .rg-track {
    height: 7px;
    border-radius: 999px;
    background: #f1f5f9;
    overflow: hidden;
  }

  .rg-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #93c5fd 0%, #3b82f6 100%);
    transition: width 0.35s ease;
  }

  .rg-val {
    text-align: right;
    font-weight: 600;
    color: #0f172a;
    font-variant-numeric: tabular-nums;
  }

  .rg-pct {
    text-align: right;
    color: #94a3b8;
    font-variant-numeric: tabular-nums;
  }
}

/* ---------- 多店铺图例 ---------- */

.line-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  padding: 2px 0 0 4px;

  li {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: #64748b;
  }

  .line-dash {
    width: 12px;
    height: 3px;
    border-radius: 2px;
    flex-shrink: 0;
  }
}

/* ---------- 客单价分布 ---------- */

.price-chart {
  container-type: inline-size;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding-top: 10px;
}

.price-bars {
  display: flex;
  align-items: stretch;
  gap: 8px;
  flex: 1;
  min-height: 210px;
}

.price-item {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.price-count {
  font-size: 11px;
  font-weight: 600;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.price-track {
  width: 100%;
  max-width: 42px;
  flex: 1;
  display: flex;
  align-items: flex-end;
  background: #f6f8fc;
  border-radius: 8px;
  overflow: hidden;
}

.price-bar {
  width: 100%;
  border-radius: 8px 8px 0 0;
  background: linear-gradient(180deg, #60a5fa 0%, #3b82f6 100%);
  transition: height 0.35s ease;
}

.price-label {
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
  transform: scale(0.94);
}

.price-note {
  margin: 12px 0 0;
  padding-top: 12px;
  border-top: 1px solid #f4f7fb;
  font-size: 12px;
  color: #94a3b8;
  text-align: center;

  strong {
    color: #1e293b;
    font-weight: 600;
  }
}

@container (max-width: 380px) {
  .price-label { writing-mode: vertical-rl; height: 48px; }
}

@media (max-width: 1400px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 1200px) {
  .chart-row {
    grid-template-columns: minmax(0, 1fr);
  }

  .span-4,
  .span-5,
  .span-7,
  .span-8 {
    grid-column: span 1;
  }
}

@media (max-width: 640px) {
  .kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .shop-row .shop-meta {
    flex: 1;
  }

  .shop-row .shop-bar {
    display: none;
  }
}
</style>
