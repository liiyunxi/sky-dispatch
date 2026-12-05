import { expect, test } from '@playwright/test'
import { login } from './helpers'

/**
 * 无人机制造工坊：选型、评估与自定义部件。
 *
 * 只断言"打开就能验证"的链路：三维预览出画面、切换出厂方案后指标变化、
 * 评估页给出优化建议、自定义部件能创建并装上。具体数值随参数调整会变，
 * 所以断言存在性与关键文案，不写死推重比。
 */
test.describe('无人机制造工坊', () => {
  test('选型、评估并创建自定义部件', async ({ page }) => {
    await login(page)
    await page.goto('/workshop')

    await expect(page.getByRole('heading', { name: '无人机制造工坊' })).toBeVisible()
    await expect(page.locator('.stage-canvas canvas')).toBeVisible()
    await expect(page.locator('.metric-strip')).toContainText('推重比')
    await expect(page.locator('.stage-hud')).toContainText('X4-450')

    // 切到重载消防：三维模型与指标应随选型变化
    await page.getByRole('button', { name: '重载消防' }).click()
    await expect(page.locator('.stage-hud')).toContainText('H8-900')

    // 评估步骤：必须给出优化建议或"配置均衡"的结论
    await page.getByText('评估', { exact: true }).click()
    await expect(page.getByText('优化建议', { exact: true })).toBeVisible()
    await expect(page.locator('.suggestion-row').first()).toBeVisible()

    // 自定义部件：填名称即可创建，并自动挂到当前方案
    await page.getByRole('button', { name: /自定义部件/ }).click()
    await page.getByPlaceholder('例如：喷火清障模块').fill('测试气体检测模块')
    await page.getByRole('button', { name: '创建并装上' }).click()
    await expect(page.getByText('测试气体检测模块').first()).toBeVisible()
    await expect(page.locator('.mounted-row')).toContainText('测试气体检测模块')
  })
})
