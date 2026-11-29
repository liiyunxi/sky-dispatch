import { expect, type Page } from '@playwright/test'

/**
 * 端到端测试的公共动作。
 *
 * 登录表单的输入框是原生 input（不是 Ant 组件），用 name 选择器最稳；
 * 登录成功后前端会先显示 ACCESS GRANTED 再跳转，所以等侧栏品牌区出现，
 * 而不是等某个接口返回。
 */
export async function login(
  page: Page,
  username = 'admin',
  password = 'sky-dispatch',
): Promise<void> {
  await page.goto('/login')
  await page.locator('input[name="username"]').fill(username)
  await page.locator('input[name="password"]').fill(password)
  await page.locator('button[type="submit"]').click()
  // 登录页不渲染侧栏；侧栏出现即代表已进入主应用（折叠状态下品牌文字会隐藏，不能等它）
  await expect(page.locator('.app-sider')).toBeVisible({ timeout: 20_000 })
}

/** 退出登录：顶栏退出按钮是图标按钮，用类名定位。 */
export async function logout(page: Page): Promise<void> {
  await page.locator('.logout-btn').click()
  await expect(page).toHaveURL(/\/login/)
}
