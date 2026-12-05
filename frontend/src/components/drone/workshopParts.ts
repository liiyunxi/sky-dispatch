/**
 * 无人机制造工坊：部件库、选型方案与本地持久化。
 *
 * <p><b>为什么单独建一套部件数据</b>：机队页的 {@code droneParts.ts} 是"在册机型
 * 有哪些零件"的说明目录（一台固定型号拆开看），而这里是"从零攒一台"的可选件市场：
 * 每个候选件都带重量 / 功率 / 拉力 / 价格，选型会直接改变推重比、载重与续航。
 * 两套数据的用途不同，混在一起会让"说明"和"选型"互相污染。
 *
 * <p><b>为什么允许自定义部件</b>：真实需求从来不只限于预设清单 —— 用户可能想给
 * 无人机加喷火清障、喊话、气体检测等模块。只要按同一套字段描述（重量、功率、
 * 外形尺寸、标签），它就能参与性能计算与三维预览，不需要改代码。
 *
 * <p>内置件与自定义件共用 {@link WorkshopPart} 结构；自定义件存 localStorage，
 * 出厂方案（{@link WORKSHOP_PRESETS}）只引用内置件 id。
 */

export type WorkshopCategory = 'frame' | 'motor' | 'prop' | 'battery' | 'avionics' | 'payload' | 'safety'

export interface WorkshopCategoryMeta {
  key: WorkshopCategory
  label: string
  /** 一句话说明这一层在决定什么 */
  hint: string
  color: string
  /** 是否可多选（载荷/安全可以挂多个，机架/电机/桨/电池/航电只能选一个） */
  multiple: boolean
}

/** 五个装配步骤：结构 → 动力 → 航电 → 载荷 → 评估 */
export const WORKSHOP_CATEGORIES: WorkshopCategoryMeta[] = [
  {
    key: 'frame',
    label: '机架',
    hint: '臂数、轴距与结构自重，决定整机的载重上限',
    color: '#64748b',
    multiple: false,
  },
  {
    key: 'motor',
    label: '电机',
    hint: '每支机臂一颗，拉力与功率决定推重比',
    color: '#1677ff',
    multiple: false,
  },
  {
    key: 'prop',
    label: '桨叶',
    hint: '桨径与效率决定同样功率下能榨出多少拉力',
    color: '#13c2c2',
    multiple: false,
  },
  {
    key: 'battery',
    label: '电池',
    hint: '容量决定续航，放电倍率决定能不能喂饱电机',
    color: '#52c41a',
    multiple: false,
  },
  {
    key: 'avionics',
    label: '航电',
    hint: '飞控、链路与定位：决定它能不能安全地自主飞行',
    color: '#0891b2',
    multiple: false,
  },
  {
    key: 'payload',
    label: '任务载荷',
    hint: '真正干活的部分，可挂多个（货舱 / 云台 / 喷火 / 喷洒…）',
    color: '#d97706',
    multiple: true,
  },
  {
    key: 'safety',
    label: '安全模块',
    hint: '降落伞、避障、应急信标：把"掉下来"变成"落下来"',
    color: '#dc2626',
    multiple: true,
  },
]

export function categoryMeta(key: WorkshopCategory): WorkshopCategoryMeta {
  return WORKSHOP_CATEGORIES.find((item) => item.key === key) ?? WORKSHOP_CATEGORIES[0]
}

/** 载荷模块在三维预览里的外形，决定挂上去长什么样 */
export type WorkshopShape = 'box' | 'nozzle' | 'tank' | 'dome' | 'canister'

export interface WorkshopPart {
  id: string
  name: string
  category: WorkshopCategory
  /** 单件重量（g） */
  massG: number
  /** 单件价格（元） */
  costCny: number
  description: string
  tags: string[]
  /** 用户自定义件：可删除，会持久化 */
  custom?: boolean
  /** 语义色（自定义件在预览里用它区分） */
  color?: string

  // ---- 机架 ----
  /** 机臂数量（= 电机数 = 桨数） */
  arms?: number
  /** 机身中心到电机轴的水平距离（cm） */
  podDistanceCm?: number
  /** 机身尺寸（cm，宽 × 长 × 厚） */
  bodySizeCm?: [number, number, number]
  /** 机架额定载重（kg） */
  maxPayloadKg?: number
  /** 建议巡航速度（m/s） */
  cruiseMps?: number

