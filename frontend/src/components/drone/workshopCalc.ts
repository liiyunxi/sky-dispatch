/**
 * 无人机制造工坊的性能计算与优化建议。
 *
 * <p><b>算的是什么</b>：把选型折算成四个工程上真正会卡人的量 ——
 * 推重比（飞不飞得起来）、桨盘载荷（抗风与效率）、电池放电（喂不喂得饱电机）、
 * 续航/航程（能飞多远）。载重能力取"机架额定"与"拉力允许"的较小值，
 * 而不是让用户自己拍脑袋。
 *
 * <p><b>为什么建议要"重算一遍"而不是写死文案</b>：只写"建议换大电机"没有说服力；
 * 这里对每个候选件实际替换后重新计算，给出"载重 +2.3kg / 续航 -4min"的量化结果，
 * 用户才知道这笔交易值不值。
 *
 * <p>纯函数、无副作用：同样的选型永远得到同样的结果，方便测试与回归。
 */

import {
  WORKSHOP_PARTS,
  type WorkshopPart,
  type WorkshopSelection,
} from './workshopParts'

/** 计算结果：既给指标卡，也给评估页的风险判定 */
export interface WorkshopMetrics {
  arms: number
  /** 空机重量（含结构、动力、电池、航电、安全模块与线束余量，g） */
  emptyMassG: number
  /** 任务载荷重量（g） */
  payloadMassG: number
  /** 起飞重量（g） */
  takeoffMassG: number
  /** 当前挂载（kg） */
  payloadKg: number
  /** 可承载上限（kg）：机架额定与拉力允许取小 */
  payloadCapacityKg: number
  /** 机架额定载重（kg） */
  frameLimitKg: number
  /** 全机满油拉力（g） */
  totalThrustG: number
  /** 推重比 */
  twr: number
  /** 悬停功率（W，含航电与载荷待机） */
  hoverPowerW: number
  /** 峰值功率（W） */
  peakPowerW: number
  /** 电池放电占用（%）：悬停功率 / 最大放电功率 */
  batteryLoadPct: number
  /** 续航（min） */
  enduranceMin: number
  /** 航程（km） */
  rangeKm: number
  /** 机架建议巡航速度（m/s） */
  cruiseMps: number
  /** 桨盘载荷（g/cm²） */
  discLoading: number
  /** 整机成本（元） */
  costCny: number
  /** 安全评分（0–100） */
  safetyScore: number
  /** 是否存在阻断性问题（推重比不足、放电不足、超载） */
  usable: boolean
}

export type WorkshopIssueLevel = 'error' | 'warn' | 'info'

export interface WorkshopIssue {
  level: WorkshopIssueLevel
  title: string
  detail: string
}

export interface WorkshopSuggestion {
  title: string
  detail: string
  /** 建议替换成的部件（点"应用"时用）；纯提醒类建议为空 */
  applyPartId?: string
  applyCategory?: WorkshopPart['category']
}

export interface WorkshopEvaluation {
  metrics: WorkshopMetrics
  issues: WorkshopIssue[]
  suggestions: WorkshopSuggestion[]
}

/** 把内置件与自定义件合并成 id → 部件 的索引 */
export function indexParts(customParts: WorkshopPart[]): Map<string, WorkshopPart> {
  const map = new Map<string, WorkshopPart>()
  for (const part of [...WORKSHOP_PARTS, ...customParts]) map.set(part.id, part)
  return map
}

function findPart(
  map: Map<string, WorkshopPart>,
  id: string,
  fallbackId: string,
): WorkshopPart {
  return map.get(id) ?? map.get(fallbackId) ?? WORKSHOP_PARTS[0]
}

/** 不用可选值：计算里这些量必须存在，缺失时兜底成 0 更安全 */
function num(value: number | undefined): number {
  return Number.isFinite(value) ? (value as number) : 0
}

/**
 * 只算指标（不含建议）。优化建议会用它反复试算候选件，所以必须保持纯函数、无递归。
 */
