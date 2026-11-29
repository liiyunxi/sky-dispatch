import { http } from './client'
import type {
  AirspaceZone,
  AlgorithmHealth,
  AuditDetail,
  AuditFilterOptions,
  AuditItem,
  BatchCompareResult,
  CandidatePreview,
  ChargingStation,
  ConflictView,
  DispatchDecision,
  DispatchResult,
  DispatchTask,
  DispatchStrategyType,
  Drone,
  DroneCreateRequest,
  DroneStatus,
  FaultRequest,
  FaultResponse,
  InfrastructureOverview,
  InfrastructureVertiport,
  Kpi,
  EventLogItem,
  OpsOverview,
  Order,
  OrderCreateRequest,
  OrderStatus,
  OrderTrace,
  PageResponse,
  Priority,
  DroneFrame,
  ScenarioInfo,
  ScenarioKey,
  ScenarioResult,
  SimulationReplay,
  SimulationRun,
  SimulationRuntimeState,
  Snapshot,
  StrategicSlotSnapshot,
  TaskStatus,
  TaskStatusStats,
  TaskTrajectory,
  TickResult,
  VertiportUpdateRequest,
  Waypoint,
  ZoneCreateRequest,
} from './types'

/**
 * 后端接口清单（与 docs/03-api-contract.md 一一对应）。
 *
 * 全部集中在一个文件里，是为了让"前端到底调了哪些接口"一眼可见；
 * 拆成 8 个文件反而要来回翻。接口多了之后再按模块拆。
 */

// ---------------------------------------------------------------------------
// 看板
// ---------------------------------------------------------------------------
export const dashboardApi = {
  kpi: () => http.get<Kpi>('/dashboard/kpi', undefined, true),
  drones: () => http.get<DroneFrame[]>('/dashboard/drones', undefined, true),
  snapshot: () => http.get<Snapshot>('/dashboard/snapshot', undefined, true),
  conflicts: (status?: string) => http.get<ConflictView[]>('/dashboard/conflicts', { status }, true),
  resolveConflict: (id: number, resolution?: string) =>
    http.post<ConflictView>(`/dashboard/conflicts/${id}/resolve`, undefined, { resolution }),
  algorithmHealth: () => http.get<AlgorithmHealth>('/dashboard/algorithm-health', undefined, true),
}

// ---------------------------------------------------------------------------
// 订单
// ---------------------------------------------------------------------------
export const orderApi = {
  /**
   * 分页查询。
   *
   * statuses 用逗号分隔的枚举串传（Spring 会自动切成 List）：
   * 订单页的「流水线阶段」一次代表多个状态，走后端筛选才能保证分页总数正确。
   */
  list: (params: {
    status?: OrderStatus
    statuses?: string
    priority?: Priority
    page?: number
    size?: number
  }) => http.get<PageResponse<Order>>('/orders', params),
  get: (id: number) => http.get<Order>(`/orders/${id}`),
  /** 订单全链路：订单快照 + 任务执行 + 事件时间线 + 派单决策（可静默，供自动刷新） */
  trace: (id: number, silent = false) => http.get<OrderTrace>(`/orders/${id}/trace`, undefined, silent),
  create: (body: OrderCreateRequest) => http.post<Order>('/orders', body),
  cancel: (id: number) => http.post<Order>(`/orders/${id}/cancel`),
  dispatch: (id: number, strategy?: string) =>
    http.post<DispatchResult>(`/orders/${id}/dispatch`, undefined, { strategy }),
  /** 重派失败订单：后端先把 FAILED 打开为 CREATED，再按策略立即派单 */
  redispatch: (id: number, strategy?: string) =>
    http.post<DispatchResult>(`/orders/${id}/redispatch`, undefined, { strategy }),
}

