#!/usr/bin/env node
/**
 * 生成项目自用的 glTF（.glb）资产：9 种建筑 + 3 种无人机。
 *
 * 为什么自己生成而不是下载第三方模型包：
 *   - 许可干净：资产由本项目代码生成，不引入额外署名/分发限制；
 *   - 可复现：同一份脚本在任何机器上生成完全一致的文件，便于 code review 与回归；
 *   - 体积可控：低模 + 程序化贴图（窗格/砖缝/金属拉丝/碳纤维），每个模型几十到一百多 KB。
 *
 * 贴图同样是"程序化"的：Node 里没有 Canvas，脚本用像素数组自写 PNG，
 * 再用一个极简的假 Canvas 喂给 GLTFExporter，最终把贴图嵌进 .glb 里 ——
 * 运行时不额外请求图片，也没有第三方素材许可问题。
 *
 * 约定（运行时加载必须遵守）：
 *   - 单位：米；建筑底部在 y=0，水平中心在原点；无人机底部 y=0、机头朝 +Z；
 *   - 建筑按"真实米制"建模，进场景时由调用方按 footprint 缩放、竖直方向乘场景放大倍数；
 *   - 无人机旋翼节点命名为 rotor_1 .. rotor_N（绕本地 Y 轴自转），运行时据此做旋翼动画；
 *     机腹货舱命名为 cargo_pod，机队页的抓货动画会把它隐藏（货物由动画单独生成）。
 *
 * 用法：cd frontend && node scripts/build-gltf-assets.mjs
 * 产物：frontend/public/models/*.glb（随仓库提交，运行时不联网）
 */
import * as THREE from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

// GLTFExporter 在二进制输出时用 FileReader 把 Blob 读成 ArrayBuffer；Node 没有这个 API
globalThis.FileReader = class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((buffer) => {
      this.result = buffer
      this.onloadend?.()
    })
  }
}

// ---------------------------------------------------------------------------
// 贴图导出：像素数组 → PNG → 假 Canvas（GLTFExporter 要求 image 来自 canvas）
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/** 把 RGBA 像素编码成 PNG（8bit、无滤波、zlib 压缩）。 */
function encodePng(image) {
  const { width, height, data } = image
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** 只实现 GLTFExporter 用到的三个方法：getContext / toBlob / width / height。 */
class ExportCanvas {
  constructor() {
    this.width = 1
    this.height = 1
    this._image = null
  }

  getContext() {
    const canvas = this
    return {
      translate() {},
      scale() {},
      putImageData(image) {
        canvas._image = image
      },
      drawImage() {},
    }
  }

  toBlob(callback, type) {
    callback(new Blob([encodePng(this._image)], { type }))
  }
}

globalThis.document = { createElement: () => new ExportCanvas() }
globalThis.ImageData = class {
  constructor(data, width, height) {
    this.data = data
    this.width = width
    this.height = height
  }
}

// ---------------------------------------------------------------------------
// 程序化贴图：固定种子 → 每次生成的贴图逐像素一致
// ---------------------------------------------------------------------------

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models')

/** 固定种子的伪随机数（与 frontend 的 cityScape 同一套算法，便于跨端复现）。 */
function mulberry32(seed) {
  let value = seed >>> 0
  return () => {
    value = (value + 0x6d2b79f5) >>> 0
    let t = value
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function setPixel(pixels, width, x, y, r, g, b, a = 255) {
  const i = (y * width + x) * 4
  pixels[i] = Math.max(0, Math.min(255, Math.round(r)))
  pixels[i + 1] = Math.max(0, Math.min(255, Math.round(g)))
  pixels[i + 2] = Math.max(0, Math.min(255, Math.round(b)))
  pixels[i + 3] = a
}

function fillRect(pixels, width, x, y, w, h, color, alpha = 1) {
  const [r, g, b] = color
  const x0 = Math.max(0, Math.round(x))
  const y0 = Math.max(0, Math.round(y))
  const x1 = Math.min(width, Math.round(x + w))
  const y1 = Math.min(pixels.length / 4 / width, Math.round(y + h))
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const i = (py * width + px) * 4
      if (alpha >= 1) {
        pixels[i] = Math.round(r)
        pixels[i + 1] = Math.round(g)
        pixels[i + 2] = Math.round(b)
      } else {
        pixels[i] = Math.round(pixels[i] * (1 - alpha) + r * alpha)
        pixels[i + 1] = Math.round(pixels[i + 1] * (1 - alpha) + g * alpha)
        pixels[i + 2] = Math.round(pixels[i + 2] * (1 - alpha) + b * alpha)
      }
      pixels[i + 3] = 255
    }
  }
}

/**
 * 包一层 DataTexture。
 *
 * <p>{@code flipY = false} 是必须的：GLTFExporter 对 DataTexture 的翻转是通过
 * canvas 的 translate/scale 实现的，而 putImageData 不受变换影响；关掉 flipY 后
 * "第 0 行 = 图片顶部"与 glTF 的 UV 约定一致。
 */
function makeTexture(width, height, pixels, repeat = 1) {
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.flipY = false
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(repeat, repeat)
  texture.needsUpdate = true
  return texture
}

/**
 * 玻璃幕墙：12×16 块玻璃 + 竖梃；随机点亮少量暖光/冷光窗。
 * 返回 { map, emissive } 两张贴图：自发光贴图只有亮窗，避免整面墙发灰。
 */
function buildGlassFacade() {
  const size = 256
  const rng = mulberry32(0x51a55)
  const map = new Uint8Array(size * size * 4)
  const emissive = new Uint8Array(size * size * 4)

  // 底色：上亮下暗的天空反射
  for (let y = 0; y < size; y++) {
    const t = y / size
    const r = 58 - t * 36
    const g = 86 - t * 50
    const b = 112 - t * 64
    for (let x = 0; x < size; x++) {
      setPixel(map, size, x, y, r, g, b)
      setPixel(emissive, size, x, y, 0, 0, 0)
    }
  }

  const cols = 12
  const rows = 16
  const cw = size / cols
  const ch = size / rows
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = col * cw + 2
      const y = row * ch + 2
      const w = cw - 4
      const h = ch - 4
      const roll = rng()
      let color
      let glow = false
      if (roll < 0.1) {
        color = [255, 214, 160] // 暖光办公室
        glow = true
      } else if (roll < 0.16) {
        color = [188, 228, 255] // 冷光
        glow = true
      } else if (roll < 0.32) {
        color = [104, 142, 170] // 高反光玻璃
      } else {
        const shade = 24 + rng() * 22
        color = [shade, shade + 18, shade + 34]
      }
      fillRect(map, size, x, y, w, h, color)
      // 每块玻璃上沿一条高光，远看有连续的"反光带"
      fillRect(map, size, x, y, w, 1, [206, 226, 240])
      if (glow) fillRect(emissive, size, x, y, w, h, color, 0.85)
    }
  }
  return { map: makeTexture(size, size, map), emissive: makeTexture(size, size, emissive) }
}