function computeMetrics(
  selection: WorkshopSelection,
  partsById: Map<string, WorkshopPart>,
): WorkshopMetrics {
  const frame = findPart(partsById, selection.frameId, 'frame-x4')
  const motor = findPart(partsById, selection.motorId, 'motor-2212')
  const prop = findPart(partsById, selection.propId, 'prop-9')
  const battery = findPart(partsById, selection.batteryId, 'battery-6s8')
  const avionics = findPart(partsById, selection.avionicsId, 'av-basic')
  const payloads = selection.payloadIds
    .map((id) => partsById.get(id))
    .filter((part): part is WorkshopPart => Boolean(part))
  const safety = selection.safetyIds
    .map((id) => partsById.get(id))
    .filter((part): part is WorkshopPart => Boolean(part))

  const arms = Math.max(1, num(frame.arms) || 4)
  const motorMass = num(motor.massG) * arms
  const propMass = num(prop.massG) * arms
  // 线束 / 紧固件 / 胶剂：按结构与动力重量的 6% 估算，避免"算出来比实机轻"的假精确
  const wiringMassG = Math.round((num(frame.massG) + motorMass + propMass) * 0.06)
  const payloadMassG = payloads.reduce((sum, part) => sum + num(part.massG), 0)
  const safetyMassG = safety.reduce((sum, part) => sum + num(part.massG), 0)
  const emptyMassG =
    num(frame.massG) +
    motorMass +
    propMass +
    num(battery.massG) +
    num(avionics.massG) +
    safetyMassG +
    wiringMassG
  const takeoffMassG = emptyMassG + payloadMassG

  const totalThrustG = num(motor.thrustG) * (num(prop.efficiency) || 1) * arms
  const twr = takeoffMassG > 0 ? totalThrustG / takeoffMassG : 0

  const motorBudgetW = num(motor.powerW) * arms
  // 效率 = 每瓦能换多少克拉力；悬停功率 = 起飞重量 ÷ 效率
  const efficiencyGPerW = motorBudgetW > 0 ? totalThrustG / motorBudgetW : 0
  const payloadIdleW = payloads.reduce((sum, part) => sum + num(part.powerW) * 0.35, 0)
  const payloadPeakW = payloads.reduce(
    (sum, part) => sum + Math.max(num(part.peakPowerW), num(part.powerW)),
    0,
  )
  const hoverPowerW =
    (efficiencyGPerW > 0 ? takeoffMassG / efficiencyGPerW : 0) + num(avionics.powerW) + payloadIdleW
  const peakPowerW =
    num(motor.peakPowerW) * arms + num(avionics.powerW) + payloadPeakW + payloadIdleW
  const batteryLoadPct =
    num(battery.maxDischargeW) > 0 ? (hoverPowerW / num(battery.maxDischargeW)) * 100 : 100

  const usableWh = num(battery.capacityWh) * 0.8 // 留 20% 余量，不把电芯榨干
  const enduranceMin = hoverPowerW > 0 ? (usableWh / hoverPowerW) * 60 : 0
  const cruiseMps = num(frame.cruiseMps) || 15
  const rangeKm = cruiseMps * (enduranceMin / 60)

  const frameLimitKg = num(frame.maxPayloadKg)
  // 推重比 1.6 是"还能做机动"的下限；再低就只能勉强离地
  const thrustLimitedKg = Math.max(0, (totalThrustG / 1.6 - emptyMassG) / 1000)
  const payloadCapacityKg = Math.max(0, Math.min(frameLimitKg, thrustLimitedKg))

  const propRadiusCm = (num(prop.diameterCm) || 25) / 2
  const discAreaCm2 = arms * Math.PI * propRadiusCm * propRadiusCm
  const discLoading = discAreaCm2 > 0 ? takeoffMassG / discAreaCm2 : 0

  const costCny =
    num(frame.costCny) +
    num(motor.costCny) * arms +
    num(prop.costCny) * arms +
    num(battery.costCny) +
    num(avionics.costCny) +
    payloads.reduce((sum, part) => sum + num(part.costCny), 0) +
    safety.reduce((sum, part) => sum + num(part.costCny), 0)

  // 安全评分：结构冗余（多轴）+ 安全模块加分，高危载荷重扣
  let safetyScore = 55
  if (arms >= 6) safetyScore += 6
  if (safety.some((part) => part.id === 'safety-parachute' || part.tags.includes('迫降'))) safetyScore += 15
  if (safety.some((part) => part.id === 'safety-radar' || part.tags.includes('避障'))) safetyScore += 10
  if (safety.some((part) => part.id === 'safety-beacon' || part.tags.includes('定位'))) safetyScore += 5
  if (avionics.id === 'av-redundant' || avionics.tags.includes('冗余')) safetyScore += 5
  if (payloads.some((part) => part.tags.includes('高危'))) safetyScore -= 30
  if (payloads.some((part) => part.tags.includes('喷洒'))) safetyScore -= 8
  if (payloads.length > 2) safetyScore -= 5
  if (discLoading > 14) safetyScore -= 5
  safetyScore = Math.max(0, Math.min(100, safetyScore))

  const usable = twr >= 1.25 && batteryLoadPct <= 95 && payloadMassG / 1000 <= payloadCapacityKg + 0.05

  return {
    arms,
    emptyMassG,
    payloadMassG,
    takeoffMassG,
    payloadKg: payloadMassG / 1000,
    payloadCapacityKg,
    frameLimitKg,
    totalThrustG,
    twr,
    hoverPowerW,
    peakPowerW,
    batteryLoadPct,
    enduranceMin,
    rangeKm,
    cruiseMps,
    discLoading,
    costCny,
    safetyScore,
    usable,
  }
}

