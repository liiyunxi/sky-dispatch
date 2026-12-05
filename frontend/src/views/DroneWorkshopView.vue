<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { message } from 'ant-design-vue'
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  DeleteOutlined,
  InfoCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  RocketOutlined,
  SaveOutlined,
  WarningOutlined,
} from '@ant-design/icons-vue'
import {
  WORKSHOP_CATEGORIES,
  WORKSHOP_PARTS,
  WORKSHOP_PRESETS,
  categoryMeta,
  cloneSelection,
  defaultSelection,
  loadCustomParts,
  loadSavedBuilds,
  persistCustomParts,
  persistSavedBuilds,
  type SavedWorkshopBuild,
  type WorkshopCategory,
  type WorkshopPart,
  type WorkshopPreset,
  type WorkshopSelection,
  type WorkshopShape,
} from '@/components/drone/workshopParts'
import { clampPercent, evaluateWorkshop } from '@/components/drone/workshopCalc'
import {
  buildWorkshopDrone,
  disposeWorkshopDrone,
  type WorkshopDroneModel,
  type WorkshopModuleVisual,
} from '@/components/drone/workshopModel'

/**
 * 无人机制造工坊。
 *
 * <p><b>这一页解决什么问题</b>：机队页回答"在册机型长什么样"，这一页回答
 * "如果让我自己攒一台，能飞多重的货、飞多久、要花多少钱"。所以它不是展示页，
 * 而是一个**选型 → 实时计算 → 看到后果**的闭环：
 * 每次点选部件，右侧的三维预览与下方的推重比/载重/续航会一起变化。
 *
 * <p><b>为什么允许自定义部件</b>：需求不会只限于预设清单（比如喷火清障）。
 * 自定义件按同一套字段接入计算与三维预览，用户可以给自己的功能模块命名、
 * 填重量/功率/尺寸，然后立刻看到它对整机的影响。
 *
 * <p><b>性能</b>：三维场景只常驻一台飞机（约 100 个网格），换选型时只重建机体，
 * 不重建 renderer / 场景 / 动画循环；离开页面全部释放。
 */

type SingleField = 'frameId' | 'motorId' | 'propId' | 'batteryId' | 'avionicsId'

const CATEGORY_FIELD: Partial<Record<WorkshopCategory, SingleField>> = {
  frame: 'frameId',
  motor: 'motorId',
  prop: 'propId',
  battery: 'batteryId',
  avionics: 'avionicsId',
}

/** 五个制作步骤：前四步选件，最后一步评估与试飞 */
const STEPS = ['结构', '动力', '航电', '载荷', '评估'] as const
const STEP_CATEGORIES: WorkshopCategory[][] = [
  ['frame'],
  ['motor', 'prop', 'battery'],
  ['avionics'],
  ['payload', 'safety'],
  [],
]

const activeStep = ref(0)
const customParts = ref<WorkshopPart[]>(loadCustomParts())
const savedBuilds = ref<SavedWorkshopBuild[]>(loadSavedBuilds())
const selection = ref<WorkshopSelection>(defaultSelection())

const allParts = computed<WorkshopPart[]>(() => [...WORKSHOP_PARTS, ...customParts.value])
const partsById = computed(() => {
  const map = new Map<string, WorkshopPart>()
  for (const part of allParts.value) map.set(part.id, part)
  return map
})
const evaluation = computed(() => evaluateWorkshop(selection.value, customParts.value))
const metrics = computed(() => evaluation.value.metrics)
const issues = computed(() => evaluation.value.issues)
const suggestions = computed(() => evaluation.value.suggestions)
const errors = computed(() => issues.value.filter((issue) => issue.level === 'error'))
const warnings = computed(() => issues.value.filter((issue) => issue.level === 'warn'))

const selectedFrame = computed(() => partsById.value.get(selection.value.frameId))
const selectedProp = computed(() => partsById.value.get(selection.value.propId))
const selectedBattery = computed(() => partsById.value.get(selection.value.batteryId))
const payloadParts = computed(() =>
  selection.value.payloadIds
    .map((id) => partsById.value.get(id))
    .filter((part): part is WorkshopPart => Boolean(part)),
)
const safetyParts = computed(() =>
  selection.value.safetyIds
    .map((id) => partsById.value.get(id))
    .filter((part): part is WorkshopPart => Boolean(part)),
)

/** 每个步骤下要展示的部件组 */
const stepGroups = computed(() =>
  (STEP_CATEGORIES[activeStep.value] ?? []).map((key) => categoryMeta(key)),
)

function partsOf(category: WorkshopCategory): WorkshopPart[] {
  return allParts.value.filter((part) => part.category === category)
}

function isSelected(category: WorkshopCategory, id: string): boolean {
  if (category === 'payload') return selection.value.payloadIds.includes(id)
  if (category === 'safety') return selection.value.safetyIds.includes(id)
  const field = CATEGORY_FIELD[category]
  return field ? selection.value[field] === id : false
}

function pickPart(category: WorkshopCategory, id: string): void {
  if (category === 'payload' || category === 'safety') {
    const key = category === 'payload' ? 'payloadIds' : 'safetyIds'
    const list = selection.value[key]
    const limit = category === 'payload' ? 4 : 3
    if (list.includes(id)) {
      selection.value[key] = list.filter((item) => item !== id)
      return
    }
    if (list.length >= limit) {
      message.warning(`${category === 'payload' ? '机腹挂点' : '机顶挂点'}最多 ${limit} 个模块`)
      return
    }
    selection.value[key] = [...list, id]
    return
  }
  const field = CATEGORY_FIELD[category]
  if (!field) return
  selection.value[field] = id
}

/** 部件卡片上的规格摘要：只显示这个类别真正重要的两三行 */
function specsOf(part: WorkshopPart): string[] {
  const specs = [`${part.massG} g`]
  if (part.arms) specs.push(`${part.arms} 轴`)
  if (part.maxPayloadKg != null) specs.push(`载重 ${part.maxPayloadKg} kg`)
  if (part.thrustG) specs.push(`拉力 ${part.thrustG} g`)
  if (part.diameterCm) specs.push(`桨径 ${part.diameterCm} cm`)
  if (part.capacityWh) specs.push(`${part.capacityWh} Wh`)
  if (part.maxDischargeW) specs.push(`放电 ${(part.maxDischargeW / 1000).toFixed(1)} kW`)
  if (part.powerW && part.category !== 'battery') specs.push(`${part.powerW} W`)
  specs.push(`${part.costCny} 元`)
  return specs
}