// ---------------------------------------------------------------------------
// 无人机
// ---------------------------------------------------------------------------
export const droneApi = {
  list: (status?: DroneStatus) => http.get<Drone[]>('/drones', { status }),
  get: (id: number) => http.get<Drone>(`/drones/${id}`),
  register: (body: DroneCreateRequest) => http.post<Drone>('/drones', body),
  updateStatus: (id: number, status: DroneStatus) =>
    http.patch<Drone>(`/drones/${id}/status`, { status }),
}

// ---------------------------------------------------------------------------
// 空域
// ---------------------------------------------------------------------------
export const airspaceApi = {
  list: () => http.get<AirspaceZone[]>('/airspace/zones'),
  create: (body: ZoneCreateRequest) => http.post<AirspaceZone>('/airspace/zones', body),
  /** 编辑空域：类型/形状/高度带/时间窗/启停可改，编码保持不变 */
  updateZone: (id: number, body: ZoneCreateRequest) =>
    http.put<AirspaceZone>(`/airspace/zones/${id}`, body),
  remove: (id: number) => http.delete<{ success: boolean; message: string }>(`/airspace/zones/${id}`),
}

// ---------------------------------------------------------------------------
// 充电站
// ---------------------------------------------------------------------------
export const stationApi = {
  /** 全部启用的充电站：画在态势地图与立体视图上，让运营看得见"中途能落哪儿" */
  list: () => http.get<ChargingStation[]>('/stations'),
}

// ---------------------------------------------------------------------------
// 基础设施（充电站排队 / 机巢容量 / 战略时隙）
// ---------------------------------------------------------------------------
export const infrastructureApi = {
  /** 一次拿到充电站运行态、机巢配置与战略时隙快照 */
  overview: () => http.get<InfrastructureOverview>('/infrastructure', undefined, true),
  /** 只读战略时隙快照 */
  slots: () => http.get<StrategicSlotSnapshot>('/infrastructure/slots', undefined, true),
  /** 修改某机巢的坪位数 / 周转时间 */
  updateVertiport: (id: number, body: VertiportUpdateRequest) =>
    http.patch<InfrastructureVertiport>(`/infrastructure/vertiports/${id}`, body),
}

// ---------------------------------------------------------------------------
// 调度
// ---------------------------------------------------------------------------
export const dispatchApi = {
  strategies: () => http.get<DispatchStrategyType[]>('/dispatch/strategies'),
  autoDispatch: (strategy?: string, limit = 5) =>
    http.post<DispatchResult[]>('/dispatch/auto', undefined, { strategy, limit }),
  decisions: (orderId: number) =>
    http.get<DispatchDecision[]>('/dispatch/decisions', { orderId }, true),
  /** 搜罗可承接订单的无人机（派单前预览，只返回入围候选） */
  candidates: (orderId: number, strategy?: string) =>
    http.get<CandidatePreview>('/dispatch/candidates', { orderId, strategy }, true),
  /** 批量派单策略对比（只读，不创建任务） */
  compare: (limit = 10, strategies?: string[]) =>
    http.post<BatchCompareResult>('/dispatch/compare', { limit, strategies }),
}

// ---------------------------------------------------------------------------
// 任务
// ---------------------------------------------------------------------------
export const taskApi = {
  list: (params: {
    status?: TaskStatus
    /** 逗号分隔的状态集合（Spring 自动解析），用于任务指挥台的飞行阶段筛选 */
    statuses?: string
    droneId?: number
    page?: number
    size?: number
  }) => http.get<PageResponse<DispatchTask>>('/tasks', params),
  /** 任务态势：各状态任务数 + 活动任务数 */
  stats: () => http.get<TaskStatusStats>('/tasks/stats', undefined, true),
  get: (id: number) => http.get<DispatchTask>(`/tasks/${id}`),
  waypoints: (id: number) => http.get<Waypoint[]>(`/tasks/${id}/waypoints`),
  events: (id: number) => http.get<EventLogItem[]>(`/tasks/${id}/events`, undefined, true),
  /** 任务飞行轨迹（遥测降采样），用于轨迹回放 */
  trajectory: (id: number) => http.get<TaskTrajectory>(`/tasks/${id}/trajectory`, undefined, true),
  abort: (id: number, reason?: string) => http.post<DispatchTask>(`/tasks/${id}/abort`, { reason }),
}