  // ---- 动力 ----
  /** 单件满油拉力（g）；电机填，桨用 efficiency 修正 */
  thrustG?: number
  /** 单件额定功率（W） */
  powerW?: number
  /** 单件峰值功率（W） */
  peakPowerW?: number
  /** 桨的拉力系数（1 = 标准桨） */
  efficiency?: number
  /** 桨径（cm） */
  diameterCm?: number

  // ---- 电池 ----
  /** 容量（Wh） */
  capacityWh?: number
  /** 最大持续放电功率（W） */
  maxDischargeW?: number
  /** 电芯串数（仅展示） */
  cells?: number

  // ---- 载荷 / 安全 ----
  /** 外形尺寸（cm，宽 × 长 × 高） */
  sizeCm?: [number, number, number]
  shape?: WorkshopShape
}

/** 当前选型：单选件存 id，多选件存 id 数组 */
export interface WorkshopSelection {
  frameId: string
  motorId: string
  propId: string
  batteryId: string
  avionicsId: string
  payloadIds: string[]
  safetyIds: string[]
}

/** 出厂预设：一键装出一台"能飞"的整机，避免用户面对空场景无从下手 */
export interface WorkshopPreset {
  id: string
  name: string
  desc: string
  selection: WorkshopSelection
}

export const WORKSHOP_PRESETS: WorkshopPreset[] = [
  {
    id: 'preset-light',
    name: '轻量配送',
    desc: '4 轴 + 5kg 货舱：城市末端配送的入门配置',
    selection: {
      frameId: 'frame-x4',
      motorId: 'motor-2212',
      propId: 'prop-9',
      batteryId: 'battery-6s8',
      avionicsId: 'av-basic',
      payloadIds: ['payload-cargo2'],
      safetyIds: ['safety-parachute'],
    },
  },
  {
    id: 'preset-survey',
    name: '中型巡检',
    desc: '6 轴 + 云台 + 避障：电力/园区巡检配置',
    selection: {
      frameId: 'frame-m6',
      motorId: 'motor-3110',
      propId: 'prop-12',
      batteryId: 'battery-6s16',
      avionicsId: 'av-lte',
      payloadIds: ['payload-camera'],
      safetyIds: ['safety-radar', 'safety-beacon'],
    },
  },
  {
    id: 'preset-fire',
    name: '重载消防',
    desc: '8 轴 + 喷火清障：展示"自定义功能模块"的极限配置',
    selection: {
      frameId: 'frame-h8',
      motorId: 'motor-4114',
      propId: 'prop-15',
      batteryId: 'battery-12s22',
      avionicsId: 'av-redundant',
      payloadIds: ['payload-flame'],
      safetyIds: ['safety-parachute', 'safety-radar'],
    },
  },
]

