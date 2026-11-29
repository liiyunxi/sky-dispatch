import { expect, test } from '@playwright/test'
import { login } from './helpers'

/**
 * 布局响应式：侧栏在窄屏自动收起，宽屏默认展开，折叠按钮双向可用。
 *
 * 这条用例保护的是"笔记本 1280/1366 宽也能完整操作"这个真实场景——
 * 侧栏展开时顶栏按钮容易被挤出视口。
 */
test.describe('布局与侧栏', () => {
  test('宽屏默认展开侧栏', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page)
    await expect(page.locator('.app-sider')).not.toHaveClass(/ant-layout-sider-collapsed/)
  })

  test('窄屏自动收起，折叠按钮可切换', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await login(page)
    const sider = page.locator('.app-sider')
    await expect(sider).toHaveClass(/ant-layout-sider-collapsed/)

    await page.locator('.collapse-btn').click()
    await expect(sider).not.toHaveClass(/ant-layout-sider-collapsed/)

    await page.locator('.collapse-btn').click()
    await expect(sider).toHaveClass(/ant-layout-sider-collapsed/)
  })
})