/**
 * 横向窗带：一排 8 块窗，用于楼层的几何窗带（办公楼/医院/学校）。
 *
 * @param litRatio 亮窗比例：暖光窗带（住宅/学校）比冷光窗带（办公）更"有人"
 */
function buildWindowStrip(seed, frameColor, paneColor, litColor, litRatio) {
  const width = 256
  const height = 64
  const rng = mulberry32(seed)
  const map = new Uint8Array(width * height * 4)
  const emissive = new Uint8Array(width * height * 4)
  fillRect(map, width, 0, 0, width, height, frameColor)
  fillRect(emissive, width, 0, 0, width, height, [0, 0, 0])

  const panels = 4
  const pw = width / panels
  for (let i = 0; i < panels; i++) {
    const x = i * pw + 3
    const y = 6
    const w = pw - 6
    const h = height - 12
    const lit = rng() < litRatio
    const tint = lit ? litColor : paneColor
    const shade = 0.9 + rng() * 0.2
    fillRect(map, width, x, y, w, h, tint.map((c) => Math.round(c * shade)))
    // 玻璃反光横线
    fillRect(map, width, x, y + h * 0.32, w, 2, [225, 238, 248])
    if (lit) fillRect(emissive, width, x, y, w, h, tint, 0.8)
  }
  return { map: makeTexture(width, height, map), emissive: makeTexture(width, height, emissive) }
}

/** 混凝土：细颗粒 + 模板横线 + 低频水渍。 */
function buildConcrete(seed) {
  const size = 128
  const rng = mulberry32(seed)
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const formwork = y % 32 === 0 ? -14 : 0
    for (let x = 0; x < size; x++) {
      const value = 232 + (rng() - 0.5) * 16 + formwork
      setPixel(pixels, size, x, y, value, value, value)
    }
  }
  // 低频污渍：半径 6–22px 的软斑
  for (let i = 0; i < 14; i++) {
    const cx = rng() * size
    const cy = rng() * size
    const radius = 6 + rng() * 16
    const strength = 10 + rng() * 14
    for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(size, cy + radius); y++) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(size, cx + radius); x++) {
        const d = Math.hypot(x - cx, y - cy) / radius
        if (d > 1) continue
        const i2 = (y * size + x) * 4
        const delta = -strength * (1 - d) * 0.5
        pixels[i2] = Math.max(0, pixels[i2] + delta)
        pixels[i2 + 1] = Math.max(0, pixels[i2 + 1] + delta)
        pixels[i2 + 2] = Math.max(0, pixels[i2 + 2] + delta)
      }
    }
  }
  return makeTexture(size, size, pixels, 3)
}

/** 砖墙：错缝砖块 + 砂浆缝（贴图接近灰白，由材质色染成砖红）。 */
function buildBrick(seed) {
  const size = 128
  const rng = mulberry32(seed)
  const pixels = new Uint8Array(size * size * 4)
  fillRect(pixels, size, 0, 0, size, size, [238, 234, 228])

  const rows = 16
  const brickH = size / rows
  const brickW = 32
  for (let row = 0; row < rows; row++) {
    const offset = row % 2 === 0 ? 0 : -brickW / 2
    for (let x = offset; x < size; x += brickW) {
      const shade = 200 + rng() * 26
      fillRect(pixels, size, x + 1, row * brickH + 1, brickW - 2, brickH - 2,
        [shade, shade - 4, shade - 8])
    }
  }
  return makeTexture(size, size, pixels, 2)
}