/** 内置件库（价格只用于方案估算，不代表真实采购价） */
export const WORKSHOP_PARTS: WorkshopPart[] = [
  // ------------------------------ 机架 ------------------------------
  {
    id: 'frame-x4',
    name: 'X4-450 轻量四轴机架',
    category: 'frame',
    massG: 700,
    costCny: 700,
    arms: 4,
    podDistanceCm: 22.5,
    bodySizeCm: [22, 26, 8],
    maxPayloadKg: 2,
    cruiseMps: 18,
    color: '#94a3b8',
    tags: ['碳纤维', '折叠'],
    description: '450mm 轴距的入门四轴，结构简单、维护成本低，适合 2kg 以内的末端配送。',
  },
  {
    id: 'frame-fold4',
    name: 'F4-380 折叠四轴机架',
    category: 'frame',
    massG: 520,
    costCny: 450,
    arms: 4,
    podDistanceCm: 19,
    bodySizeCm: [20, 24, 7],
    maxPayloadKg: 1.5,
    cruiseMps: 16,
    color: '#9ca3af',
    tags: ['便携', '折叠'],
    description: '机臂可折叠，收纳体积小；载重与抗风能力都弱一些，适合短途轻载。',
  },
  {
    id: 'frame-m6',
    name: 'M6-650 中型六轴机架',
    category: 'frame',
    massG: 1800,
    costCny: 1600,
    arms: 6,
    podDistanceCm: 32.5,
    bodySizeCm: [30, 38, 10],
    maxPayloadKg: 6,
    cruiseMps: 16,
    color: '#94a3b8',
    tags: ['六轴', '冗余'],
    description: '六轴在单电机失效时仍有姿控余量，载重与安全性的平衡点。',
  },
  {
    id: 'frame-h8',
    name: 'H8-900 重载八轴机架',
    category: 'frame',
    massG: 3200,
    costCny: 3200,
    arms: 8,
    podDistanceCm: 45,
    bodySizeCm: [40, 52, 15],
    maxPayloadKg: 18,
    cruiseMps: 14,
    color: '#a8b3c1',
    tags: ['八轴', '重载'],
    description: '900mm 轴距、双层机臂，单臂失效仍可降落；自重较大，需要高功率动力组。',
  },

  // ------------------------------ 电机 ------------------------------
  {
    id: 'motor-2212',
    name: '2212 轻量无刷电机',
    category: 'motor',
    massG: 55,
    costCny: 90,
    thrustG: 1800,
    powerW: 280,
    peakPowerW: 340,
    tags: ['轻量', '低功耗'],
    description: '小轴距四轴的常见动力，单颗满油拉力约 1.8kg。',
  },
  {
    id: 'motor-3110',
    name: '3110 中型无刷电机',
    category: 'motor',
    massG: 120,
    costCny: 180,
    thrustG: 3400,
    powerW: 520,
    peakPowerW: 650,
    tags: ['中型', '均衡'],
    description: '中型六轴的主力动力，拉力与效率兼顾。',
  },
  {
    id: 'motor-4114',
    name: '4114 重载无刷电机',
    category: 'motor',
    massG: 230,
    costCny: 320,
    thrustG: 6000,
    powerW: 900,
    peakPowerW: 1100,
    tags: ['重载', '高拉力'],
    description: '大桨重载平台常用，单颗拉力 6kg，但需要高放电倍率电池。',
  },
  {
    id: 'motor-5008',
    name: '5008 高效无刷电机',
    category: 'motor',
    massG: 300,
    costCny: 420,
    thrustG: 6800,
    powerW: 1000,
    peakPowerW: 1200,
    tags: ['高效', '长航时'],
    description: '大直径低转速设计，牺牲一点机动性换取更高效率。',
  },

  // ------------------------------ 桨叶 ------------------------------
  {
    id: 'prop-9',
    name: '9 寸折叠桨',
    category: 'prop',
    massG: 20,
    costCny: 25,
    efficiency: 0.9,
    diameterCm: 23,
    tags: ['折叠', '轻量'],
    description: '便携机常用；桨径小，拉力系数 0.9。',
  },
  {
    id: 'prop-12',
    name: '12 寸碳纤维桨',
    category: 'prop',
    massG: 45,
    costCny: 45,
    efficiency: 1,
    diameterCm: 30.5,
    tags: ['碳桨', '标准'],
    description: '最通用的尺寸，效率与响应平衡。',
  },
  {
    id: 'prop-15',
    name: '15 寸碳纤维桨',
    category: 'prop',
    massG: 85,
    costCny: 80,
    efficiency: 1.12,
    diameterCm: 38.1,
    tags: ['碳桨', '大桨'],
    description: '桨径更大，同样功率下多出约 12% 拉力，但需要更长的机臂。',
  },
  {
    id: 'prop-18',
    name: '18 寸折叠桨',
    category: 'prop',
    massG: 120,
    costCny: 120,
    efficiency: 1.22,
    diameterCm: 45.7,
    tags: ['折叠', '高效率'],
    description: '重载平台的长航时选择，需要高扭矩电机与足够离地间隙。',
  },

  // ------------------------------ 电池 ------------------------------
  {
    id: 'battery-6s8',
    name: '6S 12Ah 半固态电池',
    category: 'battery',
    massG: 1300,
    costCny: 1200,
    capacityWh: 266,
    maxDischargeW: 5000,
    cells: 6,
    sizeCm: [15, 5.5, 5],
    tags: ['轻量', '半固态'],
    description: '266Wh / 5kW 放电，适配轻量四轴，兼顾重量与续航。',
  },
  {
    id: 'battery-6s16',
    name: '6S 16Ah 锂聚合物电池',
    category: 'battery',
    massG: 1750,
    costCny: 1600,
    capacityWh: 355,
    maxDischargeW: 6000,
    cells: 6,
    sizeCm: [16, 6, 5],
    tags: ['大容量', '成熟'],
    description: '355Wh / 6kW 放电，中型平台的标准配置。',
  },
  {
    id: 'battery-6s12s',
    name: '6S 12Ah 固态电池',
    category: 'battery',
    massG: 1200,
    costCny: 2800,
    capacityWh: 266,
    maxDischargeW: 7000,
    cells: 6,
    sizeCm: [15, 5.5, 5],
    tags: ['固态', '高倍率'],
    description: '同重量下放电能力更强，适合高功率动力组，但价格高。',
  },
  {
    id: 'battery-12s22',
    name: '12S 22Ah 智能电池',
    category: 'battery',
    massG: 4200,
    costCny: 3200,
    capacityWh: 976,
    maxDischargeW: 12000,
    cells: 12,
    sizeCm: [22, 9, 7],
    tags: ['高压', '重载'],
    description: '976Wh / 12kW 放电，重载八轴的续航基础。',
  },

  // ------------------------------ 航电 ------------------------------
  {
    id: 'av-basic',
    name: '基础航电套件',
    category: 'avionics',
    massG: 120,
    costCny: 500,
    powerW: 18,
    tags: ['飞控', '数传'],
    description: '单飞控 + 数传 + GPS，满足目视范围内的基础自主飞行。',
  },
  {
    id: 'av-redundant',
    name: '双冗余航电套件',
    category: 'avionics',
    massG: 260,
    costCny: 1500,
    powerW: 30,
    tags: ['冗余', '飞控'],
    description: '双飞控热备 + 双链路，适合作业型与重载平台。',
  },
  {
    id: 'av-lte',
    name: '长航程图传套件',
    category: 'avionics',
    massG: 220,
    costCny: 1200,
    powerW: 35,
    tags: ['4G/5G', '图传'],
    description: '公网链路 + 高清图传，适合超视距巡检与直播回传。',
  },
  {
    id: 'av-rtk',
    name: 'RTK 测绘套件',
    category: 'avionics',
    massG: 300,
    costCny: 2000,
    powerW: 28,
    tags: ['RTK', '测绘'],
    description: '厘米级定位，适合测绘、建模与精准投送。',
  },

  // ------------------------------ 任务载荷 ------------------------------
  {
    id: 'payload-cargo2',
    name: '微型货舱 2kg',
    category: 'payload',
    massG: 250,
    costCny: 200,
    sizeCm: [18, 16, 12],
    tags: ['配送', '轻量'],
    description: '轻量四轴的入门货舱，适合文件、药品等小件。',
  },
  {
    id: 'payload-cargo5',
    name: '标准货舱 5kg',
    category: 'payload',
    massG: 400,
    costCny: 300,
    sizeCm: [24, 20, 16],
    tags: ['配送'],
    description: '带锁钩的 5kg 货舱，适配中型六轴。',
  },
  {
    id: 'payload-cargo15',
    name: '重载货舱 15kg',
    category: 'payload',
    massG: 900,
    costCny: 700,
    sizeCm: [34, 26, 22],
    tags: ['配送', '重载'],
    description: '双仓门 + 重心自适应，需要六轴以上平台。',
  },
  {
    id: 'payload-camera',
    name: '三轴云台相机',
    category: 'payload',
    massG: 200,
    costCny: 800,
    powerW: 12,
    sizeCm: [12, 12, 14],
    shape: 'dome',
    tags: ['巡检', '取证'],
    description: '三轴增稳 + 4K 变焦，巡检与取证的基本盘。',
  },
  {
    id: 'payload-spray',
    name: '喷洒药箱 10L',
    category: 'payload',
    massG: 1200,
    costCny: 1200,
    powerW: 40,
    sizeCm: [30, 30, 24],
    shape: 'tank',
    tags: ['植保', '喷洒'],
    description: '10L 药箱 + 压力泵，需要防水与下洗气流设计。',
  },
  {
    id: 'payload-flame',
    name: '喷火清障模块',
    category: 'payload',
    massG: 800,
    costCny: 2600,
    powerW: 25,
    peakPowerW: 400,
    sizeCm: [18, 16, 26],
    shape: 'nozzle',
    tags: ['喷火', '清障', '高危'],
    description: '燃料罐 + 定向喷嘴 + 电子点火，用于清除线路异物；属于高危功能，必须做隔热、灭火与资质审查。',
  },
  {
    id: 'payload-light',
    name: '探照灯',
    category: 'payload',
    massG: 250,
    costCny: 350,
    powerW: 60,
    sizeCm: [10, 10, 8],
    tags: ['照明', '搜救'],
    description: '高亮 LED + 云台联动，夜间搜救与巡检补光。',
  },
  {
    id: 'payload-speaker',
    name: '喊话器',
    category: 'payload',
    massG: 300,
    costCny: 500,
    powerW: 25,
    sizeCm: [12, 12, 10],
    shape: 'canister',
    tags: ['喊话', '疏导'],
    description: '定向喊话 + 录音播放，用于应急疏导与宣传。',
  },

  // ------------------------------ 安全模块 ------------------------------
  {
    id: 'safety-parachute',
    name: '整机降落伞',
    category: 'safety',
    massG: 350,
    costCny: 900,
    sizeCm: [10, 10, 12],
    shape: 'canister',
    tags: ['迫降', '安全'],
    description: '开伞高度约 30m，把失控坠落变成可控降落。',
  },
  {
    id: 'safety-radar',
    name: '全向避障雷达',
    category: 'safety',
    massG: 180,
    costCny: 700,
    powerW: 8,
    sizeCm: [8, 8, 6],
    shape: 'dome',
    tags: ['避障', '感知'],
    description: '毫米波全向感知，楼宇间飞行与夜间作业必备。',
  },
  {
    id: 'safety-beacon',
    name: '应急定位信标',
    category: 'safety',
    massG: 80,
    costCny: 300,
    powerW: 1,
    sizeCm: [6, 6, 6],
    tags: ['定位', '求救'],
    description: '独立供电的北斗信标，坠机后仍可上报位置。',
  },
]