// ---------------------------------------------------------------------------
// 方案操作
// ---------------------------------------------------------------------------

function applyPreset(preset: WorkshopPreset): void {
  selection.value = cloneSelection(preset.selection)
  message.success(`已载入出厂方案：${preset.name}`)
}

function resetSelection(): void {
  selection.value = defaultSelection()
  message.info('已回到默认轻量配送方案')
}

function applySuggestion(partId?: string, category?: WorkshopCategory): void {
  if (!partId || !category) return
  pickPart(category, partId)
  const part = partsById.value.get(partId)
  message.success(`已换装：${part?.name ?? partId}`)
}

// ---------------------------------------------------------------------------
// 自定义部件
// ---------------------------------------------------------------------------

const customOpen = ref(false)
const customForm = reactive({
  name: '',
  category: 'payload' as WorkshopCategory,
  massG: 500,
  costCny: 500,
  tags: '自定义',
  color: '#f59e0b',
  description: '',
  arms: 4,
  podDistanceCm: 22.5,
  maxPayloadKg: 5,
  cruiseMps: 16,
  thrustG: 2200,
  powerW: 20,
  peakPowerW: 0,
  efficiency: 1,
  diameterCm: 30,
  capacityWh: 300,
  maxDischargeW: 5000,
  cells: 6,
  shape: 'box' as WorkshopShape,
  sizeW: 20,
  sizeL: 16,
  sizeH: 14,
})

const shapeOptions = [
  { value: 'box', label: '方形挂舱' },
  { value: 'nozzle', label: '喷嘴（喷火）' },
  { value: 'tank', label: '罐体（药箱/燃料）' },
  { value: 'dome', label: '球形（云台/雷达）' },
  { value: 'canister', label: '圆柱（降落伞/喊话）' },
]

function openCustomModal(): void {
  customForm.name = ''
  customForm.category = 'payload'
  customForm.massG = 500
  customForm.costCny = 500
  customForm.tags = '自定义'
  customForm.color = '#f59e0b'
  customForm.description = ''
  customForm.shape = 'box'
  customForm.sizeW = 20
  customForm.sizeL = 16
  customForm.sizeH = 14
  customOpen.value = true
}

/** 切类别时给一组合理默认值，用户少填几项 */
watch(
  () => customForm.category,
  (category) => {
    if (category === 'frame') {
      Object.assign(customForm, {
        arms: 4,
        podDistanceCm: 22.5,
        maxPayloadKg: 5,
        cruiseMps: 16,
        sizeW: 22,
        sizeL: 26,
        sizeH: 8,
        color: '#94a3b8',
      })
    } else if (category === 'motor') {
      Object.assign(customForm, { thrustG: 2200, powerW: 420, peakPowerW: 520, color: '#1677ff' })
    } else if (category === 'prop') {
      Object.assign(customForm, { efficiency: 1, diameterCm: 30, color: '#13c2c2' })
    } else if (category === 'battery') {
      Object.assign(customForm, {
        capacityWh: 300,
        maxDischargeW: 5000,
        cells: 6,
        sizeW: 14,
        sizeL: 5,
        sizeH: 4,
        color: '#52c41a',
      })
    } else if (category === 'payload') {
      Object.assign(customForm, { shape: 'box', sizeW: 20, sizeL: 16, sizeH: 14, color: '#f59e0b' })
    } else if (category === 'safety') {
      Object.assign(customForm, { shape: 'canister', sizeW: 10, sizeL: 10, sizeH: 12, color: '#dc2626' })
    }
  },
)

function saveCustomPart(): void {
  const name = customForm.name.trim()
  if (!name) {
    message.warning('请先给部件起个名字')
    return
  }
  if (!(customForm.massG > 0)) {
    message.warning('重量必须大于 0')
    return
  }
  const category = customForm.category
  const part: WorkshopPart = {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    category,
    massG: Math.round(customForm.massG),
    costCny: Math.max(0, Math.round(customForm.costCny)),
    custom: true,
    tags: customForm.tags
      .split(/[,，\s]+/)
      .map((tag) => tag.trim())
      .filter(Boolean),
    color: customForm.color,
    description: customForm.description.trim() || '用户自定义部件',
    sizeCm: [customForm.sizeW, customForm.sizeL, customForm.sizeH],
  }
  if (category === 'frame') {
    Object.assign(part, {
      arms: Math.max(3, Math.round(customForm.arms)),
      podDistanceCm: customForm.podDistanceCm,
      maxPayloadKg: customForm.maxPayloadKg,
      cruiseMps: customForm.cruiseMps,
    })
  } else if (category === 'motor') {
    Object.assign(part, {
      thrustG: customForm.thrustG,
      powerW: customForm.powerW,
      peakPowerW: Math.max(customForm.peakPowerW, customForm.powerW),
    })
  } else if (category === 'prop') {
    Object.assign(part, { efficiency: customForm.efficiency, diameterCm: customForm.diameterCm })
  } else if (category === 'battery') {
    Object.assign(part, {
      capacityWh: customForm.capacityWh,
      maxDischargeW: customForm.maxDischargeW,
      cells: customForm.cells,
    })
  } else {
    Object.assign(part, {
      powerW: customForm.powerW,
      peakPowerW: customForm.peakPowerW,
      shape: customForm.shape,
    })
  }

  customParts.value = [...customParts.value, part]
  persistCustomParts(customParts.value)
  // 新件直接装上：用户点"保存"就是想用它；挂点已满时只入库不自动装
  let mounted = true
  if (category === 'payload') {
    if (selection.value.payloadIds.length < 4) {
      selection.value.payloadIds = [...selection.value.payloadIds, part.id]
    } else {
      mounted = false
    }
  } else if (category === 'safety') {
    if (selection.value.safetyIds.length < 3) {
      selection.value.safetyIds = [...selection.value.safetyIds, part.id]
    } else {
      mounted = false
    }
  } else {
    const field = CATEGORY_FIELD[category]
    if (field) selection.value[field] = part.id
  }
  customOpen.value = false
  message.success(mounted ? `已创建并装上自定义部件：${name}` : `已创建自定义部件：${name}（挂点已满，未自动装上）`)
}

