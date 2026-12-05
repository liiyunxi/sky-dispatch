import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

/**
 * glTF 资产加载器（带缓存与失败降级）。
 *
 * <p>资产由 `scripts/build-gltf-assets.mjs` 在构建期生成，放在 `public/models/`，
 * 运行时只从本站静态目录加载，不访问第三方 CDN。
 *
 * <p>三个刻意的设计：
 * <ul>
 *   <li><b>失败返回 null</b>：资产缺失/解析失败时调用方继续用程序化模型，不能白屏；</li>
 *   <li><b>按 key 缓存 Promise</b>：同一模型只下载一次，并发请求共享同一个加载过程；</li>
 *   <li><b>返回模板而非实例</b>：调用方用 {@link cloneGltfInstance} 复制，避免一处 dispose 影响所有实例。</li>
 * </ul>
 */

export const BUILDING_KEYS = [
  'building-office',
  'building-glass-tower',
  'building-round-tower',
  'building-residential',
  'building-mall',
  'building-landmark',
  'building-hospital',
  'building-warehouse',
  'building-school',
] as const

export type BuildingAssetKey = (typeof BUILDING_KEYS)[number]
export type DroneAssetKey = 'drone-quad' | 'drone-hex' | 'drone-octo'
export type GltfAssetKey = BuildingAssetKey | DroneAssetKey

/** 各建筑模型的"名义宽度"（米）：放置时按目标 footprint 等比缩放到这个基准。 */
export const BUILDING_NOMINAL_WIDTH: Record<BuildingAssetKey, number> = {
  'building-office': 16,
  'building-glass-tower': 14,
  'building-round-tower': 14,
  'building-residential': 10,
  'building-mall': 26,
  'building-landmark': 22,
  'building-hospital': 40,
  'building-warehouse': 38,
  'building-school': 50,
}

const cache = new Map<GltfAssetKey, Promise<THREE.Group | null>>()

/** 加载模型模板；失败返回 null（不抛异常）。 */
export function loadGltfAsset(key: GltfAssetKey): Promise<THREE.Group | null> {
  const cached = cache.get(key)
  if (cached) return cached
  const url = `${import.meta.env.BASE_URL}models/${key}.glb`
  const loading = new Promise<THREE.Group | null>((resolve) => {
    new GLTFLoader().load(
      url,
      (gltf) => resolve(gltf.scene),
      undefined,
      () => {
        // 资产缺失属于可降级情况：控制台留一条 warn 方便排查，但不阻塞场景
        console.warn(`[gltf] 模型加载失败，使用程序化模型兜底: ${url}`)
        resolve(null)
      },
    )
  })
  cache.set(key, loading)
  return loading
}

/** 按机型代码选无人机资产。 */
export function droneAssetFor(modelCode?: string | null): DroneAssetKey {
  if (modelCode === 'SKY-M8') return 'drone-hex'
  if (modelCode === 'SKY-H2') return 'drone-octo'
  return 'drone-quad'
}

/**
 * 深拷贝模板，得到一份可以独立释放的实例。
 *
 * <p>几何体与材质必须逐个 clone：实例会随场景重建 / 组件卸载被 dispose，
 * 如果和缓存里的模板共用同一份资源，下一次加载拿到的就是已经被释放的对象。
 */
export function cloneGltfInstance(template: THREE.Group): THREE.Group {
  const clone = template.clone(true)
  clone.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    object.geometry = object.geometry.clone()
    const material = object.material
    object.material = Array.isArray(material)
      ? material.map((item) => item.clone())
      : material.clone()
  })
  return clone
}
