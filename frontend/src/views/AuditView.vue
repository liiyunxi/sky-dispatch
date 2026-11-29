<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons-vue'
import { auditApi, type AuditDetail, type AuditFilterOptions, type AuditItem } from '@/api'
import { formatDateTime } from '@/utils/format'

/**
 * 审计日志：谁、何时、改了什么、是否成功。
 *
 * 和「事件流」的区别：
 *  - 事件流回答"系统发生了什么"（任务起飞、冲突、改航），用于回放；
 *  - 审计日志回答"人通过接口做了什么"（谁取消了订单、谁改了空域），用于追责与复盘。
 *
 * 列表不展示请求参数，点行打开抽屉才加载详情——参数 JSON 可能很长，
 * 放进列表会让翻页变慢、屏幕也读不清。
 */

const loading = ref(false)
const rows = ref<AuditItem[]>([])
const pagination = reactive({ current: 1, pageSize: 20, total: 0 })

const filterUsername = ref<string | undefined>(undefined)
const filterAction = ref<string | undefined>(undefined)
const filterSuccess = ref<boolean | undefined>(undefined)
const options = ref<AuditFilterOptions>({ actions: [], usernames: [] })

const detailOpen = ref(false)
const detailLoading = ref(false)
const detail = ref<AuditDetail | null>(null)

const columns = [
  { title: '时间', dataIndex: 'ts', key: 'ts', width: 170 },
  { title: '操作者', dataIndex: 'username', key: 'user', width: 150 },
  { title: '动作', dataIndex: 'action', key: 'action', width: 140 },
  { title: '目标', key: 'target', width: 130 },
  { title: '路径', dataIndex: 'path', key: 'path', ellipsis: true },
  { title: '结果', key: 'result', width: 90 },
  { title: '耗时', key: 'duration', width: 84 },
  { title: 'IP', dataIndex: 'ip', key: 'ip', width: 130 },
]

const usernameOptions = computed(() =>
  options.value.usernames.map((item) => ({ value: item, label: item })),
)
const actionOptions = computed(() =>
  options.value.actions.map((item) => ({ value: item, label: item })),
)
const successOptions = [
  { value: true, label: '成功' },
  { value: false, label: '失败' },
]

/** 动作统一用「中文名」；兜底动作是 "METHOD /path"，截断展示避免撑破列宽 */
function actionText(row: AuditItem): string {
  return row.action.length > 22 ? `${row.action.slice(0, 21)}…` : row.action
}

function targetText(row: AuditItem): string {
  if (!row.targetType && !row.targetId) return '—'
  const type = row.targetType ?? ''
  const id = row.targetId ? `#${row.targetId}` : ''
  return `${type}${id}` || '—'
}

/** 详情里的参数 JSON 尝试格式化，便于人读 */
const detailJson = computed(() => {
  const raw = detail.value?.detail
  if (!raw) return ''
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
})

async function load(): Promise<void> {
  loading.value = true
  try {
    const page = await auditApi.list({
      username: filterUsername.value,
      action: filterAction.value,
      success: filterSuccess.value,
      page: pagination.current - 1,
      size: pagination.pageSize,
    })
    rows.value = page.content
    pagination.total = page.totalElements
  } catch {
    /* client.ts 已提示 */
  } finally {
    loading.value = false
  }
}

async function loadOptions(): Promise<void> {
  try {
    options.value = await auditApi.filters()
  } catch {
    /* 筛选下拉失败不影响列表 */
  }
}

function handleTableChange(pag: { current?: number; pageSize?: number }): void {
  pagination.current = pag.current ?? 1
  pagination.pageSize = pag.pageSize ?? 20
  void load()
}

function handleFilterChange(): void {
  pagination.current = 1
  void load()
}

function resetFilters(): void {
  filterUsername.value = undefined
  filterAction.value = undefined
  filterSuccess.value = undefined
  pagination.current = 1
  void load()
}

async function openDetail(row: AuditItem): Promise<void> {
  detailOpen.value = true
  detailLoading.value = true
  detail.value = null
  try {
    detail.value = await auditApi.detail(row.id)
  } catch {
    /* 已提示 */
  } finally {
    detailLoading.value = false
  }
}

/**
 * 行属性：点击打开详情，同时支持键盘（Tab 聚焦 + Enter/Space）。
 *
 * 表格行默认不可聚焦，只用鼠标能打开详情的话，键盘用户的"查看审计详情"就断了。
 */
function rowProps(record: AuditItem) {
  return {
    tabindex: 0,
    onClick: () => void openDetail(record),
    onKeydown: (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        void openDetail(record)
      }
    },
  }
}

onMounted(() => {
  void load()
  void loadOptions()
})
</script>

