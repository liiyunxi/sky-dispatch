<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { message } from 'ant-design-vue'
import {
  CheckCircleOutlined,
  ReloadOutlined,
  SendOutlined,
} from '@ant-design/icons-vue'
import {
  dispatchApi,
  opsApi,
  orderApi,
  type DispatchStrategyType,
  type OpsOverview,
  type OpsActionItem,
} from '@/api'
import { useAuth } from '@/store/auth'
import {
  ORDER_STATUS_TEXT,
  PRIORITY_TEXT,
  STRATEGY_TEXT,
  formatDateTime,
  formatDuration,
} from '@/utils/format'

/**
 * 运营中心：把「看到异常」接到「处理异常」。
 *
 * 这一页不是又一个看板，而是接班时第一眼要看的三件事：
 *   1. **承诺兑现得怎样**：准时率、平均配送时长（口径用实际送达时间，不是任务完成）；
 *   2. **异常集中在哪**：失败原因 TOP，一眼看出是运力、空域还是电量问题；
 *   3. **现在要做什么**：失败与超时订单排成待办，失败单可以按策略直接重派。
 *
 * 数据每 15 秒静默刷新；重派动作走订单接口，派单失败会提示原因并保留待派状态。
 */

const readonly = useAuth().readonly

const loading = ref(false)
const overview = ref<OpsOverview | null>(null)
const windowHours = ref(24)
const strategy = ref<string | undefined>(undefined)
const strategies = ref<DispatchStrategyType[]>([])
const redispatching = ref<number | null>(null)

let refreshTimer: number | null = null

const windowOptions = [
  { value: 6, label: '近 6 小时' },
  { value: 24, label: '近 24 小时' },
  { value: 72, label: '近 72 小时' },
  { value: 168, label: '近 7 天' },
]

const strategyOptions = computed(() =>
  strategies.value.map((item) => ({ value: item, label: STRATEGY_TEXT[item] ?? item })),
)

const summary = computed(() => overview.value?.summary)

/** 准时率语义色：95% 以上达标，85% 以下必须复盘 */
const onTimeTone = computed(() => {
  const rate = summary.value?.onTimeRatePct ?? 100
  if (rate >= 95) return 'success'
  if (rate >= 85) return 'warning'
  return 'danger'
})

const maxReasonCount = computed(() =>
  Math.max(1, ...(overview.value?.failReasons ?? []).map((item) => item.count)),
)

const maxTrend = computed(() =>
  Math.max(1, ...(overview.value?.trend ?? []).flatMap((item) => [item.created, item.delivered])),
)

const actions = computed(() => overview.value?.actions ?? [])

function trendHeight(value: number): string {
  return `${Math.max(2, Math.round((value / maxTrend.value) * 100))}%`
}

function reasonWidth(value: number): string {
  return `${Math.max(4, Math.round((value / maxReasonCount.value) * 100))}%`
}

async function load(): Promise<void> {
  loading.value = true
  try {
    overview.value = await opsApi.overview(windowHours.value)
  } catch {
    /* 静默轮询失败不打扰用户，保留上一份数据 */
  } finally {
    loading.value = false
  }
}

async function loadStrategies(): Promise<void> {
  try {
    strategies.value = await dispatchApi.strategies()
  } catch {
    /* 失败时使用后端默认策略 */
  }
}

async function handleRedispatch(item: OpsActionItem): Promise<void> {
  redispatching.value = item.orderId
  try {
    const result = await orderApi.redispatch(item.orderId, strategy.value)
    message.success(`订单 ${item.orderNo} 已重派：${result.message}`)
    await load()
  } catch {
    /* client.ts 已统一提示失败原因；订单会保留在待派状态 */
    await load()
  } finally {
    redispatching.value = null
  }
}

function handleWindowChange(): void {
  void load()
}

onMounted(() => {
  void load()
  void loadStrategies()
  refreshTimer = window.setInterval(() => void load(), 15_000)
})

onUnmounted(() => {
  if (refreshTimer !== null) {
    window.clearInterval(refreshTimer)
    refreshTimer = null
  }
})
</script>

