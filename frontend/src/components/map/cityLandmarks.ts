import * as THREE from 'three'
import {
  BUILDING_KEYS,
  BUILDING_NOMINAL_WIDTH,
  cloneGltfInstance,
  loadGltfAsset,
  type BuildingAssetKey,
} from './gltfAssets'

/**
 * 城市地标层：把 glTF 建筑放到程序化城市预留的槽位里。
 *
 * <p>为什么只放少量地标、而不是把整座城都换成 glTF：
 * <ul>
 *   <li>程序化城市有上千栋楼，glTF 每栋几十个 mesh，全量替换会让 draw call 与内存失控；</li>
 *   <li>地标只承担"近看有细节"的职责，远景楼群用实例化盒子 + 窗光反而更划算；</li>
 *   <li>槽位由 cityScape 预留（不会和程序化楼重叠），数量固定在 13 个以内。</li>
 * </ul>
 *
 * <p>实例化时**深拷贝几何与材质**：加载缓存里的模板不参与场景释放，
 * 城市重建 dispose 旧实例不会把模板资源一起释放掉。
 */

export interface LandmarkSlot {
  x: number
  z: number
  /** 绕 Y 轴旋转（弧度），让建筑不都朝同一个方向 */
  rotation: number
  /** 目标占地宽度（米），用于把模型缩放到街区尺度 */
  footprint: number
}

/** 按槽位顺序分配模型：塔楼/医院/学校等公共建筑靠中心，外围给住宅/商业，避免"一圈全是同一种楼" */
const PLACEMENT_ORDER: BuildingAssetKey[] = [
  'building-landmark',
  'building-glass-tower',
  'building-hospital',
  'building-school',
  'building-round-tower',
  'building-warehouse',
  'building-office',
  'building-mall',
  'building-residential',
  'building-glass-tower',
  'building-office',
  'building-residential',
  'building-mall',
]

/** 高模型竖直方向额外收敛：地标塔真实 135m，乘 3 会顶穿画面 */
const VERTICAL_DAMPING: Partial<Record<BuildingAssetKey, number>> = {
  'building-landmark': 0.55,
  'building-glass-tower': 0.8,
}

/**
 * 构建地标层。
 *
 * @param slots cityScape 预留的槽位
 * @param verticalExaggeration 场景竖直放大倍数（与楼群一致）
 * @returns 加载失败或没有槽位时返回 null，调用方保留程序化城市
 */
export async function buildLandmarkLayer(
  slots: LandmarkSlot[],
  verticalExaggeration: number,
): Promise<THREE.Group | null> {
  if (slots.length === 0) return null
  const group = new THREE.Group()
  group.name = 'city-landmarks'

  const templates = await Promise.all(BUILDING_KEYS.map((key) => loadGltfAsset(key)))
  const byKey = new Map<BuildingAssetKey, THREE.Group>()
  BUILDING_KEYS.forEach((key, index) => {
    const template = templates[index]
    if (template) byKey.set(key, template)
  })
  if (byKey.size === 0) return null

  slots.forEach((slot, index) => {
    // 槽位比可用模型多时循环使用；对应模型缺失则顺延到下一个
    let key = PLACEMENT_ORDER[index % PLACEMENT_ORDER.length]
    if (!byKey.has(key)) {
      key = BUILDING_KEYS.find((candidate) => byKey.has(candidate)) as BuildingAssetKey
    }
    const template = byKey.get(key)
    if (!template) return

    const nominalWidth = BUILDING_NOMINAL_WIDTH[key]
    const scaleXZ = Math.max(0.6, slot.footprint / nominalWidth)
    const damp = VERTICAL_DAMPING[key] ?? 1
    const instance = cloneGltfInstance(template)
    instance.position.set(slot.x, 0, slot.z)
    instance.rotation.y = slot.rotation
    instance.scale.set(scaleXZ, verticalExaggeration * damp, scaleXZ)
    group.add(instance)
  })

  return group.children.length > 0 ? group : null
}