function deleteCustomPart(part: WorkshopPart): void {
  customParts.value = customParts.value.filter((item) => item.id !== part.id)
  selection.value.payloadIds = selection.value.payloadIds.filter((id) => id !== part.id)
  selection.value.safetyIds = selection.value.safetyIds.filter((id) => id !== part.id)
  const field = CATEGORY_FIELD[part.category]
  if (field && selection.value[field] === part.id) {
    const fallback = defaultSelection()
    selection.value[field] = fallback[field] as string
  }
  persistCustomParts(customParts.value)
  message.info(`已移除自定义部件：${part.name}`)
}

// ---------------------------------------------------------------------------
// 方案保存
// ---------------------------------------------------------------------------

const saveOpen = ref(false)
const buildName = ref('')

function openSaveModal(): void {
  buildName.value = `${selectedFrame.value?.name ?? '自定义整机'} · 方案 ${savedBuilds.value.length + 1}`
  saveOpen.value = true
}

function saveBuild(): void {
  const name = buildName.value.trim()
  if (!name) {
    message.warning('请填写方案名称')
    return
  }
  const build: SavedWorkshopBuild = {
    id: `build-${Date.now().toString(36)}`,
    name,
    savedAt: new Date().toISOString(),
    selection: cloneSelection(selection.value),
  }
  savedBuilds.value = [build, ...savedBuilds.value].slice(0, 12)
  persistSavedBuilds(savedBuilds.value)
  saveOpen.value = false
  message.success(`方案已保存：${name}`)
}

function loadBuild(build: SavedWorkshopBuild): void {
  const next = cloneSelection(build.selection)
  // 自定义件可能已被删除：载入时过滤掉失效 id，避免计算 fallback 到别的件而不自知
  const exists = (id: string): boolean => partsById.value.has(id)
  const pruned = {
    ...next,
    payloadIds: next.payloadIds.filter(exists),
    safetyIds: next.safetyIds.filter(exists),
  }
  const singleFields: SingleField[] = ['frameId', 'motorId', 'propId', 'batteryId', 'avionicsId']
  for (const field of singleFields) {
    if (!exists(next[field])) {
      pruned[field] = defaultSelection()[field]
    }
  }
  selection.value = pruned
  message.success(`已载入方案：${build.name}`)
}

function removeBuild(build: SavedWorkshopBuild): void {
  savedBuilds.value = savedBuilds.value.filter((item) => item.id !== build.id)
  persistSavedBuilds(savedBuilds.value)
}

// ---------------------------------------------------------------------------
// 三维预览
// ---------------------------------------------------------------------------

const stageRef = ref<HTMLElement | null>(null)
let renderer: THREE.WebGLRenderer | null = null
let scene: THREE.Scene | null = null
let camera: THREE.PerspectiveCamera | null = null
let controls: OrbitControls | null = null
let droneModel: WorkshopDroneModel | null = null
let platform: THREE.Group | null = null
let rafId = 0
let resizeObserver: ResizeObserver | null = null
const clock = new THREE.Clock()
let rotorPhase = 0
let ready = false
let fittedFrameId = ''

/** 试飞动画状态 */
const testFlight = ref(false)
let flightPhase = 0

/** 选型签名：只有影响三维外形的字段变化时才重建机体（电机/航电不改变外形） */
const modelSignature = computed(() => {
  const s = selection.value
  const customShape = customParts.value
    .map((part) => `${part.id}:${part.sizeCm?.join(',') ?? ''}:${part.color ?? ''}:${part.shape ?? ''}`)
    .join('|')
  return [s.frameId, s.propId, s.batteryId, s.payloadIds.join(','), s.safetyIds.join(','), customShape].join('#')
})

function moduleVisual(part: WorkshopPart, fallbackColor: string): WorkshopModuleVisual {
  const size = part.sizeCm ?? [18, 16, 12]
  return {
    id: part.id,
    name: part.name,
    color: part.color ?? fallbackColor,
    sizeM: [Math.max(0.04, size[0] / 100), Math.max(0.04, size[1] / 100), Math.max(0.04, size[2] / 100)],
    shape: part.shape,
    highRisk: part.tags.includes('高危') || part.shape === 'nozzle',
  }
}

function rebuildDroneModel(): void {
  disposeWorkshopDrone(droneModel)
  droneModel = null
  if (!scene) return

  const frame = selectedFrame.value
  const prop = selectedProp.value
  const battery = selectedBattery.value
  // 机架同时有 bodySizeCm（内置件）与 sizeCm（自定义件），两个都认
  const bodySizeCm = frame?.bodySizeCm ?? frame?.sizeCm ?? [22, 26, 8]
  const podDistanceCm = frame?.podDistanceCm ?? 22.5
  const propDiameterCm = prop?.diameterCm ?? 30
  const batterySizeCm = battery?.sizeCm ?? [14, 5, 4]

  droneModel = buildWorkshopDrone({
    arms: frame?.arms ?? 4,
    podDistanceM: podDistanceCm / 100,
    bodySizeM: [bodySizeCm[0] / 100, bodySizeCm[1] / 100, bodySizeCm[2] / 100],
    propRadiusM: propDiameterCm / 200,
    batterySizeM: [batterySizeCm[0] / 100, batterySizeCm[1] / 100, batterySizeCm[2] / 100],
    mainColor: 0x2b3038,
    accentColor: 0x38e8ff,
    payloads: payloadParts.value.map((part) => moduleVisual(part, '#d97706')),
    safety: safetyParts.value.map((part) => moduleVisual(part, '#dc2626')),
  })
  scene.add(droneModel.root)
  rebuildPlatform(podDistanceCm / 100 + propDiameterCm / 200)
  if (fittedFrameId !== (frame?.id ?? '')) {
    fittedFrameId = frame?.id ?? ''
    fitCamera(podDistanceCm / 100 + propDiameterCm / 200)
  }
}