/** 依据指标生成风险清单（阻断 / 警告 / 提示） */
function buildIssues(
  metrics: WorkshopMetrics,
  partsById: Map<string, WorkshopPart>,
  selection: WorkshopSelection,
): WorkshopIssue[] {
  const issues: WorkshopIssue[] = []
  const payloads = selection.payloadIds
    .map((id) => partsById.get(id))
    .filter((part): part is WorkshopPart => Boolean(part))
  const safety = selection.safetyIds
    .map((id) => partsById.get(id))
    .filter((part): part is WorkshopPart => Boolean(part))

  if (metrics.twr < 1.25) {
    issues.push({
      level: 'error',
      title: '推重比不足，无法安全起飞',
      detail: `当前推重比 ${metrics.twr.toFixed(2)}，低于 1.25 的离地底线。换更大拉力电机或更大桨。`,
    })
  } else if (metrics.twr < 1.6) {
    issues.push({
      level: 'warn',
      title: '推重比偏低，机动余量不足',
      detail: `推重比 ${metrics.twr.toFixed(2)}。抗风与爬升会吃紧，建议提升到 1.6 以上。`,
    })
  }

  if (metrics.payloadKg > metrics.payloadCapacityKg + 0.05) {
    issues.push({
      level: 'error',
      title: '当前载荷超过可承载上限',
      detail: `挂载 ${metrics.payloadKg.toFixed(1)}kg，可承载 ${metrics.payloadCapacityKg.toFixed(1)}kg。减载或升级机架 / 动力。`,
    })
  }

  if (metrics.batteryLoadPct > 95) {
    issues.push({
      level: 'error',
      title: '电池放电能力不足',
      detail: `悬停就要占用 ${metrics.batteryLoadPct.toFixed(0)}% 的放电功率，起飞与抗风会触发掉压。换高倍率电池。`,
    })
  } else if (metrics.batteryLoadPct > 75) {
    issues.push({
      level: 'warn',
      title: '电池长期高负荷放电',
      detail: `悬停占用放电能力 ${metrics.batteryLoadPct.toFixed(0)}%，电池发热与衰减会加快。`,
    })
  }

  const battery = partsById.get(selection.batteryId)
  if (battery && num(battery.maxDischargeW) > 0 && metrics.peakPowerW > num(battery.maxDischargeW)) {
    issues.push({
      level: 'warn',
      title: '峰值功率超过电池放电上限',
      detail: `电机峰值 + 载荷峰值约 ${metrics.peakPowerW.toFixed(0)}W，电池只能给 ${num(battery.maxDischargeW).toFixed(0)}W。急加速或喷火点火时会掉压。`,
    })
  }

  if (metrics.enduranceMin > 0 && metrics.enduranceMin < 10) {
    issues.push({
      level: 'error',
      title: '续航过低',
      detail: `估算续航 ${metrics.enduranceMin.toFixed(0)} 分钟，扣除起降与悬停等待后不具备作业价值。`,
    })
  } else if (metrics.enduranceMin < 18) {
    issues.push({
      level: 'warn',
      title: '续航偏短',
      detail: `估算续航 ${metrics.enduranceMin.toFixed(0)} 分钟。可换更大容量电池，或降低自重。`,
    })
  }

  if (metrics.discLoading > 14) {
    issues.push({
      level: 'warn',
      title: '桨盘载荷偏高，抗风与效率变差',
      detail: `桨盘载荷 ${metrics.discLoading.toFixed(1)} g/cm²。增大桨径或增加轴数能降低载荷。`,
    })
  }

  if (payloads.some((part) => part.tags.includes('高危'))) {
    issues.push({
      level: 'warn',
      title: '搭载高危功能模块（喷火）',
      detail: '喷火属于高危作业：需要消防资质、空域审批、隔热与独立灭火设计；试飞必须在空旷场地并有安全员。',
    })
  }

  if (payloads.some((part) => part.tags.includes('喷洒'))) {
    issues.push({
      level: 'info',
      title: '喷洒模块需要防水与下洗气流设计',
      detail: '药液腐蚀电机与接插件，机体需做三防处理；喷幅与飞行高度要在真机标定。',
    })
  }

  if (!safety.some((part) => part.tags.includes('迫降')) && metrics.takeoffMassG > 10000) {
    issues.push({
      level: 'warn',
      title: '整机超过 10kg 却未配降落伞',
      detail: '重载平台一旦失控，坠落动能足以造成严重后果；建议加装整机降落伞。',
    })
  }

  if (selectionPartIdsHasCustom(selection, partsById)) {
    issues.push({
      level: 'info',
      title: '方案包含自定义部件',
      detail: '自定义件的重量与功率来自手工填写；试飞前请做静力、振动与跌落测试，并复核重心。',
    })
  }

  return issues
}

