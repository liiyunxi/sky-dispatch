import { computed, ref } from 'vue'
import { http } from '@/api/client'
import { clearAuth, getRole, getToken, getUsername, setAuth } from '@/api/token'

/**
 * 登录态（组合式函数，不引入 Pinia）。
 *
 * 模块级 ref 让 App / 登录页共享同一份状态；
 * token 的持久化与过期判断在 api/token.ts，避免与 client.ts 循环依赖。
 *
 * 角色只有两种：
 *  - ADMIN  ：可读可写（下单、派单、改空域、控仿真）
 *  - VIEWER ：只读（看板、回放、导出），写操作由后端 403 兜底
 */

interface LoginResponse {
  token: string
  username: string
  role: 'ADMIN' | 'VIEWER'
  /** epoch 秒 */
  expiresAt: number
}

const token = ref(getToken() ?? '')
const username = ref(getUsername())
const role = ref<'ADMIN' | 'VIEWER'>(getRole())
const authenticated = computed(() => Boolean(token.value))
/** 只读账号：界面用它禁用写操作入口，避免用户点了才看到 403 */
const readonly = computed(() => role.value !== 'ADMIN')

async function login(user: string, password: string): Promise<void> {
  // 静默请求：登录页会把错误渲染成行内提示，不需要全局 message 再弹一次
  const data = await http.postSilent<LoginResponse>('/auth/login', {
    username: user,
    password,
  })
  setAuth(data.token, data.username, data.role, data.expiresAt)
  token.value = data.token
  username.value = data.username
  role.value = data.role === 'ADMIN' ? 'ADMIN' : 'VIEWER'
}

function logout(): void {
  clearAuth()
  token.value = ''
  username.value = ''
  role.value = 'VIEWER'
}

export function useAuth() {
  return { token, username, role, readonly, authenticated, login, logout }
}