/** 金属：横向拉丝 + 偶发高光条。 */
function buildMetal(seed) {
  const size = 64
  const rng = mulberry32(seed)
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    const rowBase = 232 + (rng() - 0.5) * 10
    for (let x = 0; x < size; x++) {
      const scratch = rng() < 0.03 ? 10 : 0
      const value = rowBase + (rng() - 0.5) * 6 + scratch
      setPixel(pixels, size, x, y, value, value + 2, value + 5)
    }
  }
  return makeTexture(size, size, pixels, 2)
}

/** 碳纤维：2×2 斜纹编织（无人机机身/机臂/桨叶）。 */
function buildCarbon(seed) {
  const size = 64
  const cell = 8
  const rng = mulberry32(seed)
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const col = Math.floor(x / cell)
      const row = Math.floor(y / cell)
      let value = (col + row) % 4 < 2 ? 62 : 44
      if (x % cell === 0 || y % cell === 0) value += 16
      value += (rng() - 0.5) * 6
      setPixel(pixels, size, x, y, value, value + 3, value + 8)
    }
  }
  return makeTexture(size, size, pixels, 4)
}

/** 坡屋顶：瓦片错缝 + 风化痕迹（贴图接近灰白，由材质色染成砖红/蓝灰）。 */
function buildRoof(seed) {
  const size = 128
  const rng = mulberry32(seed)
  const pixels = new Uint8Array(size * size * 4)
  fillRect(pixels, size, 0, 0, size, size, [214, 214, 214])

  const rows = 16
  const rowH = size / rows
  const tileW = 16
  for (let row = 0; row < rows; row++) {
    const offset = row % 2 === 0 ? 0 : -tileW / 2
    for (let x = offset; x < size; x += tileW) {
      const shade = 198 + rng() * 24
      fillRect(pixels, size, x + 1, row * rowH + 1, tileW - 2, rowH - 2,
        [shade, shade, shade])
    }
    // 每排瓦片下沿压深一度，远看有层次
    fillRect(pixels, size, 0, (row + 1) * rowH - 1, size, 1, [170, 170, 170])
  }
  return makeTexture(size, size, pixels, 3)
}

const TEX = {
  glass: buildGlassFacade(),
  windowCool: buildWindowStrip(0x2c00, [22, 32, 44], [44, 72, 96], [170, 222, 255], 0.42),
  windowWarm: buildWindowStrip(0x6a00, [34, 30, 26], [78, 66, 52], [255, 206, 148], 0.55),
  concrete: buildConcrete(0x1234),
  brick: buildBrick(0x5678),
  metal: buildMetal(0x9abc),
  carbon: buildCarbon(0xdef0),
  roof: buildRoof(0x2468),
}

// ---------------------------------------------------------------------------
// 材质：贴图 + PBR 参数。所有贴图都嵌在 .glb 里，运行时不额外请求图片
// ---------------------------------------------------------------------------
const MAT = {
  glass: new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.35,
    roughness: 0.25,
    map: TEX.glass.map,
    emissiveMap: TEX.glass.emissive,
    emissive: 0xffffff,
    emissiveIntensity: 0.55,
  }),
  windowCool: new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.25,
    roughness: 0.35,
    map: TEX.windowCool.map,
    emissiveMap: TEX.windowCool.emissive,
    emissive: 0xffffff,
    emissiveIntensity: 0.9,
  }),
  windowWarm: new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.45,
    map: TEX.windowWarm.map,
    emissiveMap: TEX.windowWarm.emissive,
    emissive: 0xffffff,
    emissiveIntensity: 0.9,
  }),
  frame: new THREE.MeshStandardMaterial({
    color: 0xa8b9c9, metalness: 0.8, roughness: 0.35, map: TEX.metal,
  }),
  concrete: new THREE.MeshStandardMaterial({
    color: 0x8d99a6, roughness: 0.85, metalness: 0.06, map: TEX.concrete,
  }),
  wallWarm: new THREE.MeshStandardMaterial({
    color: 0xc4ad94, roughness: 0.9, metalness: 0.03, map: TEX.concrete,
  }),
  // 医院：浅色外墙 + 红色标识；学校：砖红外墙；仓库：压型钢板 + 蓝灰屋面
  wallLight: new THREE.MeshStandardMaterial({
    color: 0xdde6ee, roughness: 0.8, metalness: 0.05, map: TEX.concrete,
  }),
  wallSteel: new THREE.MeshStandardMaterial({
    color: 0xb7c3cd, roughness: 0.55, metalness: 0.35, map: TEX.metal,
  }),
  brick: new THREE.MeshStandardMaterial({
    color: 0xa65a45, roughness: 0.85, metalness: 0.04, map: TEX.brick,
  }),
  roofBlue: new THREE.MeshStandardMaterial({
    color: 0x3c6a8c, roughness: 0.7, metalness: 0.2, map: TEX.roof,
  }),
  white: new THREE.MeshStandardMaterial({ color: 0xf5f7fa, roughness: 0.65 }),
  signRed: new THREE.MeshStandardMaterial({
    color: 0xb3261e, roughness: 0.45, emissive: 0xff3b30, emissiveIntensity: 0.75,
  }),
  roofRed: new THREE.MeshStandardMaterial({
    color: 0x8d4a38, roughness: 0.88, map: TEX.roof,
  }),
  roofGrey: new THREE.MeshStandardMaterial({
    color: 0x6d7b8a, roughness: 0.8, metalness: 0.15, map: TEX.roof,
  }),
  metal: new THREE.MeshStandardMaterial({
    color: 0xb9c7d5, metalness: 0.85, roughness: 0.3, map: TEX.metal,
  }),
  dark: new THREE.MeshStandardMaterial({ color: 0x1b2430, metalness: 0.45, roughness: 0.5 }),
  carbon: new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.5,
    roughness: 0.45,
    map: TEX.carbon,
    emissive: 0x1b2430,
    emissiveIntensity: 0.15,
  }),
  cargo: new THREE.MeshStandardMaterial({ color: 0xd6a23a, roughness: 0.7, metalness: 0.1 }),
  accent: new THREE.MeshStandardMaterial({ color: 0x1677ff, roughness: 0.4, metalness: 0.35 }),
  beacon: new THREE.MeshBasicMaterial({ color: 0xff3b30 }),
  sign: new THREE.MeshStandardMaterial({
    color: 0x2a1c0c, roughness: 0.4, emissive: 0xff9d3c, emissiveIntensity: 1.6,
  }),
}