/** 地面平台：让飞机有"落在试飞台"的参照，不悬在虚空里 */
function rebuildPlatform(span: number): void {
  if (!scene) return
  if (platform) {
    scene.remove(platform)
    platform.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return
      object.geometry.dispose()
      const material = object.material
      if (Array.isArray(material)) material.forEach((item) => item.dispose())
      else material.dispose()
    })
    platform = null
  }
  const radius = Math.max(0.45, span * 0.9)
  platform = new THREE.Group()
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, 0.012, 48),
    new THREE.MeshStandardMaterial({ color: 0x14324a, roughness: 0.65, metalness: 0.3 }),
  )
  pad.position.y = -0.006
  pad.receiveShadow = true
  platform.add(pad)
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.82, radius * 0.9, 48),
    new THREE.MeshBasicMaterial({ color: 0x38e8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.001
  platform.add(ring)
  scene.add(platform)
}

/** 相机取景：不同轴距的机器在画面里占的比例要接近 */
function fitCamera(span: number): void {
  if (!camera || !controls) return
  const distance = Math.max(1.1, span * 2.6)
  camera.position.set(distance * 0.62, distance * 0.52, distance * 0.72)
  controls.target.set(0, Math.max(0.16, span * 0.3), 0)
  controls.update()
}

function buildScene(): void {
  if (!stageRef.value) return
  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(42, 1, 0.05, 60)
  camera.position.set(1.4, 1.1, 1.6)

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setClearColor(0x000000, 0)
  stageRef.value.appendChild(renderer.domElement)

  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.minDistance = 0.6
  controls.maxDistance = 14
  controls.maxPolarAngle = Math.PI / 2 - 0.03
  controls.autoRotate = true
  controls.autoRotateSpeed = 0.55

  scene.add(new THREE.HemisphereLight(0xdfefff, 0x0b1a26, 1.05))
  const sun = new THREE.DirectionalLight(0xffffff, 2)
  sun.position.set(2.4, 3.2, 2.2)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.camera.left = -2
  sun.shadow.camera.right = 2
  sun.shadow.camera.top = 2
  sun.shadow.camera.bottom = -2
  scene.add(sun)
  const fill = new THREE.DirectionalLight(0x9fd8ff, 0.7)
  fill.position.set(-3, 1.6, -2.4)
  scene.add(fill)

  const grid = new THREE.GridHelper(14, 28, 0x1f4a63, 0x143245)
  grid.position.y = -0.012
  scene.add(grid)

  rebuildDroneModel()
  resize()
  resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(stageRef.value)
  ready = true
  tick()
}

function resize(): void {
  if (!stageRef.value || !renderer || !camera) return
  const width = stageRef.value.clientWidth
  const height = stageRef.value.clientHeight
  if (width === 0 || height === 0) return
  renderer.setSize(width, height)
  camera.aspect = width / height
  camera.updateProjectionMatrix()
}

function tick(): void {
  rafId = requestAnimationFrame(tick)
  const dt = Math.min(clock.getDelta(), 0.05)
  rotorPhase += dt * (testFlight.value ? 46 : 18)

  if (droneModel) {
    const now = performance.now() / 1000
    const bob = Math.sin(now * 1.7) * (testFlight.value ? 0.004 : 0.008)
    if (testFlight.value) {
      flightPhase += dt * 1.35
      const lift = Math.sin(Math.min(flightPhase, Math.PI)) * 0.55
      droneModel.root.position.y = lift + bob
      droneModel.body.rotation.z = Math.sin(flightPhase * 1.7) * 0.08
      droneModel.body.rotation.x = -Math.sin(flightPhase) * 0.05
      if (flightPhase >= Math.PI) {
        testFlight.value = false
        flightPhase = 0
        droneModel.root.position.y = 0
        droneModel.body.rotation.set(0, 0, 0)
        message.success(
          `试飞通过：起飞重量 ${(metrics.value.takeoffMassG / 1000).toFixed(1)}kg，推重比 ${metrics.value.twr.toFixed(2)}`,
        )
      }
    } else {
      droneModel.root.position.y = bob
      droneModel.body.rotation.set(0, 0, 0)
      flightPhase = 0
    }
    droneModel.rotors.forEach((rotor, index) => {
      rotor.rotation.y = rotorPhase * (index % 2 === 0 ? 1 : -1)
    })
    droneModel.rotorDiscs.forEach((disc) => {
      ;(disc.material as THREE.MeshBasicMaterial).opacity = testFlight.value ? 0.2 : 0.1
    })
  }

  controls?.update()
  if (renderer && scene && camera) renderer.render(scene, camera)
}

function startTestFlight(): void {
  if (testFlight.value) return
  if (!metrics.value.usable) {
    message.error(errors.value[0]?.title ?? '当前配置无法通过起飞检查')
    return
  }
  testFlight.value = true
  flightPhase = 0
  message.info('试飞中：爬升 → 悬停 → 降落')
}

watch(modelSignature, () => {
  if (ready) rebuildDroneModel()
})

onMounted(() => {
  buildScene()
  void nextTick(() => resize())
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  resizeObserver?.disconnect()
  resizeObserver = null
  controls?.dispose()
  disposeWorkshopDrone(droneModel)
  droneModel = null
  platform = null
  if (scene) {
    scene.traverse((object) => {
      if (
        object instanceof THREE.Mesh ||
        object instanceof THREE.Line ||
        object instanceof THREE.LineSegments
      ) {
        object.geometry.dispose()
        const material = object.material
        if (Array.isArray(material)) material.forEach((item) => item.dispose())
        else material.dispose()
      }
    })
  }
  renderer?.dispose()
  renderer?.domElement.remove()
  renderer = null
  scene = null
  camera = null
  controls = null
})
</script>

<template>
  <section class="workshop-page">
    <header class="workshop-head">
      <div class="workshop-title">
        <span class="workshop-kicker">DRONE FOUNDRY / BUILD YOUR OWN</span>
        <h1>无人机制造工坊</h1>
        <p>
          从机架、动力到任务载荷自由选型：每改一个部件，三维预览与推重比、载重、续航会同步重算。
          预设件不够用？自己定义功能模块（喷火、喊话、气体检测……），填完参数就能装上试飞。
        </p>
      </div>
      <div class="workshop-actions">
        <a-button @click="resetSelection">
          <template #icon><ReloadOutlined /></template>
          重置
        </a-button>
        <a-button @click="openCustomModal">
          <template #icon><PlusOutlined /></template>
          自定义部件
        </a-button>
        <a-button type="primary" @click="openSaveModal">
          <template #icon><SaveOutlined /></template>
          保存方案
        </a-button>
      </div>
    </header>

    <div class="workshop-grid">
      <!-- ------------------------------ 三维预览 ------------------------------ -->
      <a-card :bordered="false" class="preview-card">
        <div class="preview-stage">
          <div ref="stageRef" class="stage-canvas"></div>
          <div class="stage-hud">
            <span class="stage-name">{{ selectedFrame?.name ?? '未选机架' }}</span>
            <span class="stage-chip">{{ metrics.arms }} 轴 · {{ (metrics.takeoffMassG / 1000).toFixed(1) }} kg</span>
            <span v-if="errors.length" class="stage-chip danger">{{ errors.length }} 项阻断</span>
            <span v-else-if="warnings.length" class="stage-chip warn">{{ warnings.length }} 项提醒</span>
            <span v-else class="stage-chip ok">可试飞</span>
          </div>
          <div class="stage-hint">拖拽旋转 · 滚轮缩放</div>
          <div class="stage-actions">
            <a-button size="small" :disabled="testFlight" @click="startTestFlight">
              <template #icon><RocketOutlined /></template>
              {{ testFlight ? '试飞中…' : '试飞' }}
            </a-button>
          </div>
        </div>

        <div class="metric-strip">
          <div class="strip-item">
            <span>起飞重量</span>
            <strong>{{ (metrics.takeoffMassG / 1000).toFixed(1) }}<em>kg</em></strong>
          </div>
          <div class="strip-item">
            <span>可承载</span>
            <strong>{{ metrics.payloadCapacityKg.toFixed(1) }}<em>kg</em></strong>
          </div>
          <div class="strip-item">
            <span>推重比</span>
            <strong :class="metrics.twr < 1.25 ? 'bad' : metrics.twr < 1.6 ? 'warn' : 'good'">
              {{ metrics.twr.toFixed(2) }}
            </strong>
          </div>
          <div class="strip-item">
            <span>续航</span>
            <strong>{{ metrics.enduranceMin.toFixed(0) }}<em>min</em></strong>
          </div>
          <div class="strip-item">
            <span>成本</span>
            <strong>{{ metrics.costCny.toLocaleString() }}<em>元</em></strong>
          </div>
        </div>

        <div class="preset-row">
          <span class="preset-label">出厂方案</span>
          <a-tooltip v-for="preset in WORKSHOP_PRESETS" :key="preset.id" :title="preset.desc">
            <a-button size="small" @click="applyPreset(preset)">{{ preset.name }}</a-button>
          </a-tooltip>
        </div>

        <div v-if="payloadParts.length" class="mounted-row">
          <span class="mounted-label">当前挂载</span>
          <a-tag v-for="part in payloadParts" :key="part.id" color="orange">{{ part.name }}</a-tag>
          <a-tag v-for="part in safetyParts" :key="part.id" color="red">{{ part.name }}</a-tag>
        </div>
      </a-card>

      <!-- ------------------------------ 选型流程 ------------------------------ -->
      <a-card :bordered="false" class="builder-card">
        <a-steps :current="activeStep" size="small" class="build-steps" @change="activeStep = $event">
          <a-step v-for="(label, index) in STEPS" :key="label" :title="label" :description="index === 4 ? '核算与试飞' : '选择部件'" />
        </a-steps>

        <div v-if="activeStep < 4" class="part-groups">
          <div v-for="category in stepGroups" :key="category.key" class="part-group">
            <div class="group-head">
              <span class="group-dot" :style="{ background: category.color }" />
              <div class="group-text">
                <strong>{{ category.label }}</strong>
                <span>{{ category.hint }}</span>
              </div>
              <a-tag v-if="category.multiple" class="group-tag">
                {{ category.key === 'payload' ? payloadParts.length : safetyParts.length }} 个
              </a-tag>
            </div>

            <div class="part-list">
              <div
                v-for="part in partsOf(category.key)"
                :key="part.id"
                class="part-card"
                :class="{ active: isSelected(category.key, part.id), custom: part.custom }"
                role="button"
                tabindex="0"
                @click="pickPart(category.key, part.id)"
                @keydown.enter="pickPart(category.key, part.id)"
                @keydown.space.prevent="pickPart(category.key, part.id)"
              >
                <span class="part-radio" />
                <span class="part-body">
                  <span class="part-name">
                    {{ part.name }}
                    <a-tag v-if="part.custom" color="purple" class="part-custom-tag">自定义</a-tag>
                  </span>
                  <span class="part-specs">
                    <span v-for="spec in specsOf(part)" :key="spec">{{ spec }}</span>
                  </span>
                  <span class="part-tags">
                    <a-tag v-for="tag in part.tags" :key="tag">{{ tag }}</a-tag>
                  </span>
                </span>
                <a-popconfirm
                  v-if="part.custom"
                  title="删除这个自定义部件？"
                  ok-text="删除"
                  cancel-text="保留"
                  @confirm="deleteCustomPart(part)"
                >
                  <span class="part-del" @click.stop>
                    <DeleteOutlined />
                  </span>
                </a-popconfirm>
              </div>
            </div>
          </div>

          <div class="step-nav">
            <a-button v-if="activeStep > 0" @click="activeStep -= 1">上一步</a-button>
            <a-button type="primary" @click="activeStep += 1">
              {{ activeStep === 3 ? '查看评估' : '下一步' }}
            </a-button>
          </div>
        </div>

        <!-- ------------------------------ 评估 ------------------------------ -->
        <div v-else class="evaluate-panel">
          <div class="evaluate-grid">
            <div class="evaluate-item">
              <span>空机重量</span>
              <strong>{{ (metrics.emptyMassG / 1000).toFixed(2) }} kg</strong>
            </div>
            <div class="evaluate-item">
              <span>起飞重量</span>
              <strong>{{ (metrics.takeoffMassG / 1000).toFixed(2) }} kg</strong>
            </div>
            <div class="evaluate-item">
              <span>推重比</span>
              <strong :class="metrics.twr < 1.25 ? 'bad' : metrics.twr < 1.6 ? 'warn' : 'good'">
                {{ metrics.twr.toFixed(2) }}
              </strong>
            </div>
            <div class="evaluate-item">
              <span>桨盘载荷</span>
              <strong>{{ metrics.discLoading.toFixed(1) }} g/cm²</strong>
            </div>
            <div class="evaluate-item">
              <span>悬停功率</span>
              <strong>{{ metrics.hoverPowerW.toFixed(0) }} W</strong>
            </div>
            <div class="evaluate-item">
              <span>电池负荷</span>
              <strong :class="metrics.batteryLoadPct > 95 ? 'bad' : metrics.batteryLoadPct > 75 ? 'warn' : 'good'">
                {{ metrics.batteryLoadPct.toFixed(0) }}%
              </strong>
            </div>
            <div class="evaluate-item">
              <span>航程</span>
              <strong>{{ metrics.rangeKm.toFixed(0) }} km</strong>
            </div>
            <div class="evaluate-item">
              <span>安全评分</span>
              <strong :class="metrics.safetyScore < 50 ? 'bad' : metrics.safetyScore < 70 ? 'warn' : 'good'">
                {{ metrics.safetyScore }}
              </strong>
            </div>
          </div>

          <div class="evaluate-bars">
            <div class="bar-row">
              <span>推重比</span>
              <a-progress
                :percent="clampPercent((metrics.twr / 2.2) * 100)"
                size="small"
                :show-info="false"
                :stroke-color="metrics.twr < 1.25 ? '#ff4d4f' : metrics.twr < 1.6 ? '#faad14' : '#52c41a'"
              />
              <em>{{ metrics.twr.toFixed(2) }}</em>
            </div>
            <div class="bar-row">
              <span>电池放电</span>
              <a-progress
                :percent="clampPercent(metrics.batteryLoadPct)"
                size="small"
                :show-info="false"
                :stroke-color="metrics.batteryLoadPct > 95 ? '#ff4d4f' : metrics.batteryLoadPct > 75 ? '#faad14' : '#52c41a'"
              />
              <em>{{ metrics.batteryLoadPct.toFixed(0) }}%</em>
            </div>
            <div class="bar-row">
              <span>安全评分</span>
              <a-progress
                :percent="metrics.safetyScore"
                size="small"
                :show-info="false"
                :stroke-color="metrics.safetyScore < 50 ? '#ff4d4f' : metrics.safetyScore < 70 ? '#faad14' : '#52c41a'"
              />
              <em>{{ metrics.safetyScore }}</em>
            </div>
          </div>

          <div v-if="issues.length" class="issue-list">
            <div v-for="issue in issues" :key="issue.title" class="issue-row" :class="issue.level">
              <CloseCircleOutlined v-if="issue.level === 'error'" />
              <WarningOutlined v-else-if="issue.level === 'warn'" />
              <InfoCircleOutlined v-else />
              <div>
                <strong>{{ issue.title }}</strong>
                <p>{{ issue.detail }}</p>
              </div>
            </div>
          </div>
          <div v-else class="issue-row ok">
            <CheckCircleOutlined />
            <div>
              <strong>所有检查项通过</strong>
              <p>推重比、放电与载重都在安全范围内，可以进入试飞。</p>
            </div>
          </div>

          <div class="suggestion-list">
            <div class="suggestion-head">
              <strong>优化建议</strong>
              <span>替换候选件后重新计算，收益按载重 / 续航 / 成本综合排序</span>
            </div>
            <div v-for="suggestion in suggestions" :key="suggestion.title" class="suggestion-row">
              <div>
                <strong>{{ suggestion.title }}</strong>
                <p>{{ suggestion.detail }}</p>
              </div>
              <a-button
                v-if="suggestion.applyPartId && suggestion.applyCategory"
                size="small"
                @click="applySuggestion(suggestion.applyPartId, suggestion.applyCategory)"
              >
                应用
              </a-button>
            </div>
          </div>

          <a-button
            type="primary"
            size="large"
            block
            class="flight-btn"
            :disabled="!metrics.usable || testFlight"
            @click="startTestFlight"
          >
            <template #icon><RocketOutlined /></template>
            {{ testFlight ? '试飞中…' : metrics.usable ? '试飞验证' : '存在阻断问题，无法试飞' }}
          </a-button>

          <div class="step-nav">
            <a-button @click="activeStep = 3">上一步</a-button>
          </div>
        </div>
      </a-card>
    </div>

    <!-- ------------------------------ 已保存方案 ------------------------------ -->
    <a-card :bordered="false" class="saved-card" title="我的方案">
      <a-empty v-if="savedBuilds.length === 0" description="还没有保存的方案：调好参数后点右上角「保存方案」" />
      <div v-else class="saved-list">
        <div v-for="build in savedBuilds" :key="build.id" class="saved-item">
          <div class="saved-info">
            <strong>{{ build.name }}</strong>
            <span>{{ new Date(build.savedAt).toLocaleString() }}</span>
          </div>
          <div class="saved-actions">
            <a-button size="small" @click="loadBuild(build)">载入</a-button>
            <a-button size="small" danger @click="removeBuild(build)">删除</a-button>
          </div>
        </div>
      </div>
    </a-card>

    <!-- ------------------------------ 自定义部件 ------------------------------ -->
    <a-modal
      v-model:open="customOpen"
      title="自定义部件"
      width="640px"
      ok-text="创建并装上"
      cancel-text="取消"
      @ok="saveCustomPart"
    >
      <p class="modal-hint">
        只要填清重量与功率，它就会参与推重比、载重与续航计算，并出现在三维预览里。
        高危功能（如喷火）会额外生成喷嘴与警示光。
      </p>
      <a-form layout="vertical" class="custom-form">
        <div class="form-grid">
          <a-form-item label="部件名称" required>
            <a-input v-model:value="customForm.name" placeholder="例如：喷火清障模块" />
          </a-form-item>
          <a-form-item label="所属类别">
            <a-select v-model:value="customForm.category">
              <a-select-option v-for="category in WORKSHOP_CATEGORIES" :key="category.key" :value="category.key">
                {{ category.label }}
              </a-select-option>
            </a-select>
          </a-form-item>
          <a-form-item label="重量（g）">
            <a-input-number v-model:value="customForm.massG" :min="1" :step="50" style="width: 100%" />
          </a-form-item>
          <a-form-item label="价格（元）">
            <a-input-number v-model:value="customForm.costCny" :min="0" :step="50" style="width: 100%" />
          </a-form-item>
        </div>

        <div v-if="customForm.category === 'frame'" class="form-grid">
          <a-form-item label="机臂数">
            <a-input-number v-model:value="customForm.arms" :min="3" :max="12" style="width: 100%" />
          </a-form-item>
          <a-form-item label="机身中心到电机（cm）">
            <a-input-number v-model:value="customForm.podDistanceCm" :min="10" :step="2.5" style="width: 100%" />
          </a-form-item>
          <a-form-item label="额定载重（kg）">
            <a-input-number v-model:value="customForm.maxPayloadKg" :min="0" :step="1" style="width: 100%" />
          </a-form-item>
          <a-form-item label="建议巡航（m/s）">
            <a-input-number v-model:value="customForm.cruiseMps" :min="5" :max="30" style="width: 100%" />
          </a-form-item>
        </div>

        <div v-if="customForm.category === 'motor'" class="form-grid">
          <a-form-item label="单件满油拉力（g）">
            <a-input-number v-model:value="customForm.thrustG" :min="100" :step="100" style="width: 100%" />
          </a-form-item>
          <a-form-item label="额定功率（W）">
            <a-input-number v-model:value="customForm.powerW" :min="10" :step="10" style="width: 100%" />
          </a-form-item>
          <a-form-item label="峰值功率（W）">
            <a-input-number v-model:value="customForm.peakPowerW" :min="10" :step="10" style="width: 100%" />
          </a-form-item>
        </div>

        <div v-if="customForm.category === 'prop'" class="form-grid">
          <a-form-item label="桨径（cm）">
            <a-input-number v-model:value="customForm.diameterCm" :min="10" :step="1" style="width: 100%" />
          </a-form-item>
          <a-form-item label="拉力系数（1 = 标准）">
            <a-input-number v-model:value="customForm.efficiency" :min="0.5" :max="2" :step="0.05" style="width: 100%" />
          </a-form-item>
        </div>

        <div v-if="customForm.category === 'battery'" class="form-grid">
          <a-form-item label="容量（Wh）">
            <a-input-number v-model:value="customForm.capacityWh" :min="50" :step="10" style="width: 100%" />
          </a-form-item>
          <a-form-item label="最大放电（W）">
            <a-input-number v-model:value="customForm.maxDischargeW" :min="100" :step="500" style="width: 100%" />
          </a-form-item>
          <a-form-item label="电芯串数">
            <a-input-number v-model:value="customForm.cells" :min="1" :max="16" style="width: 100%" />
          </a-form-item>
        </div>

        <div v-if="customForm.category === 'payload' || customForm.category === 'safety'" class="form-grid">
          <a-form-item label="额定功率（W）">
            <a-input-number v-model:value="customForm.powerW" :min="0" :step="5" style="width: 100%" />
          </a-form-item>
          <a-form-item label="峰值功率（W）">
            <a-input-number v-model:value="customForm.peakPowerW" :min="0" :step="10" style="width: 100%" />
          </a-form-item>
          <a-form-item label="外形">
            <a-select v-model:value="customForm.shape">
              <a-select-option v-for="option in shapeOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </a-select-option>
            </a-select>
          </a-form-item>
        </div>

        <div
          v-if="customForm.category === 'frame' || customForm.category === 'battery' || customForm.category === 'payload' || customForm.category === 'safety'"
          class="form-grid"
        >
          <a-form-item label="外形尺寸 宽 / 长 / 高（cm）">
            <div class="size-row">
              <a-input-number v-model:value="customForm.sizeW" :min="2" style="width: 100%" />
              <a-input-number v-model:value="customForm.sizeL" :min="2" style="width: 100%" />
              <a-input-number v-model:value="customForm.sizeH" :min="2" style="width: 100%" />
            </div>
          </a-form-item>
          <a-form-item label="标识色">
            <a-input v-model:value="customForm.color" placeholder="#f59e0b" />
          </a-form-item>
        </div>

        <a-form-item label="标签（逗号分隔）">
          <a-input v-model:value="customForm.tags" placeholder="喷火, 清障, 高危" />
        </a-form-item>
        <a-form-item label="说明">
          <a-textarea v-model:value="customForm.description" :rows="3" placeholder="它怎么工作、需要注意什么" />
        </a-form-item>
      </a-form>
    </a-modal>

    <!-- ------------------------------ 保存方案 ------------------------------ -->
    <a-modal v-model:open="saveOpen" title="保存制造方案" ok-text="保存" cancel-text="取消" @ok="saveBuild">
      <a-form layout="vertical">
        <a-form-item label="方案名称">
          <a-input v-model:value="buildName" placeholder="例如：夜间巡检 · 长航时版" />
        </a-form-item>
      </a-form>
      <p class="modal-hint">保存的是当前选型（含自定义件 ID）；自定义件本身在「自定义部件」里管理。</p>
    </a-modal>
  </section>
</template>

<style scoped>
.workshop-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-bottom: 24px;
}