<template>
  <section class="ops-page">
    <!-- ------------------------------ 标题与操作 ------------------------------ -->
    <header class="ops-head">
      <div class="ops-title">
        <span class="ops-kicker">OPERATIONS / CLOSED LOOP</span>
        <h1>运营中心</h1>
        <p>承诺兑现、异常归因与待办处理：失败订单可直接按策略重派，处理完立即回到这里复核。</p>
      </div>
      <div class="ops-actions">
        <a-select
          v-model:value="windowHours"
          :options="windowOptions"
          style="width: 128px"
          @change="handleWindowChange"
        />
        <a-select
          v-model:value="strategy"
          :options="strategyOptions"
          allow-clear
          placeholder="重派策略（默认）"
          style="width: 190px"
        />
        <a-button :loading="loading" @click="load">
          <template #icon><ReloadOutlined /></template>
          刷新
        </a-button>
      </div>
    </header>

    <a-spin :spinning="loading && !overview">
      <template v-if="summary">
        <!-- ------------------------------ 指标卡 ------------------------------ -->
        <div class="metric-grid">
          <article class="metric-card" :class="`tone-${onTimeTone}`">
            <span class="metric-label">准时率</span>
            <strong class="metric-value">{{ summary.onTimeRatePct.toFixed(1) }}<em>%</em></strong>
            <span class="metric-hint">
              口径：实际送达 ≤ 承诺时间
              <template v-if="summary.delivered">（已送达 {{ summary.delivered }} 单）</template>
            </span>
          </article>

          <article class="metric-card tone-info">
            <span class="metric-label">平均配送时长</span>
            <strong class="metric-value">
              {{ summary.avgDeliverySeconds != null ? formatDuration(summary.avgDeliverySeconds) : '—' }}
            </strong>
            <span class="metric-hint">下单 → 实际送达，不含返航</span>
          </article>

          <article class="metric-card tone-info">
            <span class="metric-label">窗口内订单</span>
            <strong class="metric-value">{{ summary.totalOrders }}</strong>
            <span class="metric-hint">近 {{ summary.windowHours }} 小时创建</span>
          </article>

          <article class="metric-card tone-active">
            <span class="metric-label">执行中 / 待派</span>
            <strong class="metric-value">{{ summary.inFlight }}<em> / {{ summary.pending }}</em></strong>
            <span class="metric-hint">在飞与排队的运力占用</span>
          </article>

          <article class="metric-card" :class="summary.overtime > 0 ? 'tone-danger' : 'tone-success'">
            <span class="metric-label">超时未送达</span>
            <strong class="metric-value">{{ summary.overtime }}</strong>
            <span class="metric-hint">已过承诺时间，仍在执行或待派</span>
          </article>

          <article class="metric-card" :class="summary.failed > 0 ? 'tone-danger' : 'tone-success'">
            <span class="metric-label">失败订单</span>
            <strong class="metric-value">{{ summary.failed }}</strong>
            <span class="metric-hint">可在下方待办里一键重派</span>
          </article>
        </div>

        <div class="ops-columns">
          <!-- ------------------------------ 失败归因 + 趋势 ------------------------------ -->
          <div class="ops-left">
            <a-card size="small" class="ops-card" title="失败原因 TOP">
              <template #extra>
                <span class="card-hint">按订单数排序，最多 8 条</span>
              </template>
              <div v-if="overview?.failReasons.length" class="reason-list">
                <div v-for="item in overview.failReasons" :key="item.reason" class="reason-row">
                  <span class="reason-text" :title="item.reason">{{ item.reason }}</span>
                  <span class="reason-bar">
                    <span class="reason-fill" :style="{ width: reasonWidth(item.count) }" />
                  </span>
                  <span class="reason-count">{{ item.count }}</span>
                </div>
              </div>
              <a-empty v-else description="窗口内没有失败订单" />
            </a-card>

            <a-card size="small" class="ops-card" title="近 12 小时趋势">
              <template #extra>
                <span class="legend"><i class="dot dot-created" />新建 <i class="dot dot-delivered" />送达</span>
              </template>
              <div class="trend">
                <div v-for="point in overview?.trend ?? []" :key="point.label" class="trend-col">
                  <div class="trend-bars">
                    <span class="trend-bar trend-created" :style="{ height: trendHeight(point.created) }" />
                    <span class="trend-bar trend-delivered" :style="{ height: trendHeight(point.delivered) }" />
                  </div>
                  <span class="trend-label">{{ point.label }}</span>
                </div>
              </div>
            </a-card>
          </div>

          <!-- ------------------------------ 待处理 ------------------------------ -->
          <a-card size="small" class="ops-card action-card" title="待处理">
            <template #extra>
              <span class="card-hint">{{ actions.length }} 条 · 失败优先、超时更久优先</span>
            </template>

            <div v-if="actions.length" class="action-list">
              <article
                v-for="item in actions"
                :key="`${item.issue}-${item.orderId}`"
                class="action-row"
                :class="item.issue === 'FAILED' ? 'is-failed' : 'is-overtime'"
              >
                <div class="action-main">
                  <div class="action-title">
                    <a-tag :color="item.issue === 'FAILED' ? 'red' : 'orange'">
                      {{ item.issue === 'FAILED' ? '失败' : '超时' }}
                    </a-tag>
                    <span class="action-no">{{ item.orderNo }}</span>
                    <a-tag :color="item.priority === 'URGENT' ? 'red' : item.priority === 'HIGH' ? 'orange' : 'default'">
                      {{ PRIORITY_TEXT[item.priority] ?? item.priority }}
                    </a-tag>
                    <span class="action-status">{{ ORDER_STATUS_TEXT[item.status] ?? item.status }}</span>
                  </div>
                  <div class="action-meta">
                    <span>{{ item.customerName }}</span>
                    <span v-if="item.expectDeliveryAt">
                      承诺 {{ formatDateTime(item.expectDeliveryAt) }}
                    </span>
                    <span v-if="item.issue === 'OVERTIME' && item.overdueSeconds != null" class="danger-text">
                      已超时 {{ formatDuration(item.overdueSeconds) }}
                    </span>
                    <span v-if="item.failReason" class="danger-text" :title="item.failReason">
                      {{ item.failReason }}
                    </span>
                  </div>
                </div>

                <a-tooltip :title="readonly ? '只读账号无操作权限' : '重新打开该订单并按所选策略派单'">
                  <a-button
                    v-if="item.issue === 'FAILED'"
                    size="small"
                    type="primary"
                    :loading="redispatching === item.orderId"
                    :disabled="readonly"
                    @click="handleRedispatch(item)"
                  >
                    <template #icon><SendOutlined /></template>
                    重派
                  </a-button>
                  <a-button v-else size="small" disabled>
                    <template #icon><CheckCircleOutlined /></template>
                    待催办
                  </a-button>
                </a-tooltip>
              </article>
            </div>

            <a-empty v-else description="窗口内没有需要处理的异常，保持住" />
          </a-card>
        </div>
      </template>

      <a-empty v-else description="暂时拿不到运营数据，请确认后端已启动" />
    </a-spin>
  </section>