// ---------------------------------------------------------------------------
// 建模小工具：y 一律表示"底部高度"，避免每个零件手算半高
// ---------------------------------------------------------------------------
function addBox(parent, w, h, d, material, x, y, z, name) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material)
  mesh.position.set(x, y + h / 2, z)
  if (name) mesh.name = name
  parent.add(mesh)
  return mesh
}

function addCylinder(parent, radiusTop, radiusBottom, height, segments, material, x, y, z, name) {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments),
    material,
  )
  mesh.position.set(x, y + height / 2, z)
  if (name) mesh.name = name
  parent.add(mesh)
  return mesh
}

function addCone(parent, radius, height, segments, material, x, y, z, name) {
  const mesh = new THREE.Mesh(new THREE.ConeGeometry(radius, height, segments), material)
  mesh.position.set(x, y + height / 2, z)
  if (name) mesh.name = name
  parent.add(mesh)
  return mesh
}

/**
 * 按"每块玻璃约 1.2m"把窗格贴图沿水平方向重复。
 *
 * <p>窗格贴图里有 4 块玻璃；如果整张图固定铺满一个 2m 的小窗，窗格会被压成条纹。
 * 这里按构件的实际长度重算 UV，小窗显示 4 块、24m 长的窗带显示 20 块，密度才一致。
 */
function repeatWindowUV(geometry, length) {
  const repeat = Math.max(1, Math.round(length / 4.8))
  if (repeat === 1) return
  const uv = geometry.attributes.uv
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * repeat)
  uv.needsUpdate = true
}

/** 窗：与 addBox 相同，但按长度重算水平 UV，避免小窗被贴图压成条纹。 */
function addWindowBox(parent, w, h, d, material, x, y, z, name) {
  const mesh = addBox(parent, w, h, d, material, x, y, z, name)
  repeatWindowUV(mesh.geometry, Math.max(w, d))
  return mesh
}

/** 四面环绕的横向窗带（办公楼/玻璃塔的楼层线） */
function addWindowBands(parent, width, depth, fromY, floors, floorHeight, mat, inset = 0.06) {
  for (let i = 0; i < floors; i++) {
    const y = fromY + i * floorHeight
    // 前后两面（沿 X）
    addWindowBox(parent, width - inset * 2, floorHeight * 0.52, 0.18, mat, 0, y, depth / 2 + 0.02)
    addWindowBox(parent, width - inset * 2, floorHeight * 0.52, 0.18, mat, 0, y, -depth / 2 - 0.02)
    // 左右两面（沿 Z）
    addWindowBox(parent, 0.18, floorHeight * 0.52, depth - inset * 2, mat, width / 2 + 0.02, y, 0)
    addWindowBox(parent, 0.18, floorHeight * 0.52, depth - inset * 2, mat, -width / 2 - 0.02, y, 0)
  }
}

// ---------------------------------------------------------------------------
// 建筑模型
// ---------------------------------------------------------------------------

/** 写字楼：横向窗带 + 屋顶女儿墙/设备 + 入口雨棚 */
function buildOffice() {
  const group = new THREE.Group()
  const W = 16
  const D = 12
  const H = 40

  addBox(group, W + 1.6, 1.2, D + 1.6, MAT.concrete, 0, 0, 0)          // 基座
  addBox(group, W, H, D, MAT.concrete, 0, 1.2, 0)                        // 主体
  addWindowBands(group, W, D, 4.2, 9, 3.8, MAT.windowCool)

  // 屋顶女儿墙
  const wallY = 1.2 + H
  addBox(group, W, 1.3, 0.35, MAT.frame, 0, wallY, D / 2 - 0.18)
  addBox(group, W, 1.3, 0.35, MAT.frame, 0, wallY, -D / 2 + 0.18)
  addBox(group, 0.35, 1.3, D, MAT.frame, W / 2 - 0.18, wallY, 0)
  addBox(group, 0.35, 1.3, D, MAT.frame, -W / 2 + 0.18, wallY, 0)
  // 屋顶设备
  addBox(group, 4.2, 1.8, 3.2, MAT.metal, -3.4, wallY + 0.1, -1.6)
  addBox(group, 3.2, 1.4, 2.6, MAT.metal, 3.6, wallY + 0.1, 1.2)
  addCylinder(group, 1.1, 1.1, 2.4, 10, MAT.metal, 1.0, wallY + 0.1, -2.6)

  // 入口：门厅 + 雨棚
  addBox(group, 6, 3.4, 0.5, MAT.glass, 0, 1.2, D / 2 + 0.2)
  addBox(group, 8.4, 0.32, 3.2, MAT.frame, 0, 4.7, D / 2 + 1.5)

  return group
}

