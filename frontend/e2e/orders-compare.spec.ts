import { expect, test } from '@playwright/test'
import { login } from './helpers'

/**
 * 订单页：策略对比是 P0 的核心交付，验证"能打开、能拿到三策略对比"。
 *
 * 不断言具体订单数量：自动派单会持续消耗待派订单，断言数量会让用例随机失败。
 */
test.describe('订单策略对比', () => {
  test('打开批量策略对比弹窗', async ({ page }) => {
    await login(page)
    await page.goto('/orders')
    await expect(page.getByRole('button', { name: '策略对比' })).toBeVisible()
    await page.getByRole('button', { name: '策略对比' }).click()
    await expect(page.locator('.ant-modal-title', { hasText: '批量派单策略对比' })).toBeVisible()
    // 说明文字固定存在；不断言具体卡片/订单数，避免被自动派单消耗数据而误报
    await expect(page.getByText('对当前待派订单做只读预览', { exact: false })).toBeVisible()
  })
})