</template>

<style scoped>
/* 深色指挥台风格：与其它页面共用深海军蓝底 + 青色描边，不引入新的视觉语言 */
.ops-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.ops-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.ops-kicker {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 11px;
  letter-spacing: 1.4px;
  color: rgba(120, 226, 255, 0.72);
}

.ops-title h1 {
  margin: 2px 0 4px;
  font-size: 22px;
  letter-spacing: 1px;
  color: #eaf9ff;
}

.ops-title p {
  margin: 0;
  font-size: 12px;
  color: rgba(160, 200, 228, 0.78);
}

.ops-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
  margin-top: 12px;
}

.metric-card {
  --tone: 56, 232, 255;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  background: linear-gradient(180deg, rgba(var(--tone), 0.12), rgba(9, 22, 36, 0.92));
  border: 1px solid rgba(var(--tone), 0.38);
  border-left-width: 3px;
  clip-path: polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%);
}

.metric-card.tone-success {
  --tone: 47, 214, 165;
}

.metric-card.tone-warning {
  --tone: 240, 169, 59;
}

.metric-card.tone-danger {
  --tone: 255, 96, 96;
}

.metric-card.tone-info {
  --tone: 96, 165, 250;
}

.metric-card.tone-active {
  --tone: 56, 232, 255;
}