/** 玻璃幕墙塔：竖向框料 + 退台上段 + 屋顶机房 + 天线 */
function buildGlassTower() {
  const group = new THREE.Group()
  const W = 14
  const D = 14
  const H = 70

  addBox(group, W + 3, 4, D + 3, MAT.concrete, 0, 0, 0)                 // 基座
  addBox(group, W, H, D, MAT.glass, 0, 4, 0)                            // 玻璃主体

  // 竖向框料：每面 5 根，形成幕墙分格
  for (let i = -2; i <= 2; i++) {
    addBox(group, 0.22, H, 0.22, MAT.frame, (i * W) / 4.6, 4, D / 2 + 0.06)
    addBox(group, 0.22, H, 0.22, MAT.frame, (i * W) / 4.6, 4, -D / 2 - 0.06)
    addBox(group, 0.22, H, 0.22, MAT.frame, W / 2 + 0.06, 4, (i * D) / 4.6)
    addBox(group, 0.22, H, 0.22, MAT.frame, -W / 2 - 0.06, 4, (i * D) / 4.6)
  }
  // 横向层线
  for (let y = 12; y < H; y += 8) {
    addBox(group, W + 0.2, 0.28, D + 0.2, MAT.frame, 0, 4 + y, 0)
  }

  // 退台上段
  const upperH = 14
  addBox(group, W * 0.72, upperH, D * 0.72, MAT.glass, 0, 4 + H, 0)
  addBox(group, W * 0.74, 0.3, D * 0.74, MAT.frame, 0, 4 + H + upperH, 0)
  // 屋顶机房 + 天线
  addBox(group, 5, 3, 5, MAT.metal, 0, 4 + H + upperH, 0)
  addCylinder(group, 0.16, 0.24, 12, 8, MAT.metal, 0, 4 + H + upperH + 3, 0)

  return group
}

/** 圆柱塔：环形窗带 + 锥形塔冠 */
function buildRoundTower() {
  const group = new THREE.Group()
  const R = 7
  const H = 60

  addCylinder(group, R + 2, R + 3, 5, 24, MAT.concrete, 0, 0, 0)
  addCylinder(group, R, R, H, 24, MAT.glass, 0, 5, 0)
  // 环形窗带：略大于塔身的薄环（圆柱 UV 绕一圈，按周长重算水平重复）
  for (let y = 10; y < H; y += 7) {
    const band = addCylinder(group, R + 0.12, R + 0.12, 0.7, 24, MAT.windowCool, 0, 5 + y, 0)
    repeatWindowUV(band.geometry, 2 * Math.PI * (R + 0.12))
  }
  // 塔冠
  addCone(group, R + 0.6, 9, 24, MAT.roofGrey, 0, 5 + H, 0)
  addCylinder(group, 0.2, 0.3, 10, 8, MAT.metal, 0, 5 + H + 9, 0)

  return group
}

/** 住宅：坡屋顶 + 窗 + 阳台 + 门厅 + 烟囱 */
function buildResidential() {
  const group = new THREE.Group()
  const W = 10
  const D = 8
  const H = 12

  addBox(group, W, H, D, MAT.wallWarm, 0, 0, 0)
  // 四坡屋顶：底面外接圆半径 = 半宽 × √2，旋转 45° 后对齐全楼
  const roof = new THREE.Mesh(new THREE.ConeGeometry((W * 0.55) * Math.SQRT2, 4.6, 4), MAT.roofRed)
  roof.rotation.y = Math.PI / 4
  roof.position.y = H + 2.3
  group.add(roof)
  addBox(group, 0.9, 2.6, 0.9, MAT.roofGrey, W * 0.28, H + 1.2, -D * 0.22)   // 烟囱

  // 正面窗（3 层 × 2 列）与阳台
  for (let floor = 0; floor < 3; floor++) {
    for (let col = -1; col <= 1; col += 2) {
      addWindowBox(group, 1.4, 1.3, 0.16, MAT.windowWarm, col * 2.6, 2.2 + floor * 3.4, D / 2 + 0.03)
    }
    if (floor > 0) {
      addBox(group, 4.2, 0.22, 1.2, MAT.frame, 0, 2.2 + floor * 3.4 - 0.5, D / 2 + 0.62)
      for (let i = -3; i <= 3; i++) {
        addBox(group, 0.06, 0.8, 0.06, MAT.frame, i * 0.62, 2.2 + floor * 3.4 - 0.3, D / 2 + 1.18)
      }
    }
  }
  // 门厅 + 雨棚
  addBox(group, 2.6, 2.6, 0.4, MAT.dark, 0, 0, D / 2 + 0.15)
  addBox(group, 3.6, 0.22, 1.8, MAT.roofGrey, 0, 2.9, D / 2 + 0.95)

  return group
}

