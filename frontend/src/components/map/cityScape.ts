import * as THREE from 'three'
import type { AirspaceZone } from '@/api'

/**
 * 程序化城市：给立体视图铺一座"有楼、有路、有树"的真实感城区。
 *
 * <p><b>为什么需要它</b>：原来的 3D 视图只有一块地面网格 + 几个代表建筑障碍的灰盒子，
 * 飞机"飞多高"完全看不出来 —— 没有楼做参照物，120m 和 12m 在画面上没有区别。
 * 这里按当前视野原点生成一座可重复的城市：高楼（含窗光）、退台、天线、道路、行道树、
 * 公园；并让空域里的 BUILDING 障碍真正变成"那片楼群"，而不是一个实心大方块。
 *
 * <p>实现要点：
 * <ul>
 *   <li><b>确定性</b>：同一片区域每次生成完全一样（种子取自原点经纬度），
 *       换视野=换城市，来回切换不会"楼自己长腿跑了"；</li>
 *   <li><b>低开销</b>：楼体/屋顶/天线/树/道路全部用 {@link THREE.InstancedMesh}，
 *       几百栋楼也只有个位数 draw call；</li>
 *   <li><b>安全语义</b>：禁飞区/限飞区/山体范围内不长楼，充电站与起降点周围留空地，
 *       避免"楼把停机坪埋了"；</li>
 *   <li><b>高度一致</b>：所有竖直尺寸都乘 {@code verticalExaggeration}，
 *       与无人机高度、空域体块用同一套缩放，楼顶与飞机的高差才可信。</li>
 * </ul>
 */

const M_PER_DEG_LAT = 111132
/** 道路宽度（米）。 */
const ROAD_WIDTH_M = 28
/** 建筑材质分类：玻璃幕墙 / 混凝土 / 深色商务楼。 */
const BUILDING_STYLES = 3

export interface CityClearance {
  lat: number
  lon: number
  radiusM: number
}

export interface CityScapeOptions {
  originLat: number
  originLon: number
  /** 当前视野跨度（米），决定城市铺多大 */
  spanM: number
  /** 与场景一致的垂直放大倍数 */
  verticalExaggeration: number
  zones: AirspaceZone[]
  /** 需要留空的点（充电站/起降点） */
  clearings?: CityClearance[]
}

interface BuildingSpec {
  x: number
  z: number
  width: number
  depth: number
  height: number
  style: number
  tint: number
  /** 起始高度（米）：退台上段从楼体中部开始长，而不是从地面再长一根。 */
  baseM?: number
}

interface TreeSpec {
  x: number
  z: number
  scale: number
  tone: number
}

interface ParkSpec {
  x: number
  z: number
  width: number
  depth: number
}

interface ParsedZone {
  type: string
  circle: boolean
  centerLat: number
  centerLon: number
  radiusM: number
  points: Array<{ lat: number; lon: number }>
  maxAltitudeM: number
}

/** 固定种子的伪随机数（同区域每次生成一致）。 */
function mulberry32(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value = (value + 0x6d2b79f5) >>> 0
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 生成一张"楼体立面 + 窗光"贴图；同时返回自发光贴图，夜景窗户才会亮。 */
function makeFacadeTextures(
  facade: string,
  windowDark: string,
  litColors: string[],
  litRatio: number,
  rng: () => number,
): { map: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture } {
  const width = 128
  const height = 256
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = facade
  ctx.fillRect(0, 0, width, height)

  const emissive = document.createElement('canvas')
  emissive.width = width
  emissive.height = height
  const ectx = emissive.getContext('2d')!
  ectx.fillStyle = '#000'
  ectx.fillRect(0, 0, width, height)

  const cols = 10
  const rows = 24
  const cellW = width / cols
  const cellH = height / rows
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const inset = 2
      const x = col * cellW + inset
      const y = row * cellH + inset
      const w = cellW - inset * 2
      const h = cellH - inset * 2.4
      const lit = rng() < litRatio
      if (lit) {
        const color = litColors[Math.floor(rng() * litColors.length)]
        ctx.fillStyle = color
        ectx.fillStyle = color
      } else {
        ctx.fillStyle = windowDark
      }
      ctx.fillRect(x, y, w, h)
      if (lit) ectx.fillRect(x, y, w, h)
    }
  }

  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.wrapS = THREE.RepeatWrapping
  map.wrapT = THREE.RepeatWrapping
  const emissiveMap = new THREE.CanvasTexture(emissive)
  emissiveMap.colorSpace = THREE.SRGBColorSpace
  emissiveMap.wrapS = THREE.RepeatWrapping
  emissiveMap.wrapT = THREE.RepeatWrapping
  return { map, emissiveMap }
}