.workshop-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}

.workshop-kicker {
  font-size: 11px;
  letter-spacing: 2px;
  color: rgba(143, 208, 245, 0.55);
}

.workshop-title h1 {
  margin: 4px 0 6px;
  font-size: 24px;
  color: #e1f0ff;
}

.workshop-title p {
  max-width: 860px;
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: rgba(190, 216, 240, 0.72);
}

.workshop-actions {
  display: flex;
  gap: 8px;
}

.workshop-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(430px, 0.92fr);
  gap: 16px;
  align-items: start;
}

:deep(.preview-card),
:deep(.builder-card),
:deep(.saved-card) {
  background: rgba(12, 27, 44, 0.88);
  border: 1px solid rgba(56, 232, 255, 0.12);
}

:deep(.preview-card .ant-card-body),
:deep(.builder-card .ant-card-body) {
  padding: 12px;
}

.preview-stage {
  position: relative;
  height: 430px;
  border-radius: 10px;
  overflow: hidden;
  background:
    radial-gradient(520px 260px at 50% 18%, rgba(56, 232, 255, 0.14), transparent 70%),
    linear-gradient(180deg, #0a1a2a 0%, #071320 100%);
}

.stage-canvas {
  position: absolute;
  inset: 0;
}

.stage-hud {
  position: absolute;
  left: 12px;
  top: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  pointer-events: none;
}

.stage-name {
  font-size: 13px;
  font-weight: 600;
  color: #d8e8fb;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(7, 19, 32, 0.82);
  border: 1px solid rgba(56, 232, 255, 0.18);
}

.stage-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(7, 19, 32, 0.8);
  border: 1px solid rgba(148, 163, 184, 0.28);
  color: rgba(190, 216, 240, 0.8);
}