// ---------------------------------------------------------------------------
// 仿真
// ---------------------------------------------------------------------------
export const simulationApi = {
  start: (body?: { name?: string; tickMs?: number; speedFactor?: number; randomSeed?: number }) =>
    http.post<SimulationRun>('/simulation/runs', body ?? {}),
  stop: (id: number) => http.post<SimulationRun>(`/simulation/runs/${id}/stop`),
  current: () => http.get<SimulationRun | null>('/simulation/runs/current', undefined, true),
  /** 运行历史（倒序分页），回放页选择历史轮次 */
  runs: (page = 0, size = 20) =>
    http.get<PageResponse<SimulationRun>>('/simulation/runs', { page, size }, true),
  tick: () => http.post<TickResult>('/simulation/tick'),
  /** 运行时状态：引擎是否在推进、自动派单是否开启 */
  state: () => http.get<SimulationRuntimeState>('/simulation/state', undefined, true),
  /** 开关自动派单（关掉后由人工派单，便于观察"派单到底做了什么"） */
  setAutoDispatch: (enabled: boolean) =>
    http.post<SimulationRuntimeState>('/simulation/auto-dispatch', undefined, { enabled }),
  /** 暂停推进（手动步进仍可用） */
  pause: () => http.post<SimulationRuntimeState>('/simulation/pause'),
  /** 从暂停处继续（不重置计时；想从 0 开始请用 start 新建一轮） */
  resume: () => http.post<SimulationRuntimeState>('/simulation/resume'),
  /** 人工注入飞行故障（下一拍生效，演示时可精确复现） */
  injectFault: (body: FaultRequest) => http.post<FaultResponse>('/simulation/fault', body),
  /** 运行事件回放（按仿真时间顺序） */
  replay: (runId: number) => http.get<SimulationReplay>(`/simulation/runs/${runId}/replay`, undefined, true),
}

// ---------------------------------------------------------------------------
// 演示场景编排
// ---------------------------------------------------------------------------
export const scenarioApi = {
  /** 可一键触发的演示剧本（文案由后端下发） */
  catalog: () => http.get<ScenarioInfo[]>('/scenarios'),
  /** 触发剧本：走正常业务路径并记录 SCENARIO 事件 */
  trigger: (key: ScenarioKey) => http.post<ScenarioResult>(`/scenarios/${key}`),
}

// ---------------------------------------------------------------------------
// 报表
// ---------------------------------------------------------------------------
export const reportApi = {
  telemetryCsv: (taskId: number) => http.download(`/reports/tasks/${taskId}/telemetry.csv`),
  eventsCsv: (taskId?: number) => http.download('/reports/events.csv', { taskId }),
  tasksCsv: () => http.download('/reports/tasks.csv'),
}

// ---------------------------------------------------------------------------
// 运营闭环
// ---------------------------------------------------------------------------
export const opsApi = {
  /** 运营概览：指标 + 失败归因 + 超时待办 + 近 12 小时趋势（静默轮询，避免刷屏） */
  overview: (hours = 24) => http.get<OpsOverview>('/ops/overview', { hours }, true),
}

// ---------------------------------------------------------------------------
// 审计日志
// ---------------------------------------------------------------------------
export const auditApi = {
  list: (params: {
    username?: string
    action?: string
    success?: boolean
    page?: number
    size?: number
  }) => http.get<PageResponse<AuditItem>>('/audit', params),
  detail: (id: number) => http.get<AuditDetail>(`/audit/${id}`),
  /** 出现过的动作与操作者，供筛选下拉使用 */
  filters: () => http.get<AuditFilterOptions>('/audit/filters', undefined, true),
}

export * from './types'