function parseZones(zones: AirspaceZone[]): ParsedZone[] {
  const parsed: ParsedZone[] = []
  for (const zone of zones) {
    const points = (zone.points ?? []).map((point) => ({
      lat: Number(point.lat),
      lon: Number(point.lon),
    }))
    parsed.push({
      type: zone.zoneType,
      circle: zone.shapeType === 'CIRCLE',
      centerLat: Number(zone.center?.lat ?? 0),
      centerLon: Number(zone.center?.lon ?? 0),
      radiusM: Number(zone.radiusM ?? 0),
      points,
      maxAltitudeM: Number(zone.maxAltitudeM ?? 120),
    })
  }
  return parsed
}

function pointInPolygon(lat: number, lon: number, points: Array<{ lat: number; lon: number }>): boolean {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const latI = points[i].lat
    const lonI = points[i].lon
    const latJ = points[j].lat
    const lonJ = points[j].lon
    const crosses = (latI > lat) !== (latJ > lat)
      && lon < ((lonJ - lonI) * (lat - latI)) / (latJ - latI || 1e-12) + lonI
    if (crosses) inside = !inside
  }
  return inside
}

function contains(zone: ParsedZone, lat: number, lon: number, marginM = 0): boolean {
  if (zone.circle) {
    const dLat = (lat - zone.centerLat) * M_PER_DEG_LAT
    const dLon = (lon - zone.centerLon) * M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
    return Math.hypot(dLat, dLon) <= zone.radiusM + marginM
  }
  return zone.points.length >= 3 && pointInPolygon(lat, lon, zone.points)
}

function createBuildingMaterials(
  style: number,
  rng: () => number,
): { side: THREE.MeshStandardMaterial; roof: THREE.MeshStandardMaterial } {
  // 屋顶用纯色材质：窗光贴图如果铺到顶面，俯视时会变成一片"发光棋盘"
  const roof = new THREE.MeshStandardMaterial({ color: 0x39434f, roughness: 0.92 })
  if (style === 0) {
    const tex = makeFacadeTextures('#6f8aa5', '#223346', ['#d8f1ff', '#ffffff', '#ffe6b0'], 0.28, rng)
    return {
      side: new THREE.MeshStandardMaterial({
        map: tex.map,
        emissiveMap: tex.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.75,
        color: 0xffffff,
        roughness: 0.28,
        metalness: 0.5,
      }),
      roof,
    }
  }
  if (style === 1) {
    const tex = makeFacadeTextures('#8f99a6', '#333c47', ['#ffe0ae', '#fff0cf', '#cfe6ff'], 0.22, rng)
    return {
      side: new THREE.MeshStandardMaterial({
        map: tex.map,
        emissiveMap: tex.emissiveMap,
        emissive: 0xffffff,
        emissiveIntensity: 0.6,
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0.12,
      }),
      roof,
    }
  }
  const tex = makeFacadeTextures('#566b82', '#18232f', ['#a8dcff', '#ffd28a', '#f2f9ff'], 0.26, rng)
  return {
    side: new THREE.MeshStandardMaterial({
      map: tex.map,
      emissiveMap: tex.emissiveMap,
      emissive: 0xffffff,
      emissiveIntensity: 0.68,
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.35,
    }),
    roof,
  }
}

/** 往 InstancedMesh 里写一栋楼（单位立方体 + 缩放 + 位置）。 */
function writeBuilding(
  mesh: THREE.InstancedMesh,
  index: number,
  spec: BuildingSpec,
  verticalExaggeration: number,
  topOffset = 0,
): void {
  const height = spec.height * verticalExaggeration
  const baseM = spec.baseM ?? 0
  const matrix = new THREE.Matrix4()
  matrix.compose(
    new THREE.Vector3(spec.x, (topOffset + baseM) * verticalExaggeration + height / 2, spec.z),
    new THREE.Quaternion(),
    new THREE.Vector3(spec.width, height, spec.depth),
  )
  mesh.setMatrixAt(index, matrix)
  mesh.setColorAt(index, new THREE.Color(spec.tint))
}