<template>
  <section class="audit-page">
    <header class="audit-head">
      <div>
        <span class="audit-kicker">AUDIT / TRACEABILITY</span>
        <h1>审计日志</h1>
        <p>所有写接口留痕：谁在什么时候改了什么、是否成功。点击任意一行查看脱敏后的请求参数。</p>
      </div>
      <div class="audit-actions">
        <a-select
          v-model:value="filterUsername"
          :options="usernameOptions"
          allow-clear
          show-search
          placeholder="操作者"
          style="width: 140px"
          @change="handleFilterChange"
        />
        <a-select
          v-model:value="filterAction"
          :options="actionOptions"
          allow-clear
          show-search
          placeholder="动作"
          style="width: 160px"
          @change="handleFilterChange"
        />
        <a-select
          v-model:value="filterSuccess"
          :options="successOptions"
          allow-clear
          placeholder="结果"
          style="width: 110px"
          @change="handleFilterChange"
        />
        <a-button @click="resetFilters">重置</a-button>
        <a-button type="primary" :loading="loading" @click="load">
          <template #icon><ReloadOutlined /></template>
          刷新
        </a-button>
      </div>
    </header>

    <a-table
      class="audit-table"
      size="small"
      :columns="columns"
      :data-source="rows"
      :loading="loading"
      :pagination="{
        current: pagination.current,
        pageSize: pagination.pageSize,
        total: pagination.total,
        showSizeChanger: true,
        pageSizeOptions: ['20', '50', '100'],
        showTotal: (total: number) => `共 ${total} 条`,
      }"
      :custom-row="rowProps"
      @change="handleTableChange"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'ts'">
          <span class="mono">{{ formatDateTime(record.ts) }}</span>
        </template>
        <template v-else-if="column.key === 'user'">
          <span class="user-name">{{ record.username }}</span>
          <a-tag class="role-tag" :color="record.role === 'ADMIN' ? 'blue' : 'default'">
            {{ record.role }}
          </a-tag>
        </template>
        <template v-else-if="column.key === 'action'">
          <span :title="record.action">{{ actionText(record) }}</span>
        </template>
        <template v-else-if="column.key === 'target'">
          <span class="mono">{{ targetText(record) }}</span>
        </template>
        <template v-else-if="column.key === 'result'">
          <span v-if="record.success" class="result-ok">
            <CheckCircleOutlined /> 成功
          </span>
          <span v-else class="result-fail" :title="record.errorMessage">
            <CloseCircleOutlined /> 失败
          </span>
        </template>
        <template v-else-if="column.key === 'duration'">
          <span class="mono">{{ record.durationMs != null ? `${record.durationMs}ms` : '—' }}</span>
        </template>
      </template>
    </a-table>

    <a-drawer
      v-model:open="detailOpen"
      title="审计详情"
      placement="right"
      :width="620"
      :body-style="{ padding: '16px' }"
    >
      <a-spin :spinning="detailLoading">
        <template v-if="detail">
          <div class="detail-grid">
            <div class="detail-item">
              <span class="detail-label">时间</span>
              <span class="detail-value mono">{{ formatDateTime(detail.ts) }}</span>
            </div>
            <div class="detail-item">
              <span class="detail-label">操作者</span>
              <span class="detail-value">{{ detail.username }}（{{ detail.role }}）</span>
            </div>
            <div class="detail-item">
              <span class="detail-label">动作</span>
              <span class="detail-value">{{ detail.action }}</span>
            </div>
            <div class="detail-item">
              <span class="detail-label">目标</span>
              <span class="detail-value mono">{{ targetText(detail) }}</span>
            </div>
            <div class="detail-item detail-wide">
              <span class="detail-label">请求</span>
              <span class="detail-value mono">{{ detail.httpMethod }} {{ detail.path }}</span>
            </div>
            <div class="detail-item">
              <span class="detail-label">结果</span>
              <span class="detail-value" :class="detail.success ? 'result-ok' : 'result-fail'">
                {{ detail.success ? '成功' : '失败' }}
              </span>
            </div>
            <div class="detail-item">
              <span class="detail-label">耗时 / IP</span>
              <span class="detail-value mono">
                {{ detail.durationMs != null ? `${detail.durationMs}ms` : '—' }} · {{ detail.ip ?? '—' }}
              </span>
            </div>
            <div v-if="detail.errorMessage" class="detail-item detail-wide">
              <span class="detail-label">错误</span>
              <span class="detail-value result-fail">{{ detail.errorMessage }}</span>
            </div>
          </div>

          <div class="detail-section">
            <div class="detail-section-title">请求参数（password / token 已脱敏）</div>
            <pre v-if="detailJson" class="detail-json">{{ detailJson }}</pre>
            <a-empty v-else description="该操作没有请求参数" />
          </div>
        </template>
        <a-empty v-else-if="!detailLoading" description="未找到该条审计记录" />
      </a-spin>
    </a-drawer>
  </section>
</template>

<style scoped>
.audit-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.audit-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.audit-kicker {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 11px;
  letter-spacing: 1.4px;
  color: rgba(120, 226, 255, 0.72);
}

.audit-head h1 {
  margin: 2px 0 4px;
  font-size: 22px;
  letter-spacing: 1px;
  color: #eaf9ff;
}

.audit-head p {
  margin: 0;
  font-size: 12px;
  color: rgba(160, 200, 228, 0.78);
}

.audit-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.audit-table {
  background: rgba(10, 24, 39, 0.86);
  border: 1px solid rgba(56, 232, 255, 0.18);
}

.audit-table :deep(.ant-table-tbody > tr) {
  cursor: pointer;
}

.mono {
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.user-name {
  margin-right: 6px;
  color: #d9f4ff;
}

.role-tag {
  margin: 0;
  font-size: 10px;
  line-height: 16px;
}

.result-ok {
  color: #2fd6a5;
  font-size: 12px;
}

.result-fail {
  color: #ff7b7b;
  font-size: 12px;
}

.detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.detail-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  padding: 8px 10px;
  background: rgba(12, 27, 44, 0.86);
  border: 1px solid rgba(56, 232, 255, 0.14);
}

.detail-wide {
  grid-column: span 2;
}

.detail-label {
  font-size: 11px;
  color: rgba(150, 190, 220, 0.7);
}

.detail-value {
  font-size: 12px;
  color: #d9f4ff;
  word-break: break-all;
}

.detail-section {
  margin-top: 14px;
}

.detail-section-title {
  margin-bottom: 6px;
  font-size: 12px;
  color: rgba(150, 200, 230, 0.8);
}

.detail-json {
  max-height: 380px;
  margin: 0;
  padding: 12px;
  overflow: auto;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  color: #bfe9ff;
  background: rgba(6, 16, 27, 0.92);
  border: 1px solid rgba(56, 232, 255, 0.16);
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
