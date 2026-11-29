import { defineConfig, devices } from '@playwright/test'

/**
 * Playwright 端到端测试配置。
 *
 * 只覆盖"打开页面就能验证的核心链路"：登录、策略对比、运营中心、审计日志、只读角色。
 * 不放仿真过程类断言——仿真有随机种子与时间推进，端到端断言它会让 CI 变成看运气。
 *
 * 本地：
 *   1. 先起后端（8080）与前端（5173，npm run dev）
 *   2. npm run test:e2e
 *
 * CI：
 *   workflow 先启动后端与 `npm run build && npm run preview`（4173），
 *   再用 E2E_BASE_URL=http://localhost:4173 运行本配置。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  // 共用一个后端：串行执行，避免并发登录把登录限流打满
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // 本地可用系统浏览器跑（PW_CHANNEL=chrome），免去下载 Playwright 专用 Chromium；
        // CI 不设置该变量，走 playwright install 下载的 chromium。
        channel: process.env.PW_CHANNEL || undefined,
      },
    },
  ],
})