/** 默认选型：轻量配送（任何用户第一次进来都有一台完整的机器） */
export function defaultSelection(): WorkshopSelection {
  return cloneSelection(WORKSHOP_PRESETS[0].selection)
}

export function cloneSelection(selection: WorkshopSelection): WorkshopSelection {
  return {
    ...selection,
    payloadIds: [...selection.payloadIds],
    safetyIds: [...selection.safetyIds],
  }
}

// ---------------------------------------------------------------------------
// 本地持久化：自定义部件与保存的方案
// ---------------------------------------------------------------------------

const CUSTOM_PARTS_KEY = 'sky-dispatch:workshop:custom-parts:v1'
const SAVED_BUILDS_KEY = 'sky-dispatch:workshop:builds:v1'

export interface SavedWorkshopBuild {
  id: string
  name: string
  savedAt: string
  selection: WorkshopSelection
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    // 本地数据可能被手改坏：解析失败就当没有，不让工坊打不开
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 隐私模式 / 配额满：只影响持久化，不影响当前页面使用
  }
}

/** 读取自定义部件（做最小字段校验，避免脏数据进计算） */
export function loadCustomParts(): WorkshopPart[] {
  const raw = readJson<WorkshopPart[]>(CUSTOM_PARTS_KEY, [])
  if (!Array.isArray(raw)) return []
  return raw.filter((part) => part && typeof part.id === 'string' && WORKSHOP_CATEGORIES.some((c) => c.key === part.category))
}

export function persistCustomParts(parts: WorkshopPart[]): void {
  writeJson(CUSTOM_PARTS_KEY, parts)
}

export function loadSavedBuilds(): SavedWorkshopBuild[] {
  const raw = readJson<SavedWorkshopBuild[]>(SAVED_BUILDS_KEY, [])
  if (!Array.isArray(raw)) return []
  return raw.filter((build) => build && typeof build.id === 'string' && build.selection)
}

export function persistSavedBuilds(builds: SavedWorkshopBuild[]): void {
  writeJson(SAVED_BUILDS_KEY, builds)
}
