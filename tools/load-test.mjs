#!/usr/bin/env node
/**
 * 轻量 API 压测基线脚本（零依赖，Node 18+ 内置 fetch）。
 *
 * 目标不是"压到极限"，而是给出一个可重复的**基线**：
 * 同一台机器、同一份数据下，改动前后各跑一次，就能看出接口是否变慢。
 *
 * 为什么不用 k6/JMeter：
 *   - 引入额外二进制与安装步骤，CI 里不划算；
 *   - 这里只需要"并发压 N 秒 + 分位耗时"，Node 足够。
 *
 * 用法：
 *   node tools/load-test.mjs                        # 默认 8 并发、10 秒
 *   node tools/load-test.mjs --concurrency 16 --duration 20
 *   node tools/load-test.mjs --base http://localhost:8080 --user admin --password sky-dispatch
 *
 * 输出：每个端点的请求数、错误数、平均/p50/p95/max 耗时，以及总 RPS。
 */
const args = process.argv.slice(2)

function arg(name, fallback) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const BASE = arg('base', 'http://localhost:8080').replace(/\/$/, '')
const USERNAME = arg('user', 'admin')
const PASSWORD = arg('password', 'sky-dispatch')
const CONCURRENCY = Math.max(1, Number(arg('concurrency', '8')))
const DURATION_S = Math.max(1, Number(arg('duration', '10')))

/** 只测读接口：写接口会改数据，压测结果不可比，也不该被压。 */
const ENDPOINTS = [
  { name: '看板 KPI', path: '/api/v1/dashboard/kpi' },
  { name: '订单列表', path: '/api/v1/orders?page=0&size=20' },
  { name: '任务列表', path: '/api/v1/tasks?page=0&size=20' },
  { name: '运营概览', path: '/api/v1/ops/overview' },
  { name: '审计列表', path: '/api/v1/audit?page=0&size=20' },
]

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

async function login() {
  const response = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  })
  if (!response.ok) {
    throw new Error(`登录失败：HTTP ${response.status}`)
  }
  const body = await response.json()
  return body.data.token
}

async function main() {
  console.log(`目标 ${BASE}，并发 ${CONCURRENCY}，持续 ${DURATION_S}s`)
  const token = await login()
  console.log(`登录成功（${USERNAME}），开始压测…`)

  const stats = new Map(ENDPOINTS.map((item) => [item.path, { name: item.name, durations: [], errors: 0 }]))
  const deadline = Date.now() + DURATION_S * 1000
  let requestIndex = 0

  async function worker() {
    while (Date.now() < deadline) {
      const endpoint = ENDPOINTS[requestIndex % ENDPOINTS.length]
      requestIndex += 1
      const start = performance.now()
      try {
        const response = await fetch(`${BASE}${endpoint.path}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        // 消费响应体，否则连接不会复用
        await response.arrayBuffer()
        const duration = performance.now() - start
        const bucket = stats.get(endpoint.path)
        bucket.durations.push(duration)
        if (!response.ok) bucket.errors += 1
      } catch {
        stats.get(endpoint.path).errors += 1
      }
    }
  }

  const startedAt = Date.now()
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
  const elapsed = (Date.now() - startedAt) / 1000

  let totalRequests = 0
  let totalErrors = 0
  const rows = []
  for (const bucket of stats.values()) {
    const sorted = [...bucket.durations].sort((a, b) => a - b)
    const count = bucket.durations.length
    totalRequests += count
    totalErrors += bucket.errors
    const avg = count === 0 ? 0 : sorted.reduce((sum, value) => sum + value, 0) / count
    rows.push({
      name: bucket.name,
      count,
      errors: bucket.errors,
      avg,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      max: sorted[count - 1] ?? 0,
    })
  }

  console.log('')
  console.log('| 端点 | 请求数 | 错误 | 平均 ms | p50 ms | p95 ms | max ms |')
  console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const row of rows) {
    console.log(`| ${row.name} | ${row.count} | ${row.errors} | ${row.avg.toFixed(1)} | `
      + `${row.p50.toFixed(1)} | ${row.p95.toFixed(1)} | ${row.max.toFixed(1)} |`)
  }
  console.log('')
  console.log(`总请求 ${totalRequests}，错误 ${totalErrors}，耗时 ${elapsed.toFixed(1)}s，`
    + `吞吐 ${(totalRequests / elapsed).toFixed(1)} req/s`)
}

main().catch((error) => {
  console.error(`压测失败：${error.message}`)
  console.error('请确认后端已启动（默认 http://localhost:8080）且账号密码正确。')
  process.exit(1)
})
