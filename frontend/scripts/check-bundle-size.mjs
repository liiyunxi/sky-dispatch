#!/usr/bin/env node
/**
 * 构建体积预算检查。
 *
 * 为什么需要它：前端最容易在"顺手多引一个库"时悄悄变胖，
 * 而变胖只会体现在用户首屏等待里，代码评审很难看出来。
 * 这里给单文件与总量设硬阈值，CI 里构建后立刻检查，超限直接失败。
 *
 * 阈值按当前基线留了约 10% 余量：
 *   - antd 是最大单块（约 1.5MB / gzip 474KB），所以单文件上限取 1700KB / gzip 550KB；
 *   - 总量上限覆盖当前 3.2MB 左右并留出增长空间。
 * 需要临时放宽时可用环境变量覆盖（例如 BUDGET_MAX_FILE_KB=1900）。
 *
 * 用法：npm run check:bundle（需先 npm run build）
 */
import { gzipSync } from 'node:zlib'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DIST = 'dist/assets'

const BUDGET = {
  /** 单个 JS/CSS 文件原始体积上限（KB） */
  maxFileKb: Number(process.env.BUDGET_MAX_FILE_KB ?? 1700),
  /** 单个 JS/CSS 文件 gzip 后上限（KB） */
  maxFileGzipKb: Number(process.env.BUDGET_MAX_FILE_GZIP_KB ?? 550),
  /** 全部产物原始体积上限（KB） */
  maxTotalKb: Number(process.env.BUDGET_MAX_TOTAL_KB ?? 5000),
}

function listAssets(dir) {
  const result = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      result.push(...listAssets(full))
      continue
    }
    if (!/\.(js|css)$/.test(name)) continue
    const buffer = readFileSync(full)
    result.push({
      name,
      rawKb: buffer.length / 1024,
      gzipKb: gzipSync(buffer).length / 1024,
    })
  }
  return result
}

const assets = listAssets(DIST).sort((a, b) => b.rawKb - a.rawKb)
if (assets.length === 0) {
  console.error(`未找到构建产物：${DIST}。请先运行 npm run build。`)
  process.exit(1)
}

const totalRaw = assets.reduce((sum, item) => sum + item.rawKb, 0)
const totalGzip = assets.reduce((sum, item) => sum + item.gzipKb, 0)

console.log('构建体积 Top 8（原始 / gzip）：')
for (const item of assets.slice(0, 8)) {
  console.log(`  ${item.name.padEnd(44)} ${item.rawKb.toFixed(1).padStart(8)} KB  ${item.gzipKb.toFixed(1).padStart(7)} KB`)
}
console.log(`合计：${totalRaw.toFixed(1)} KB / gzip ${totalGzip.toFixed(1)} KB，共 ${assets.length} 个文件`)

const failures = []
for (const item of assets) {
  if (item.rawKb > BUDGET.maxFileKb) {
    failures.push(`${item.name} 原始 ${item.rawKb.toFixed(1)}KB > 上限 ${BUDGET.maxFileKb}KB`)
  }
  if (item.gzipKb > BUDGET.maxFileGzipKb) {
    failures.push(`${item.name} gzip ${item.gzipKb.toFixed(1)}KB > 上限 ${BUDGET.maxFileGzipKb}KB`)
  }
}
if (totalRaw > BUDGET.maxTotalKb) {
  failures.push(`产物合计 ${totalRaw.toFixed(1)}KB > 上限 ${BUDGET.maxTotalKb}KB`)
}

if (failures.length > 0) {
  console.error('\n体积预算超限：')
  failures.forEach((line) => console.error(`  - ${line}`))
  process.exit(1)
}
console.log('体积预算检查通过。')