.stage-chip.ok {
  border-color: rgba(82, 196, 26, 0.5);
  color: #8be36b;
}

.stage-chip.warn {
  border-color: rgba(250, 173, 20, 0.55);
  color: #ffcf6b;
}

.stage-chip.danger {
  border-color: rgba(255, 77, 79, 0.55);
  color: #ff8f8f;
}

.stage-hint {
  position: absolute;
  right: 12px;
  bottom: 12px;
  font-size: 11px;
  color: rgba(180, 208, 232, 0.4);
  pointer-events: none;
}

.stage-actions {
  position: absolute;
  right: 12px;
  top: 12px;
}

.metric-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}

.strip-item {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(8, 23, 38, 0.72);
  border: 1px solid rgba(56, 232, 255, 0.1);
}

.strip-item span {
  display: block;
  font-size: 11px;
  color: rgba(180, 208, 232, 0.55);
}

.strip-item strong {
  font-size: 18px;
  color: #d8e8fb;
  font-variant-numeric: tabular-nums;
}

.strip-item em {
  margin-left: 3px;
  font-size: 11px;
  font-style: normal;
  color: rgba(180, 208, 232, 0.5);
}

.strip-item strong.good {
  color: #8be36b;
}

.strip-item strong.warn {
  color: #ffcf6b;
}

