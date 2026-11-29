import { expect, test } from '@playwright/test'
import { login } from './helpers'

/**
 * 运营中心与审计日志：P1 新增的两个闭环页面。
 *
 * 断言"结构与文案"而不是具体数值：数值随仿真变化，断言数值会让 CI 变成看运气。
 */
test.describe('运营与审计', () => {
  test('运营中心展示指标与待处理区域', async ({ page }) => {
    await login(page)
    await page.goto('/ops')
    await expect(page.locator('h1', { hasText: '运营中心' })).toBeVisible()
    await expect(page.getByText('准时率')).toBeVisible()
    await expect(page.getByText('平均配送时长')).toBeVisible()
    await expect(page.getByText('失败原因 TOP')).toBeVisible()
    await expect(page.getByText('待处理', { exact: true })).toBeVisible()
  })

  test('审计日志页展示写操作留痕表格', async ({ page }) => {
    await login(page)
    await page.goto('/audit')
    await expect(page.locator('h1', { hasText: '审计日志' })).toBeVisible()
    // 表头固定存在，即使当前没有记录；限定在表头内，避免与筛选框 placeholder 重名
    const head = page.locator('.ant-table-thead')
    await expect(head.getByText('操作者')).toBeVisible()
    await expect(head.getByText('动作')).toBeVisible()
  })

  test('演示中心可以回放历史运行', async ({ page }) => {
    await login(page)
    await page.goto('/demo')
    await expect(page.locator('.section-title', { hasText: '运行事件回放' })).toBeVisible()
    // 运行选择器在回放数据加载后才渲染（有历史运行时显示 "#1 · 默认仿真运行"）
    await expect(page.locator('.run-select').first()).toBeVisible({ timeout: 20_000 })
  })
})