/** 商业裙楼：大面积玻璃幕墙 + 雨棚 + 屋顶招牌 */
function buildMall() {
  const group = new THREE.Group()
  const W = 26
  const D = 20
  const H = 10

  addBox(group, W, H, D, MAT.concrete, 0, 0, 0)
  // 正面玻璃幕墙（自发光偏冷，像商场灯光）
  addBox(group, W - 2, H - 3, 0.5, MAT.glass, 0, 1.4, D / 2 + 0.1)
  addWindowBox(group, W - 3, 1.4, 0.6, MAT.windowCool, 0, 6.6, D / 2 + 0.2)
  // 入口雨棚
  addBox(group, 12, 0.35, 3.4, MAT.frame, 0, 4.6, D / 2 + 1.7)
  // 屋顶招牌
  addBox(group, 9, 2.2, 0.5, MAT.sign, 0, H, -D / 2 + 0.6)
  addBox(group, 0.3, 2.4, 0.3, MAT.metal, -4.2, H, -D / 2 + 0.6)
  addBox(group, 0.3, 2.4, 0.3, MAT.metal, 4.2, H, -D / 2 + 0.6)
  // 屋顶设备
  addBox(group, 5, 1.6, 3.4, MAT.metal, -7, H, 2)
  addCylinder(group, 1.3, 1.3, 2.2, 10, MAT.metal, 7, H, 2.4)

  return group
}

/** 地标塔：底座 + 细塔身 + 观景层 + 尖顶 */
function buildLandmark() {
  const group = new THREE.Group()

  addCylinder(group, 11, 13, 9, 20, MAT.concrete, 0, 0, 0)
  addCylinder(group, 5.2, 7.2, 88, 16, MAT.glass, 0, 9, 0)
  // 观景层
  addCylinder(group, 8.6, 8.6, 6, 16, MAT.glass, 0, 62, 0)
  addCylinder(group, 8.8, 8.8, 0.6, 16, MAT.frame, 0, 68, 0)
  // 上段收细
  addCylinder(group, 2.6, 4.4, 26, 16, MAT.glass, 0, 69, 0)
  addCone(group, 2.8, 20, 16, MAT.roofGrey, 0, 95, 0)
  addCylinder(group, 0.18, 0.3, 16, 8, MAT.metal, 0, 115, 0)

  return group
}

/**
 * 医院：双翼主楼 + 红色十字 + 屋顶停机坪。
 *
 * <p>识别特征刻意做成"远远一眼就能认出来"：浅色外墙 + 正面红十字 +
 * 屋顶停机坪上的 H 标识。这三样东西在俯视（立体视图的默认机位）下也都在。
 */
function buildHospital() {
  const group = new THREE.Group()
  const W = 24
  const D = 16
  const H = 24

  addBox(group, W + 2, 1.2, D + 2, MAT.concrete, 0, 0, 0)          // 基座
  addBox(group, W, H, D, MAT.wallLight, 0, 1.2, 0)                  // 主楼
  addWindowBands(group, W, D, 4.8, 6, 3.1, MAT.windowCool)

  // 两翼：住院部左右展开，窗带手动排（addWindowBands 只按原点居中）
  const wingX = W / 2 + 4
  ;[-1, 1].forEach((side) => {
    const cx = side * wingX
    addBox(group, 8, 18, 12, MAT.wallLight, cx, 1.2, 0)
    for (let floor = 0; floor < 5; floor++) {
      const y = 4 + floor * 3.2
      addWindowBox(group, 5.6, 1.5, 0.16, MAT.windowCool, cx, y, 6.05)
      addWindowBox(group, 5.6, 1.5, 0.16, MAT.windowCool, cx, y, -6.05)
    }
  })

  // 门厅 + 雨棚
  addBox(group, 8, 4.6, 0.6, MAT.glass, 0, 1.2, D / 2 + 0.2)
  addBox(group, 11, 0.35, 3.6, MAT.frame, 0, 6.4, D / 2 + 1.5)

  // 正面红十字（竖 + 横）
  addBox(group, 2.6, 7.2, 0.4, MAT.signRed, 0, 12, D / 2 + 0.25)
  addBox(group, 7.2, 2.6, 0.4, MAT.signRed, 0, 14.3, D / 2 + 0.25)

  // 屋顶停机坪 + H 标识
  const padY = 1.2 + H
  addCylinder(group, 7, 7, 0.6, 24, MAT.roofGrey, 0, padY, 0)
  addBox(group, 0.9, 4, 0.4, MAT.white, -1.3, padY + 0.6, 0)
  addBox(group, 0.9, 4, 0.4, MAT.white, 1.3, padY + 0.6, 0)
  addBox(group, 3.5, 0.9, 0.4, MAT.white, 0, padY + 2.1, 0)
  // 屋顶设备放在停机坪两侧
  addBox(group, 4, 1.8, 3, MAT.metal, -9, padY + 0.2, -4)
  addBox(group, 3, 1.4, 2.6, MAT.metal, 9, padY + 0.2, -4)

  return group
}

/**
 * 仓库：大跨度厂房 + 双坡屋顶 + 装卸月台 + 货堆。
 *
 * <p>低矮、长条、锯齿感的分缝与卷帘门，与周边高层形成强烈的高度对比 ——
 * 这正是"配送中心"在城市天际线里的样子。
 */