export function buildCityScape(options: CityScapeOptions): THREE.Group {
  const { originLat, originLon, spanM, verticalExaggeration, zones } = options
  const seed = Math.round(originLat * 1000) * 73856093 ^ Math.round(originLon * 1000) * 19349663
  const rng = mulberry32(seed)
  const parsedZones = parseZones(zones)
  const buildingZones = parsedZones.filter((zone) => zone.type === 'BUILDING')
  const blockedZones = parsedZones.filter(
    (zone) => zone.type === 'NO_FLY' || zone.type === 'RESTRICTED' || zone.type === 'TERRAIN',
  )
  const clearings = options.clearings ?? []

  const half = Math.max(2600, Math.min(spanM * 1.15, 14_000))
  // 街区约 400m 见方：太稀会像"荒地上的几根柱子"，密集街区才有城市感
  const spacing = Math.max(280, (half * 2) / 34)
  const blockInner = spacing - ROAD_WIDTH_M

  const buildings: BuildingSpec[] = []
  const roofs: BuildingSpec[] = []
  const antennas: Array<{ x: number; z: number; y: number; height: number }> = []
  const trees: TreeSpec[] = []
  const parks: ParkSpec[] = []
  const lamps: Array<{ x: number; z: number }> = []
  /**
   * 地标槽位：整块留给 glTF 地标建筑，不再生成程序化楼。
   * 由 Scene3DView 读取 `group.userData.landmarkSlots` 后异步放置模型，
   * 这样城市生成仍是同步的，glTF 加载失败也不影响城市本身。
   */
  const landmarkSlots: Array<{ x: number; z: number; rotation: number; footprint: number }> = []

  const isBlocked = (lat: number, lon: number): boolean =>
    blockedZones.some((zone) => contains(zone, lat, lon, 40))
  const inClearing = (lat: number, lon: number): boolean => {
    for (const clearing of clearings) {
      const dLat = (lat - clearing.lat) * M_PER_DEG_LAT
      const dLon = (lon - clearing.lon) * M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
      if (Math.hypot(dLat, dLon) <= clearing.radiusM) return true
    }
    return false
  }
  const unproject = (x: number, z: number): [number, number] => [
    originLat - z / M_PER_DEG_LAT,
    originLon + x / (M_PER_DEG_LAT * Math.cos((originLat * Math.PI) / 180)),
  ]

  const gridCount = Math.max(6, Math.floor((half * 2) / spacing))
  const startX = -((gridCount - 1) * spacing) / 2
  const startZ = startX

  for (let row = 0; row < gridCount; row++) {
    for (let col = 0; col < gridCount; col++) {
      const centerX = startX + col * spacing
      const centerZ = startZ + row * spacing
      const [lat, lon] = unproject(centerX, centerZ)
      if (isBlocked(lat, lon)) {
        continue
      }
      const distanceRatio = Math.min(1, Math.hypot(centerX, centerZ) / (half * 0.92))
      const cityBoost = 1 - distanceRatio * 0.8

      // 地标槽位：优先于公园与楼群，整块留给 glTF 地标（模型异步加载，失败则这块留白）。
      // 概率取 0.04：一座 12km 视野的城市约能铺满 13 个槽位，9 种地标都能出现
      if (landmarkSlots.length < 13 && distanceRatio < 0.62 && rng() < 0.04
          && !inClearing(lat, lon)) {
        landmarkSlots.push({
          x: centerX,
          z: centerZ,
          rotation: rng() * Math.PI * 2,
          footprint: Math.min(blockInner * 0.78, 110),
        })
        continue
      }

      // 公园：少量街区留绿，加上行道树
      const parkChance = distanceRatio > 0.35 ? 0.025 : 0.01
      if (rng() < parkChance && !inClearing(lat, lon)) {
        parks.push({ x: centerX, z: centerZ, width: blockInner, depth: blockInner })
        const treeCount = 12 + Math.floor(rng() * 14)
        for (let i = 0; i < treeCount; i++) {
          const tx = centerX + (rng() - 0.5) * blockInner * 0.9
          const tz = centerZ + (rng() - 0.5) * blockInner * 0.9
          const [tLat, tLon] = unproject(tx, tz)
          if (isBlocked(tLat, tLon) || inClearing(tLat, tLon)) continue
          trees.push({ x: tx, z: tz, scale: 0.7 + rng() * 0.7, tone: rng() })
        }
        continue
      }

      // 楼群街区：空域里标注的 BUILDING 障碍在这里长成真正的高楼
      const buildingZone = buildingZones.find((zone) => contains(zone, lat, lon, 0))
      if (buildingZone) {
        buildings.push({
          x: centerX, z: centerZ,
          width: blockInner * 0.68, depth: blockInner * 0.68,
          height: 12 + rng() * 16, style: 1, tint: 0x8c97a4,
        })
        const towerCount = 3 + Math.floor(rng() * 3)
        for (let i = 0; i < towerCount; i++) {
          const bx = centerX + (rng() - 0.5) * blockInner * 0.82
          const bz = centerZ + (rng() - 0.5) * blockInner * 0.82
          const [bLat, bLon] = unproject(bx, bz)
          if (inClearing(bLat, bLon)) continue
          const width = 42 + rng() * 42
          const depth = 42 + rng() * 42
          const height = Math.max(60, buildingZone.maxAltitudeM * (0.55 + rng() * 0.42))
          const style = rng() < 0.55 ? 0 : 1
          buildings.push({
            x: bx, z: bz, width, depth, height,
            style, tint: new THREE.Color().setHSL(0.58 + rng() * 0.04, 0.16, 0.55 + rng() * 0.16).getHex(),
          })
          if (height > 90) {
            roofs.push({
              x: bx, z: bz, width: width * 0.46, depth: depth * 0.46,
              height: height * 0.14, style: 2, tint: 0x9aa9ba,
            })
          }
          if (height > 150) {
            antennas.push({ x: bx, z: bz, y: height * verticalExaggeration, height: 18 + rng() * 26 })
          }
        }
        continue
      }

      // 低层裙楼 + 2 栋中层 + 1~2 栋塔楼：真实街区不是"一块大板 + 一根针"
      if (inClearing(lat, lon)) continue
      buildings.push({
        x: centerX,
        z: centerZ,
        width: blockInner * 0.84,
        depth: blockInner * 0.84,
        height: 12 + rng() * 14,
        style: 1,
        tint: 0x7f8a97,
      })
      for (let i = 0; i < 2; i++) {
        const mx = centerX + (rng() - 0.5) * blockInner * 0.72
        const mz = centerZ + (rng() - 0.5) * blockInner * 0.72
        const [mLat, mLon] = unproject(mx, mz)
        if (isBlocked(mLat, mLon) || inClearing(mLat, mLon)) continue
        buildings.push({
          x: mx,
          z: mz,
          width: 70 + rng() * 55,
          depth: 70 + rng() * 55,
          height: 26 + rng() * 46,
          style: rng() < 0.55 ? 1 : 2,
          tint: new THREE.Color().setHSL(0.58 + rng() * 0.03, 0.08 + rng() * 0.08, 0.6 + rng() * 0.14).getHex(),
        })
      }
      const blockCount = rng() < 0.25 ? 2 : 1
      for (let i = 0; i < blockCount; i++) {
        const bx = centerX + (rng() - 0.5) * blockInner * 0.72
        const bz = centerZ + (rng() - 0.5) * blockInner * 0.72
        const [bLat, bLon] = unproject(bx, bz)
        if (isBlocked(bLat, bLon) || inClearing(bLat, bLon)) continue
        const width = 55 + rng() * 70
        const depth = 55 + rng() * 70
        const base = 26 + Math.pow(rng(), 1.7) * (100 + 190 * cityBoost)
        const height = rng() < 0.05 ? base + 100 + rng() * 140 : base
        const style = rng() < 0.38 ? 0 : rng() < 0.55 ? 1 : 2
        buildings.push({
          x: bx, z: bz, width, depth, height,
          style, tint: new THREE.Color().setHSL(0.57 + rng() * 0.05, 0.12 + rng() * 0.1, 0.58 + rng() * 0.18).getHex(),
        })
        if (height > 95) {
          roofs.push({
            x: bx, z: bz, width: width * 0.42, depth: depth * 0.42,
            height: height * 0.12, style: 2, tint: 0x93a3b5,
          })
        }
        if (height > 165 && rng() < 0.7) {
          antennas.push({ x: bx, z: bz, y: height * verticalExaggeration, height: 16 + rng() * 24 })
        }
      }

      // 路灯：街区四角各一盏，夜景里形成"城市光点"
      lamps.push(
        { x: centerX - blockInner * 0.47, z: centerZ - blockInner * 0.47 },
        { x: centerX + blockInner * 0.47, z: centerZ - blockInner * 0.47 },
        { x: centerX - blockInner * 0.47, z: centerZ + blockInner * 0.47 },
        { x: centerX + blockInner * 0.47, z: centerZ + blockInner * 0.47 },
      )

      // 行道树：每个街区边缘 2~4 棵，给街道尺度
      const streetTrees = 2 + Math.floor(rng() * 3)
      for (let i = 0; i < streetTrees; i++) {
        const edge = Math.floor(rng() * 4)
        const offset = (rng() - 0.5) * blockInner * 0.8
        const tx = edge < 2 ? centerX + offset : centerX + (edge === 2 ? -1 : 1) * blockInner * 0.5
        const tz = edge < 2 ? centerZ + (edge === 0 ? -1 : 1) * blockInner * 0.5 : centerZ + offset
        const [tLat, tLon] = unproject(tx, tz)
        if (isBlocked(tLat, tLon) || inClearing(tLat, tLon)) continue
        trees.push({ x: tx, z: tz, scale: 0.6 + rng() * 0.6, tone: rng() })
      }
    }
  }

  // -------------------------------------------------------------------------
  // 造型细节：打破"清一色等宽方盒"
  // 这一层不改楼群布局，只给已生成好的楼补「退台 / 坡顶 / 圆柱塔 / 屋顶设备 / 腰线」，
  // 因此不会影响空域避让、留空区与楼高分布。
  // -------------------------------------------------------------------------
  const setBacks: BuildingSpec[] = []
  const pitchedRoofs: Array<{ x: number; z: number; width: number; depth: number; height: number; tint: number }> = []
  const roundTowers: Array<{ x: number; z: number; radius: number; height: number; tint: number }> = []
  const roofUnits: Array<{ x: number; z: number; y: number; size: number; kind: 0 | 1 }> = []
  const ledges: Array<{ x: number; z: number; y: number; width: number; depth: number }> = []

  // 倒序遍历：圆柱塔是"换掉"方盒楼，两种几何不能同时存在
  for (let i = buildings.length - 1; i >= 0; i--) {
    const building = buildings[i]
    if (building.height > 70 && building.width > 55 && rng() < 0.07) {
      roundTowers.push({
        x: building.x,
        z: building.z,
        radius: Math.min(building.width, building.depth) * 0.48,
        height: building.height,
        tint: building.tint,
      })
      buildings.splice(i, 1)
      // 方盒楼被换掉了，挂在它顶上的屋顶/天线要一起摘掉，否则会悬在半空
      for (let r = roofs.length - 1; r >= 0; r--) {
        if (roofs[r].x === building.x && roofs[r].z === building.z) roofs.splice(r, 1)
      }
      for (let a = antennas.length - 1; a >= 0; a--) {
        if (antennas[a].x === building.x && antennas[a].z === building.z) antennas.splice(a, 1)
      }
      continue
    }

    // 退台：上段收进 28%，形成"塔楼 + 塔冠"的阶梯轮廓（超高层才有）
    if (building.height > 85 && rng() < 0.8) {
      setBacks.push({
        ...building,
        width: building.width * 0.72,
        depth: building.depth * 0.72,
        height: building.height * 0.32,
        baseM: building.height * 0.68,
        tint: new THREE.Color(building.tint).offsetHSL(0, 0, 0.035).getHex(),
      })
    }

    // 坡屋顶：中低层用四坡顶（住宅 / 老城），比一律平顶更像真实城市
    if (building.height >= 22 && building.height <= 100 && rng() < 0.34) {
      pitchedRoofs.push({
        x: building.x,
        z: building.z,
        width: building.width * 1.04,
        depth: building.depth * 1.04,
        height: Math.max(8, Math.min(20, building.width * 0.18)),
        tint: new THREE.Color().setHSL(0.03 + rng() * 0.04, 0.38, 0.32 + rng() * 0.1).getHex(),
      })
    }

    // 屋顶设备：空调机组 / 水箱，屋顶不再是一块光板
    if (building.height > 48) {
      const unitCount = 1 + Math.floor(rng() * 3)
      for (let u = 0; u < unitCount; u++) {
        roofUnits.push({
          x: building.x + (rng() - 0.5) * building.width * 0.6,
          z: building.z + (rng() - 0.5) * building.depth * 0.6,
          y: building.height,
          size: 3 + rng() * 5,
          kind: rng() < 0.7 ? 0 : 1,
        })
      }
    }

    // 立面腰线：每 26m 一道，近看有楼层层次，远看能打破纯色立面
    if (building.height > 46) {
      const bands = Math.min(6, Math.floor(building.height / 26))
      for (let k = 1; k <= bands; k++) {
        ledges.push({
          x: building.x,
          z: building.z,
          y: (building.height / (bands + 1)) * k,
          width: building.width + 1.4,
          depth: building.depth + 1.4,
        })
      }
    }
  }

  // 道路中心线 / 人行道 / 车辆：地面细节，让街道不是一条纯黑长条
  const roadLengthM = gridCount * spacing + ROAD_WIDTH_M
  const laneLines: Array<{ x: number; z: number; length: number; horizontal: boolean }> = []
  const sidewalks: Array<{ x: number; z: number; width: number; depth: number }> = []
  const sideOffset = ROAD_WIDTH_M / 2 + 4
  for (let i = 0; i <= gridCount; i++) {
    const line = startX - spacing / 2 + i * spacing
    laneLines.push({ x: 0, z: line, length: roadLengthM, horizontal: true })
    laneLines.push({ x: line, z: 0, length: roadLengthM, horizontal: false })
    sidewalks.push({ x: 0, z: line - sideOffset, width: roadLengthM, depth: 7 })
    sidewalks.push({ x: 0, z: line + sideOffset, width: roadLengthM, depth: 7 })
    sidewalks.push({ x: line - sideOffset, z: 0, width: 7, depth: roadLengthM })
    sidewalks.push({ x: line + sideOffset, z: 0, width: 7, depth: roadLengthM })
  }

  // 车辆：只做"路面有东西在动/停"的暗示；数量封顶，避免变成停车场
  const vehicles: Array<{ x: number; z: number; angle: number; tint: number }> = []
  const vehicleCount = Math.min(160, 30 + gridCount * 5)
  for (let v = 0; v < vehicleCount; v++) {
    const horizontal = rng() < 0.5
    const lineIndex = Math.floor(rng() * (gridCount + 1))
    const line = startX - spacing / 2 + lineIndex * spacing
    const along = (rng() - 0.5) * roadLengthM * 0.86
    const offset = (rng() < 0.5 ? -1 : 1) * (3 + rng() * 6)
    vehicles.push({
      x: horizontal ? along : line + offset,
      z: horizontal ? line + offset : along,
      angle: horizontal ? 0 : Math.PI / 2,
      tint: new THREE.Color().setHSL(rng(), 0.2 + rng() * 0.35, 0.3 + rng() * 0.5).getHex(),
    })
  }

  const group = new THREE.Group()
  // 把地标槽位交给上层：Scene3DView 会在城市生成后异步放置 glTF 地标模型
  group.userData.landmarkSlots = landmarkSlots

  // ---- 道路：先铺，压在地面上 ----
  const roadMaterial = new THREE.MeshStandardMaterial({ color: 0x0b1622, roughness: 0.96 })
  const roadGeometry = new THREE.BoxGeometry(1, 1, 1)
  const roadMesh = new THREE.InstancedMesh(roadGeometry, roadMaterial, (gridCount + 1) * 2)
  let roadIndex = 0
  const roadLength = gridCount * spacing + ROAD_WIDTH_M
  for (let i = 0; i <= gridCount; i++) {
    const line = startX - spacing / 2 + i * spacing
    const horizontal = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0.4, line),
      new THREE.Quaternion(),
      new THREE.Vector3(roadLength, 0.8, ROAD_WIDTH_M),
    )
    const vertical = new THREE.Matrix4().compose(
      new THREE.Vector3(line, 0.4, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(ROAD_WIDTH_M, 0.8, roadLength),
    )
    roadMesh.setMatrixAt(roadIndex++, horizontal)
    roadMesh.setMatrixAt(roadIndex++, vertical)
  }
  roadMesh.instanceMatrix.needsUpdate = true
  group.add(roadMesh)

  // ---- 道路标线：中心黄线，夜景里也能看出"这是路" ----
  const laneMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xd8c07a }),
    laneLines.length,
  )
  laneLines.forEach((line, index) => {
    laneMesh.setMatrixAt(index, new THREE.Matrix4().compose(
      new THREE.Vector3(line.x, 0.95, line.z),
      new THREE.Quaternion(),
      new THREE.Vector3(line.horizontal ? line.length : 0.8, 0.2, line.horizontal ? 0.8 : line.length),
    ))
  })
  laneMesh.instanceMatrix.needsUpdate = true
  group.add(laneMesh)

  // ---- 人行道：道路两侧浅灰窄条，街道才有尺度感 ----
  const sidewalkMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0x2a3a4a, roughness: 0.92 }),
    sidewalks.length,
  )
  sidewalks.forEach((walk, index) => {
    sidewalkMesh.setMatrixAt(index, new THREE.Matrix4().compose(
      new THREE.Vector3(walk.x, 0.55, walk.z),
      new THREE.Quaternion(),
      new THREE.Vector3(walk.width, 0.7, walk.depth),
    ))
  })
  sidewalkMesh.instanceMatrix.needsUpdate = true
  group.add(sidewalkMesh)

  // ---- 车辆：车身 + 车顶（静态摆放，只提供街景层次，不做交通仿真）----
  // 尺寸比真实车辆略大（约 1.5 倍）：默认视角是几公里级的俯瞰，真实车长不到一个像素
  if (vehicles.length > 0) {
    const bodyMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(7, 2.2, 3),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.35 }),
      vehicles.length,
    )
    const cabinMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(3.6, 0.9, 2.6),
      new THREE.MeshStandardMaterial({ color: 0x18222e, roughness: 0.3, metalness: 0.5 }),
      vehicles.length,
    )
    vehicles.forEach((car, index) => {
      const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), car.angle)
      bodyMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(car.x, 1.6, car.z),
        rotation,
        new THREE.Vector3(1, 1, 1),
      ))
      bodyMesh.setColorAt(index, new THREE.Color(car.tint))
      cabinMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(car.x, 3.1, car.z),
        rotation,
        new THREE.Vector3(1, 1, 1),
      ))
    })
    bodyMesh.instanceMatrix.needsUpdate = true
    if (bodyMesh.instanceColor) bodyMesh.instanceColor.needsUpdate = true
    cabinMesh.instanceMatrix.needsUpdate = true
    group.add(bodyMesh)
    group.add(cabinMesh)
  }

  // ---- 路灯：路口的暖色光点，夜景城市不只是一片黑 ----
  if (lamps.length > 0) {
    const lampMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(2.8, 6, 4),
      new THREE.MeshBasicMaterial({ color: 0xffd39a }),
      lamps.length,
    )
    lamps.forEach((lamp, index) => {
      lampMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(lamp.x, 11 * verticalExaggeration, lamp.z),
        new THREE.Quaternion(),
        new THREE.Vector3(1, 1, 1),
      ))
    })
    lampMesh.instanceMatrix.needsUpdate = true
    group.add(lampMesh)
  }

  // ---- 公园草地 ----
  if (parks.length > 0) {
    const parkMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x14261c, roughness: 0.95 }),
      parks.length,
    )
    parks.forEach((park, index) => {
      parkMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(park.x, 0.55, park.z),
        new THREE.Quaternion(),
        new THREE.Vector3(park.width, 0.9, park.depth),
      ))
    })
    parkMesh.instanceMatrix.needsUpdate = true
    group.add(parkMesh)
  }

  // ---- 楼体：按材质分桶，每桶一个 InstancedMesh ----
  for (let style = 0; style < BUILDING_STYLES; style++) {
    const specs = buildings.filter((building) => building.style === style)
    if (specs.length === 0) continue
    const materials = createBuildingMaterials(style, rng)
    // BoxGeometry 的 6 个面：±X、±Y、±Z；顶/底用纯色，四周用窗光立面
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      [materials.side, materials.side, materials.roof, materials.roof, materials.side, materials.side],
      specs.length,
    )
    specs.forEach((spec, index) => writeBuilding(mesh, index, spec, verticalExaggeration))
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    group.add(mesh)
  }

  // ---- 退台塔冠：超高层上段收进，形成阶梯轮廓 ----
  if (setBacks.length > 0) {
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.35 }),
      setBacks.length,
    )
    setBacks.forEach((spec, index) => writeBuilding(mesh, index, spec, verticalExaggeration))
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    group.add(mesh)
  }

  // ---- 圆柱地标塔：少量高楼换成圆柱 + 锥形塔冠，打破满屏方盒 ----
  if (roundTowers.length > 0) {
    const mesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(1, 1, 1, 16, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.5 }),
      roundTowers.length,
    )
    const caps = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1, 1, 16, 1),
      new THREE.MeshStandardMaterial({ color: 0xaebdd0, roughness: 0.5, metalness: 0.45 }),
      roundTowers.length,
    )
    roundTowers.forEach((tower, index) => {
      const height = tower.height * verticalExaggeration
      mesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(tower.x, height / 2, tower.z),
        new THREE.Quaternion(),
        new THREE.Vector3(tower.radius, height, tower.radius),
      ))
      mesh.setColorAt(index, new THREE.Color(tower.tint))
      const capHeight = Math.max(6, tower.height * 0.08) * verticalExaggeration
      caps.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(tower.x, height + capHeight / 2, tower.z),
        new THREE.Quaternion(),
        new THREE.Vector3(tower.radius * 0.62, capHeight, tower.radius * 0.62),
      ))
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    caps.instanceMatrix.needsUpdate = true
    group.add(mesh)
    group.add(caps)
  }

  // ---- 坡屋顶：四棱锥（旋转 45° 让底边对齐楼体），住宅与老城的气质 ----
  if (pitchedRoofs.length > 0) {
    const mesh = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1, 1, 4, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05 }),
      pitchedRoofs.length,
    )
    const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4)
    pitchedRoofs.forEach((roof, index) => {
      const owner = buildings.find((building) => building.x === roof.x && building.z === roof.z)
      const baseY = (owner?.height ?? 30) * verticalExaggeration
      const height = roof.height * verticalExaggeration
      mesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(roof.x, baseY + height / 2, roof.z),
        rotation,
        new THREE.Vector3(roof.width * Math.SQRT1_2, height, roof.depth * Math.SQRT1_2),
      ))
      mesh.setColorAt(index, new THREE.Color(roof.tint))
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    group.add(mesh)
  }

  // ---- 屋顶设备：空调机组（小盒）+ 水箱（圆柱）----
  const roofBoxes = roofUnits.filter((unit) => unit.kind === 0)
  const roofTanks = roofUnits.filter((unit) => unit.kind === 1)
  if (roofBoxes.length > 0) {
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x9aa8b6, roughness: 0.7, metalness: 0.3 }),
      roofBoxes.length,
    )
    roofBoxes.forEach((unit, index) => {
      const size = unit.size
      const boxHeight = size * 0.8 * verticalExaggeration
      mesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(unit.x, unit.y * verticalExaggeration + boxHeight / 2, unit.z),
        new THREE.Quaternion(),
        new THREE.Vector3(size, boxHeight, size),
      ))
    })
    mesh.instanceMatrix.needsUpdate = true
    group.add(mesh)
  }
  if (roofTanks.length > 0) {
    const mesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1),
      new THREE.MeshStandardMaterial({ color: 0xb8c6d4, roughness: 0.45, metalness: 0.55 }),
      roofTanks.length,
    )
    roofTanks.forEach((unit, index) => {
      const radius = unit.size * 0.4
      const height = unit.size * 1.1 * verticalExaggeration
      mesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(unit.x, unit.y * verticalExaggeration + height / 2, unit.z),
        new THREE.Quaternion(),
        new THREE.Vector3(radius, height, radius),
      ))
    })
    mesh.instanceMatrix.needsUpdate = true
    group.add(mesh)
  }

  // ---- 立面腰线：楼体上的浅色水平带，近看有楼层层次 ----
  if (ledges.length > 0) {
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0xc7d3df, roughness: 0.6, metalness: 0.2 }),
      ledges.length,
    )
    ledges.forEach((ledge, index) => {
      mesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(ledge.x, ledge.y * verticalExaggeration, ledge.z),
        new THREE.Quaternion(),
        new THREE.Vector3(ledge.width, 3.6, ledge.depth),
      ))
    })
    mesh.instanceMatrix.needsUpdate = true
    group.add(mesh)
  }

  // ---- 退台屋顶 ----
  if (roofs.length > 0) {
    const roofMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x8b9aac, roughness: 0.6, metalness: 0.25 }),
      roofs.length,
    )
    roofs.forEach((roof, index) => {
      // 屋顶要落在所属楼体的顶部：重新用楼高定位
      const owner = buildings.find((building) => building.x === roof.x && building.z === roof.z)
      const baseY = (owner?.height ?? roof.height) * verticalExaggeration
      const height = roof.height * verticalExaggeration
      roofMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(roof.x, baseY + height / 2, roof.z),
        new THREE.Quaternion(),
        new THREE.Vector3(roof.width, height, roof.depth),
      ))
    })
    roofMesh.instanceMatrix.needsUpdate = true
    group.add(roofMesh)
  }

  // ---- 天线 ----
  if (antennas.length > 0) {
    const mastMesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(1.4, 2.2, 1, 6),
      new THREE.MeshStandardMaterial({ color: 0xcdd9e5, roughness: 0.4, metalness: 0.6 }),
      antennas.length,
    )
    antennas.forEach((antenna, index) => {
      const height = antenna.height * verticalExaggeration
      mastMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(antenna.x, antenna.y + height / 2, antenna.z),
        new THREE.Quaternion(),
        new THREE.Vector3(1, height, 1),
      ))
    })
    mastMesh.instanceMatrix.needsUpdate = true
    group.add(mastMesh)
  }

  // ---- 树：树干 + 树冠，两种 InstancedMesh ----
  if (trees.length > 0) {
    const trunkMesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(1.6, 2.6, 1, 6),
      new THREE.MeshStandardMaterial({ color: 0x4a3524, roughness: 0.95 }),
      trees.length,
    )
    const canopyMesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, vertexColors: false }),
      trees.length,
    )
    trees.forEach((tree, index) => {
      const trunkHeight = 11 * tree.scale * verticalExaggeration
      const crown = 8 * tree.scale * verticalExaggeration
      trunkMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(tree.x, trunkHeight / 2, tree.z),
        new THREE.Quaternion(),
        new THREE.Vector3(tree.scale, trunkHeight, tree.scale),
      ))
      canopyMesh.setMatrixAt(index, new THREE.Matrix4().compose(
        new THREE.Vector3(tree.x, trunkHeight + crown * 0.55, tree.z),
        new THREE.Quaternion(),
        new THREE.Vector3(crown, crown * 0.9, crown),
      ))
      const green = new THREE.Color().setHSL(0.27 + tree.tone * 0.06, 0.42, 0.24 + tree.tone * 0.1)
      canopyMesh.setColorAt(index, green)
    })
    trunkMesh.instanceMatrix.needsUpdate = true
    canopyMesh.instanceMatrix.needsUpdate = true
    if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true
    group.add(trunkMesh)
    group.add(canopyMesh)
  }

  return group
}

/** 释放城市里所有几何体、材质与贴图。 */
export function disposeCityScape(group: THREE.Group): void {
  group.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.geometry.dispose()
      const material = object.material
      const materials = Array.isArray(material) ? material : [material]
      materials.forEach((item) => {
        const standard = item as THREE.MeshStandardMaterial
        standard.map?.dispose()
        standard.emissiveMap?.dispose()
        item.dispose()
      })
    }
  })
}
