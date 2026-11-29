import { expect, test } from '@playwright/test'
import { login } from './helpers'

/**
 * 登录与角色：整个系统只有这两个入口，坏了所有页面都用不了。
 */
test.describe('登录与角色', () => {
  test('管理员登录后进入实时看板', async ({ page }) => {
    await login(page)
    await expect(page).toHaveTitle(/实时看板/)
    await expect(page.locator('.app-sider')).toBeVisible()
    // 顶栏角色徽标：管理员
    await expect(page.getByText('管理账号', { exact: true })).toBeVisible()
  })

  test('只读账号顶栏显示只读并禁用仿真控制', async ({ page }) => {
    await login(page, 'viewer', 'sky-viewer')
    await expect(page.getByText('只读账号', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '新建运行' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '暂停仿真' })).toBeDisabled()
  })
})