.metric-label {
  font-size: 11px;
  letter-spacing: 0.6px;
  color: rgba(170, 205, 232, 0.82);
}

.metric-value {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 26px;
  font-weight: 700;
  line-height: 1.1;
  color: rgb(var(--tone));
  text-shadow: 0 0 14px rgba(var(--tone), 0.45);
  font-variant-numeric: tabular-nums;
}

.metric-value em {
  font-size: 13px;
  font-style: normal;
  opacity: 0.8;
}

.metric-hint {
  font-size: 11px;
  color: rgba(150, 190, 220, 0.68);
}

.ops-columns {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 12px;
  margin-top: 12px;
}

.ops-left {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ops-card {
  background: rgba(10, 24, 39, 0.86);
  border: 1px solid rgba(56, 232, 255, 0.18);
}

.card-hint {
  font-size: 11px;
  color: rgba(150, 190, 220, 0.66);
}

.reason-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.reason-row {
  display: grid;
  grid-template-columns: minmax(90px, 1.2fr) minmax(60px, 2fr) 36px;
  align-items: center;
  gap: 8px;
}

.reason-text {
  overflow: hidden;
  font-size: 12px;
  color: rgba(196, 224, 244, 0.9);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reason-bar {
  height: 8px;
  background: rgba(255, 96, 96, 0.12);
  border: 1px solid rgba(255, 96, 96, 0.22);
}

.reason-fill {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, rgba(255, 96, 96, 0.5), #ff6060);
  box-shadow: 0 0 10px rgba(255, 96, 96, 0.5);
}

.reason-count {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 12px;
  text-align: right;
  color: #ffb4b4;
}

.legend {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: rgba(160, 200, 230, 0.75);
}

.dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 4px;
}

.dot-created {
  background: #38e8ff;
}

.dot-delivered {
  background: #2fd6a5;
}

.trend {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  height: 132px;
  padding-top: 6px;
}

.trend-col {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  height: 100%;
  min-width: 0;
}

.trend-bars {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  width: 100%;
  height: 100%;
}

.trend-bar {
  flex: 1 1 0;
  min-width: 2px;
  transition: height 0.35s ease;
}

.trend-created {
  background: linear-gradient(180deg, #7ff0ff, rgba(56, 232, 255, 0.18));
  box-shadow: 0 0 8px rgba(56, 232, 255, 0.4);
}

.trend-delivered {
  background: linear-gradient(180deg, #6ff0c4, rgba(47, 214, 165, 0.18));
  box-shadow: 0 0 8px rgba(47, 214, 165, 0.4);
}

.trend-label {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 10px;
  color: rgba(150, 190, 220, 0.66);
  white-space: nowrap;
}

.action-card :deep(.ant-card-body) {
  padding-top: 6px;
}

.action-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 488px;
  overflow: auto;
}

.action-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  background: rgba(12, 27, 44, 0.9);
  border: 1px solid rgba(56, 232, 255, 0.14);
  border-left-width: 3px;
}

.action-row.is-failed {
  border-left-color: #ff6060;
}

.action-row.is-overtime {
  border-left-color: #f0a93b;
}

.action-main {
  min-width: 0;
}

.action-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.action-no {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 12px;
  color: #c9f7ff;
}

.action-status {
  font-size: 11px;
  color: rgba(160, 200, 230, 0.7);
}

.action-meta {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 4px;
  font-size: 11px;
  color: rgba(160, 200, 230, 0.72);
}

.danger-text {
  color: #ff9a9a;
}

@media (max-width: 1080px) {
  .ops-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