function buildWarehouse() {
  const group = new THREE.Group()
  const W = 38
  const D = 22
  const H = 10

  addBox(group, W + 1, 0.8, D + 1, MAT.concrete, 0, 0, 0)          // 地坪
  addBox(group, W, H, D, MAT.wallSteel, 0, 0.8, 0)                  // 主体

  // 压型钢板竖向分缝（正面）
  for (let i = -8; i <= 8; i++) {
    addBox(group, 0.22, H, 0.12, MAT.frame, i * 2.2, 0.8, D / 2 + 0.05)
  }

  // 双坡屋顶：两块斜板拼成屋脊
  const rise = 3.2
  const slope = Math.atan2(rise, W / 2)
  const slabLen = Math.hypot(W / 2, rise) + 0.6
  ;[-1, 1].forEach((side) => {
    const slab = new THREE.Mesh(new THREE.BoxGeometry(slabLen, 0.35, D + 1.4), MAT.roofBlue)
    slab.position.set(side * (W / 4), 0.8 + H + rise / 2, 0)
    slab.rotation.z = -side * slope
    group.add(slab)
  })
  // 屋脊采光带
  addWindowBox(group, W * 0.7, 0.25, 2, MAT.windowCool, 0, 0.8 + H + rise, 0)

  // 装卸月台 + 雨棚
  addBox(group, W * 0.92, 1.2, 4, MAT.concrete, 0, 0, D / 2 + 2.2)
  addBox(group, W * 0.92, 0.3, 5, MAT.frame, 0, 8, D / 2 + 2.6)
  // 卷帘门
  ;[-12, -4, 4, 12].forEach((x) => {
    addBox(group, 5, 6, 0.2, MAT.dark, x, 0.8, D / 2 + 0.08)
  })

  // 侧面货堆：装卸中的托盘
  ;[-1, 1].forEach((side) => {
    addBox(group, 3.2, 2.4, 3.2, MAT.cargo, side * (W / 2 - 3), 0, D / 2 + 5.5)
    addBox(group, 2.6, 1.8, 2.6, MAT.cargo, side * (W / 2 - 3), 2.4, D / 2 + 5.5)
    addBox(group, 2.2, 1.4, 2.2, MAT.cargo, side * (W / 2 - 5.6), 0, D / 2 + 5.2)
  })

  // 仓库招牌
  addBox(group, 8, 2, 0.4, MAT.sign, -W / 2 + 7, 0.8 + H - 2.6, D / 2 + 0.2)

  return group
}

/**
 * 学校：主教学楼 + 钟楼 + 两翼（体育馆/食堂）。
 *
 * <p>用砖红外墙与暖色窗光，与医院（冷白）、仓库（钢灰）区分；
 * 钟楼做得足够高，俯视时也能从楼群里认出来。
 */
function buildSchool() {
  const group = new THREE.Group()
  const W = 26
  const D = 12
  const H = 14

  addBox(group, W, H, D, MAT.brick, 0, 0, 0)                        // 主教学楼
  addBox(group, W + 0.6, 0.4, D + 0.6, MAT.roofGrey, 0, H, 0)       // 屋顶压顶

  // 主楼窗：四层，前后两面
  for (let floor = 0; floor < 4; floor++) {
    const y = 1.6 + floor * 3.2
    for (let col = -5; col <= 5; col++) {
      addWindowBox(group, 2, 1.6, 0.16, MAT.windowWarm, col * 2.2, y, D / 2 + 0.03)
      addWindowBox(group, 2, 1.6, 0.16, MAT.windowWarm, col * 2.2, y, -D / 2 - 0.03)
    }
  }

  // 两翼：左体育馆（进深更大）、右食堂
  const wingX = W / 2 + 6
  addBox(group, 12, 9, 16, MAT.wallWarm, -wingX, 0, 0)
  addBox(group, 12, 9, 12, MAT.wallWarm, wingX, 0, 0)
  addBox(group, 12.8, 0.4, 16.8, MAT.roofBlue, -wingX, 9, 0)
  addBox(group, 12.8, 0.4, 12.8, MAT.roofBlue, wingX, 9, 0)
  // 翼楼窗带（朝向正面）
  ;[-1, 1].forEach((side) => {
    const cx = side * wingX
    const halfD = side < 0 ? 8 : 6
    for (let floor = 0; floor < 2; floor++) {
      addWindowBox(group, 8, 1.6, 0.16, MAT.windowCool, cx, 2.4 + floor * 3.4, halfD + 0.05)
    }
  })

  // 钟楼：前脸与主楼齐平，从屋顶继续向上长
  const towerZ = D / 2 - 3
  addBox(group, 6, 21, 6, MAT.brick, 0, 0, towerZ)
  // 四坡尖顶：底面外接圆半径 = 半宽 × √2，旋转 45° 后与塔身对齐
  const spire = addCone(group, 6 * 0.55 * Math.SQRT2, 5, 4, MAT.roofRed, 0, 21, towerZ)
  spire.rotation.y = Math.PI / 4
  // 钟面：扁平圆柱 + 两根指针
  const clock = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 0.3, 20), MAT.white)
  clock.rotation.x = Math.PI / 2
  clock.position.set(0, 17.4, towerZ + 3.1)
  group.add(clock)
  addBox(group, 0.22, 1.4, 0.12, MAT.dark, 0, 17.4, towerZ + 3.3)
  addBox(group, 1.1, 0.2, 0.12, MAT.dark, 0.45, 17.4, towerZ + 3.3)

  // 门厅 + 台阶
  addBox(group, 8, 4, 0.5, MAT.glass, 0, 0, D / 2 + 0.1)
  addBox(group, 9.6, 0.4, 2.4, MAT.frame, 0, 4.2, D / 2 + 1.1)

  return group
}