.strip-item strong.bad {
  color: #ff8f8f;
}

.preset-row,
.mounted-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}

.preset-label,
.mounted-label {
  font-size: 12px;
  color: rgba(180, 208, 232, 0.55);
}

.build-steps {
  margin-bottom: 14px;
}

.part-groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.part-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.group-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.group-dot {
  width: 8px;
  height: 8px;
  margin-top: 5px;
  border-radius: 50%;
  flex: none;
}

.group-text strong {
  display: block;
  font-size: 13px;
  color: #d8e8fb;
}

.group-text span {
  font-size: 11px;
  color: rgba(180, 208, 232, 0.55);
}

.group-tag {
  margin-left: auto;
}

.part-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.part-card {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  text-align: left;
  color: inherit;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(8, 23, 38, 0.6);
  cursor: pointer;
  transition: border-color 0.18s ease, background 0.18s ease, transform 0.18s ease;
}

.part-card:hover {
  border-color: rgba(56, 232, 255, 0.35);
  background: rgba(56, 232, 255, 0.05);
}

.part-card.active {
  border-color: rgba(56, 232, 255, 0.7);
  background: linear-gradient(90deg, rgba(56, 232, 255, 0.14), rgba(56, 232, 255, 0.03));
  box-shadow: inset 0 0 0 1px rgba(56, 232, 255, 0.18);
}