/** 选型里是否含自定义件（自定义件的参数是手填的，需要额外提醒） */
function selectionPartIdsHasCustom(
  selection: WorkshopSelection,
  partsById: Map<string, WorkshopPart>,
): boolean {
  const ids = [
    selection.frameId,
    selection.motorId,
    selection.propId,
    selection.batteryId,
    selection.avionicsId,
    ...selection.payloadIds,
    ...selection.safetyIds,
  ]
  return ids.some((id) => partsById.get(id)?.custom)
}

/**
 * 生成优化建议：对每个"可替换"类别试算候选件，按收益打分取前 3。
 *
 * <p>收益不是拍脑袋的权重：载重按 4 分/kg、续航 0.6 分/min、成本每 1000 元扣 1 分。
 * 这样"多花 1600 元换 2kg 载重"和"少花 700 元少 3 分钟续航"能被放在同一把尺子上比较。
 */
function buildSuggestions(
  selection: WorkshopSelection,
  partsById: Map<string, WorkshopPart>,
  base: WorkshopMetrics,
): WorkshopSuggestion[] {
  const candidates: Array<{ score: number; suggestion: WorkshopSuggestion }> = []
  const categories: Array<{
    key: 'motor' | 'prop' | 'battery' | 'frame' | 'avionics'
    field: keyof Pick<WorkshopSelection, 'motorId' | 'propId' | 'batteryId' | 'frameId' | 'avionicsId'>
    label: string
  }> = [
    { key: 'motor', field: 'motorId', label: '电机' },
    { key: 'prop', field: 'propId', label: '桨叶' },
    { key: 'battery', field: 'batteryId', label: '电池' },
    { key: 'frame', field: 'frameId', label: '机架' },
    { key: 'avionics', field: 'avionicsId', label: '航电' },
  ]

  for (const category of categories) {
    const alternatives = [...partsById.values()].filter(
      (part) => part.category === category.key && part.id !== selection[category.field],
    )
    for (const part of alternatives) {
      const nextSelection: WorkshopSelection = { ...selection, [category.field]: part.id }
      const next = computeMetrics(nextSelection, partsById)
      const deltaPayload = next.payloadCapacityKg - base.payloadCapacityKg
      const deltaEndurance = next.enduranceMin - base.enduranceMin
      const deltaCost = next.costCny - base.costCny
      const score = deltaPayload * 4 + deltaEndurance * 0.6 - deltaCost / 1000
      if (score < 0.8) continue
      if (Math.abs(deltaPayload) < 0.2 && Math.abs(deltaEndurance) < 2) continue

      const gains: string[] = []
      if (Math.abs(deltaPayload) >= 0.2) {
        gains.push(`载重 ${deltaPayload > 0 ? '+' : ''}${deltaPayload.toFixed(1)}kg`)
      }
      if (Math.abs(deltaEndurance) >= 2) {
        gains.push(`续航 ${deltaEndurance > 0 ? '+' : ''}${deltaEndurance.toFixed(0)}min`)
      }
      if (Math.abs(deltaCost) >= 100) {
        gains.push(`成本 ${deltaCost > 0 ? '+' : ''}${Math.round(deltaCost)} 元`)
      }
      candidates.push({
        score,
        suggestion: {
          title: `换 ${category.label}：${part.name}`,
          detail: `${gains.join(' / ')}。${part.description}`,
          applyPartId: part.id,
          applyCategory: part.category,
        },
      })
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  const suggestions = candidates.slice(0, 3).map((item) => item.suggestion)

  if (suggestions.length === 0) {
    suggestions.push({
      title: '性能上已无更优的换件组合',
      detail: '推重比、放电与续航都没有明显短板；安全风险请以上方检查项为准，下一步可在真机上做悬停功耗标定再微调。',
    })
  }
  return suggestions
}

/**
 * 计算整机评估。
 *
 * @param selection 当前选型
 * @param customParts 用户自定义部件（会与内置件合并）
 */
export function evaluateWorkshop(
  selection: WorkshopSelection,
  customParts: WorkshopPart[],
): WorkshopEvaluation {
  const partsById = indexParts(customParts)
  const metrics = computeMetrics(selection, partsById)
  const issues = buildIssues(metrics, partsById, selection)
  const suggestions = buildSuggestions(selection, partsById, metrics)
  return { metrics, issues, suggestions }
}

/** 供页面做进度条/阈值着色用 */
export function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}