// ---------------------------------------------------------------------------
// 无人机模型：旋翼节点命名 rotor_1..N（绕本地 Y 轴自转）
// ---------------------------------------------------------------------------

/**
 * 生成一架多旋翼。
 *
 * @param arms 旋翼数量（4/6/8）
 * @param podDistance 机身中心到电机的水平距离（米）
 */
function buildDrone(arms, podDistance) {
  const group = new THREE.Group()
  const bodyW = 0.32 + arms * 0.045
  const bodyH = 0.14 + arms * 0.012
  const bodyD = 0.4 + arms * 0.04

  // 机身 + 顶盖（碳纤维蒙皮：斜纹在近景可见）
  addBox(group, bodyW, bodyH, bodyD, MAT.carbon, 0, 0.08, 0)
  addBox(group, bodyW * 0.78, 0.05, bodyD * 0.72, MAT.accent, 0, 0.08 + bodyH, 0)
  // 电池仓（顶部隆起）
  addBox(group, bodyW * 0.52, 0.07, bodyD * 0.5, MAT.metal, 0, 0.08 + bodyH + 0.05, -0.03)

  // 机臂 + 电机 + 旋翼
  for (let i = 0; i < arms; i++) {
    const angle = (Math.PI * 2 * i) / arms + Math.PI / arms
    const podX = Math.cos(angle) * podDistance
    const podZ = Math.sin(angle) * podDistance

    // 机臂：从机身指向电机，绕 Y 旋转到对应角度
    const arm = new THREE.Mesh(new THREE.BoxGeometry(podDistance * 0.96, 0.05, 0.06), MAT.carbon)
    arm.position.set(podX / 2, 0.11, podZ / 2)
    arm.rotation.y = -angle
    group.add(arm)

    // 电机座
    addCylinder(group, 0.055, 0.065, 0.1, 10, MAT.metal, podX, 0.14, podZ)

    // 旋翼：扁长条，绕本地 Y 旋转（命名让运行时能找到）
    const rotor = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.012, 0.055), MAT.carbon)
    rotor.name = `rotor_${i + 1}`
    rotor.position.set(podX, 0.25, podZ)
    group.add(rotor)
  }

  // 起落架：两根纵向滑橇 + 四根立柱
  const skidSpread = bodyW * 0.42
  ;[-1, 1].forEach((side) => {
    addBox(group, 0.04, 0.04, bodyD * 1.15, MAT.metal, side * skidSpread, 0.0, 0)
    ;[-1, 1].forEach((end) => {
      addBox(group, 0.035, 0.12, 0.035, MAT.metal,
        side * skidSpread, 0.04, end * bodyD * 0.45)
    })
  })

  // 云台相机（机头下方）
  addCylinder(group, 0.05, 0.05, 0.06, 10, MAT.dark, 0, 0.02, bodyD / 2 - 0.04)
  addCylinder(group, 0.032, 0.032, 0.05, 10, MAT.glass, 0, 0.02, bodyD / 2 + 0.01)

  // 货箱（机腹）：命名 cargo_pod，机队页做"抓取货物"演示时会被隐藏
  const cargoPod = addBox(group, 0.24, 0.16, 0.24, MAT.cargo, 0, -0.16, 0)
  cargoPod.name = 'cargo_pod'

  // 防撞灯：机头红、机尾绿
  addBox(group, 0.03, 0.03, 0.03, MAT.beacon, 0, 0.08, bodyD / 2 + 0.02)
  addBox(group, 0.03, 0.03, 0.03, new THREE.MeshBasicMaterial({ color: 0x2fd6a5 }), 0, 0.08, -bodyD / 2 - 0.02)

  return group
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------
const exporter = new GLTFExporter()

async function exportModel(name, root) {
  const scene = new THREE.Scene()
  scene.name = name
  scene.add(root)
  const result = await exporter.parseAsync(scene, { binary: true, onlyVisible: true })
  const buffer = Buffer.from(result)
  writeFileSync(join(OUT_DIR, `${name}.glb`), buffer)
  console.log(`  ${name}.glb  ${(buffer.length / 1024).toFixed(1)} KB`)
}

const MODELS = [
  ['building-office', buildOffice],
  ['building-glass-tower', buildGlassTower],
  ['building-round-tower', buildRoundTower],
  ['building-residential', buildResidential],
  ['building-mall', buildMall],
  ['building-landmark', buildLandmark],
  ['building-hospital', buildHospital],
  ['building-warehouse', buildWarehouse],
  ['building-school', buildSchool],
  ['drone-quad', () => buildDrone(4, 0.5)],
  ['drone-hex', () => buildDrone(6, 0.62)],
  ['drone-octo', () => buildDrone(8, 0.78)],
]

mkdirSync(OUT_DIR, { recursive: true })
console.log(`生成 glTF 资产到 ${OUT_DIR}`)
for (const [name, factory] of MODELS) {
  await exportModel(name, factory())
}
console.log('完成。')