.part-radio {
  width: 14px;
  height: 14px;
  margin-top: 3px;
  border-radius: 50%;
  border: 1px solid rgba(148, 163, 184, 0.55);
  flex: none;
}

.part-card.active .part-radio {
  border-color: #38e8ff;
  background: radial-gradient(circle at 50% 50%, #38e8ff 0 4px, transparent 5px);
  box-shadow: 0 0 8px rgba(56, 232, 255, 0.7);
}

.part-body {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.part-name {
  font-size: 13px;
  font-weight: 600;
  color: #d8e8fb;
}

.part-custom-tag {
  margin-left: 6px;
}

.part-specs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 11px;
  color: rgba(180, 208, 232, 0.62);
  font-variant-numeric: tabular-nums;
}

.part-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.part-tags :deep(.ant-tag) {
  margin-inline-end: 0;
  font-size: 10px;
  line-height: 16px;
  padding: 0 6px;
}

.part-del {
  position: absolute;
  right: 8px;
  top: 8px;
  color: rgba(255, 143, 143, 0.7);
  cursor: pointer;
  padding: 2px;
}

.part-del:hover {
  color: #ff4d4f;
}

.step-nav {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
}

.evaluate-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.evaluate-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.evaluate-item {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(8, 23, 38, 0.7);
  border: 1px solid rgba(56, 232, 255, 0.1);
}

.evaluate-item span {
  display: block;
  font-size: 11px;
  color: rgba(180, 208, 232, 0.55);
}

.evaluate-item strong {
  font-size: 16px;
  color: #d8e8fb;
  font-variant-numeric: tabular-nums;
}

.evaluate-item strong.good {
  color: #8be36b;
}

.evaluate-item strong.warn {
  color: #ffcf6b;
}

.evaluate-item strong.bad {
  color: #ff8f8f;
}

.evaluate-bars {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bar-row {
  display: grid;
  grid-template-columns: 70px 1fr 54px;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: rgba(180, 208, 232, 0.6);
}

.bar-row em {
  font-style: normal;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.issue-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.issue-row {
  display: flex;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(8, 23, 38, 0.55);
}

.issue-row strong {
  font-size: 12px;
  color: #d8e8fb;
}

.issue-row p {
  margin: 2px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: rgba(180, 208, 232, 0.62);
}

.issue-row.error {
  border-color: rgba(255, 77, 79, 0.35);
}

.issue-row.error :deep(.anticon) {
  color: #ff7875;
}

.issue-row.warn {
  border-color: rgba(250, 173, 20, 0.32);
}

.issue-row.warn :deep(.anticon) {
  color: #ffc53d;
}

.issue-row.info :deep(.anticon) {
  color: #69b1ff;
}

.issue-row.ok {
  border-color: rgba(82, 196, 26, 0.32);
}

.issue-row.ok :deep(.anticon) {
  color: #73d13d;
}

.suggestion-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.suggestion-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.suggestion-head strong {
  font-size: 13px;
  color: #d8e8fb;
}

.suggestion-head span {
  font-size: 11px;
  color: rgba(180, 208, 232, 0.5);
}

.suggestion-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(8, 23, 38, 0.55);
  border: 1px solid rgba(56, 232, 255, 0.12);
}

.suggestion-row strong {
  font-size: 12px;
  color: #d8e8fb;
}

.suggestion-row p {
  margin: 2px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: rgba(180, 208, 232, 0.62);
}

.flight-btn {
  margin-top: 2px;
}

.saved-card {
  margin-top: 2px;
}

.saved-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
}

.saved-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(8, 23, 38, 0.6);
  border: 1px solid rgba(148, 163, 184, 0.16);
}

.saved-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.saved-info strong {
  font-size: 13px;
  color: #d8e8fb;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.saved-info span {
  font-size: 11px;
  color: rgba(180, 208, 232, 0.5);
}

.saved-actions {
  display: flex;
  gap: 6px;
  flex: none;
}

.modal-hint {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.7;
  color: rgba(180, 208, 232, 0.6);
}

.custom-form :deep(.ant-form-item) {
  margin-bottom: 12px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 14px;
}

.size-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

@media (max-width: 1180px) {
  .workshop-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .preview-stage {
    height: 360px;
  }
}

@media (max-width: 720px) {
  .metric-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .evaluate-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .form-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .workshop-actions {
    width: 100%;
    flex-wrap: wrap;
  }
}
</style>
