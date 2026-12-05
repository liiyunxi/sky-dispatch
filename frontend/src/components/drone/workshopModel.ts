/**
 * 无人机制造工坊的三维预览：按当前选型实时"攒"出一架飞机。
 *
 * <p>和 {@code droneGeometry.ts}（地图用低模）、{@code droneAssembly.ts}（固定机型的
 * 零件级解剖）不同，这里必须**参数化**：臂数、轴距、机身尺寸、桨径、电池体积、
 * 挂载的载荷模块都来自用户选型。所以几何体全部按传入尺寸现场生成。
 *
 * <p>自定义模块也在这里体现：普通模块是带语义色的挂舱，喷火模块额外长出喷嘴、
 * 燃料罐与喷嘴处的橙色光源 —— 让"自己加的功能"在画面上真的看得出来，
 * 而不是只在表格里多一行字。
 */

import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { WorkshopShape } from './workshopParts'

/** 挂到机腹/机顶的模块外形 */
export interface WorkshopModuleVisual {
  id: string
  name: string
  color: string
  /** 外形尺寸（米，宽 × 长 × 高） */
  sizeM: [number, number, number]
  shape?: WorkshopShape
  /** 是否高危功能（喷火）：加喷嘴与警示光 */
  highRisk?: boolean
}

export interface WorkshopModelInput {
  arms: number
  /** 机身中心到电机轴的距离（米） */
  podDistanceM: number
  /** 机身尺寸（米，宽 × 长 × 高） */
  bodySizeM: [number, number, number]
  /** 桨半径（米） */
  propRadiusM: number
  /** 电池体积（米，宽 × 长 × 高） */
  batterySizeM: [number, number, number]
  /** 机身主色 */
  mainColor: number
  /** 型号强调色 */
  accentColor: number
  payloads: WorkshopModuleVisual[]
  safety: WorkshopModuleVisual[]
}

export interface WorkshopDroneModel {
  root: THREE.Group
  /** 机身（不含挂载）：做轻微俯仰/横滚时只动它 */
  body: THREE.Group
  rotors: THREE.Object3D[]
  rotorDiscs: THREE.Mesh[]
}

/** 圆角盒：直边在近景里像塑料玩具，所有壳体统一带倒角 */
function rounded(w: number, h: number, d: number, radius = 0.008): RoundedBoxGeometry {
  const r = Math.max(0.001, Math.min(radius, Math.min(w, h, d) * 0.4))
  return new RoundedBoxGeometry(w, h, d, 2, r)
}

function colorOf(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = Number.parseInt(value.replace('#', ''), 16)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * 构建预览模型。
 *
 * <p>坐标约定：root 原点在地面，机身中心抬到 skid 之上；这样页面里做"起飞/悬停"
 * 只需改 root.position.y，落地时自然贴地。
 */
export function buildWorkshopDrone(input: WorkshopModelInput): WorkshopDroneModel {
  const root = new THREE.Group()
  const body = new THREE.Group()
  root.add(body)

  const [bw, bl, bh] = input.bodySizeM
  const arms = Math.max(3, input.arms)
  // 机身中心高度必须给机腹挂舱留出空间：否则重载模块会穿到地面以下
  const maxPayloadH = input.payloads.reduce((max, part) => Math.max(max, part.sizeM[2]), 0)
  const bodyY = Math.max(0.12, input.propRadiusM * 0.55, bh / 2 + maxPayloadH + 0.035)

  const graphite = new THREE.MeshStandardMaterial({
    color: input.mainColor,
    roughness: 0.42,
    metalness: 0.5,
  })
  const shell = new THREE.MeshStandardMaterial({ color: 0xdde5ee, roughness: 0.34, metalness: 0.18 })
  const accent = new THREE.MeshStandardMaterial({
    color: input.accentColor,
    roughness: 0.28,
    metalness: 0.45,
    emissive: input.accentColor,
    emissiveIntensity: 0.4,
  })
  const metal = new THREE.MeshStandardMaterial({ color: 0xb9c7d5, roughness: 0.28, metalness: 0.88 })
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b2430, roughness: 0.5, metalness: 0.4 })

  // ---- 机身：壳体 + 上盖 + 强调色腰线 ----
  const hull = new THREE.Mesh(rounded(bw, bh, bl, 0.02), graphite)
  hull.position.y = bodyY
  body.add(hull)

  const canopy = new THREE.Mesh(rounded(bw * 0.72, bh * 0.42, bl * 0.58, 0.02), shell)
  canopy.position.set(0, bodyY + bh * 0.55, -bl * 0.04)
  body.add(canopy)

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(bw * 1.02, 0.008, bl * 0.5), accent)
  stripe.position.set(0, bodyY + bh * 0.28, 0)
  body.add(stripe)

  // 电池：按选型体积摆在机顶后段（真实机器也常把电池作为可快拆模块）
  const [batW, batL, batH] = input.batterySizeM
  const battery = new THREE.Mesh(rounded(batW, batH, batL, 0.008), dark)
  battery.position.set(0, bodyY + bh * 0.5 + batH * 0.55, -bl * 0.16)
  body.add(battery)
  const batteryBand = new THREE.Mesh(new THREE.BoxGeometry(batW * 1.01, 0.006, batL * 0.18), accent)
  batteryBand.position.set(0, battery.position.y + batH * 0.1, -bl * 0.16)
  body.add(batteryBand)

  // 飞控：电池前面的小盒
  const controller = new THREE.Mesh(rounded(bw * 0.26, 0.018, bl * 0.2, 0.006), metal)
  controller.position.set(0, bodyY + bh * 0.52, bl * 0.18)
  body.add(controller)

  // ---- 机臂 / 电机 / 旋翼 ----
  const armLen = Math.max(0.04, input.podDistanceM - bw * 0.34)
  const rotors: THREE.Object3D[] = []
  const rotorDiscs: THREE.Mesh[] = []
  for (let i = 0; i < arms; i += 1) {
    const angle = Math.PI / arms + (i * Math.PI * 2) / arms
    const podX = Math.cos(angle) * input.podDistanceM
    const podZ = Math.sin(angle) * input.podDistanceM

    const arm = new THREE.Mesh(rounded(armLen, 0.018, 0.03, 0.006), graphite)
    arm.position.set(Math.cos(angle) * (armLen / 2 + bw * 0.28), bodyY - 0.01, Math.sin(angle) * (armLen / 2 + bw * 0.28))
    arm.rotation.y = -angle
    body.add(arm)

    const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.027, 0.05, 12), metal)
    pod.position.set(podX, bodyY + 0.02, podZ)
    body.add(pod)

    const rotor = new THREE.Group()
    rotor.position.set(podX, bodyY + 0.065, podZ)
    const bladeGeo = new THREE.BoxGeometry(input.propRadiusM * 2, 0.004, 0.026)
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1a222c, roughness: 0.35, metalness: 0.4 })
    const bladeA = new THREE.Mesh(bladeGeo, bladeMat)
    const bladeB = new THREE.Mesh(bladeGeo, bladeMat)
    bladeB.rotation.y = Math.PI / 2
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.016, 10), metal)
    rotor.add(bladeA, bladeB, hub)

    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(input.propRadiusM * 0.94, 28),
      new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    disc.rotation.x = -Math.PI / 2
    disc.position.y = 0.004
    rotor.add(disc)
    body.add(rotor)
    rotors.push(rotor)
    rotorDiscs.push(disc)
  }

  // ---- 起落架：两根滑橇 + 四根立柱 ----
  const skidSpread = bw * 0.36
  const skidY = 0.022
  ;[-1, 1].forEach((side) => {
    const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, bl * 1.2, 10), metal)
    skid.rotation.x = Math.PI / 2
    skid.position.set(side * skidSpread, skidY, 0)
    body.add(skid)
    ;[-1, 1].forEach((end) => {
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, Math.max(0.05, bodyY - bh * 0.5), 8), dark)
      strut.position.set(side * skidSpread, (bodyY - bh * 0.5 + skidY) / 2, end * bl * 0.36)
      body.add(strut)
    })
  })

  // ---- 云台相机：机头下方 ----
  const gimbal = new THREE.Mesh(new THREE.SphereGeometry(0.028, 16, 12), dark)
  gimbal.position.set(0, bodyY - bh * 0.55, bl * 0.44)
  body.add(gimbal)
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.018, 12), metal)
  lens.rotation.x = Math.PI / 2
  lens.position.set(0, gimbal.position.y, gimbal.position.z + 0.03)
  body.add(lens)

  // ---- 任务载荷：机腹一排挂舱 ----
  const payloadY = bodyY - bh * 0.5 - 0.02
  const gap = 0.025
  const totalW = input.payloads.reduce((sum, part) => sum + part.sizeM[0], 0) + gap * Math.max(0, input.payloads.length - 1)
  let cursor = -totalW / 2
  for (const part of input.payloads) {
    const [mw, ml, mh] = part.sizeM
    const moduleColor = new THREE.MeshStandardMaterial({
      color: colorOf(part.color, 0xd97706),
      roughness: 0.45,
      metalness: 0.3,
    })
    const mountY = payloadY - mh / 2
    const x = cursor + mw / 2
    cursor += mw + gap

    if (part.shape === 'dome') {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(Math.min(mw, mh) * 0.5, 20, 14), moduleColor)
      dome.position.set(x, mountY, bl * 0.32)
      body.add(dome)
    } else if (part.shape === 'tank') {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(mw * 0.45, mw * 0.45, mh, 18), moduleColor)
      tank.position.set(x, mountY, bl * 0.05)
      body.add(tank)
    } else if (part.shape === 'canister') {
      const canister = new THREE.Mesh(new THREE.CylinderGeometry(mw * 0.4, mw * 0.4, mh, 16), moduleColor)
      canister.position.set(x, mountY, bl * 0.1)
      body.add(canister)
    } else {
      const box = new THREE.Mesh(rounded(mw, mh, ml, 0.01), moduleColor)
      box.position.set(x, mountY, bl * 0.05)
      body.add(box)
    }

    // 喷火模块：喷嘴 + 燃料罐 + 橙色警示光（高危功能必须一眼可见）
    if (part.shape === 'nozzle' || part.highRisk) {
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.024, 0.11, 14), dark)
      nozzle.rotation.x = Math.PI / 2
      nozzle.position.set(x, mountY - mh * 0.1, bl * 0.05 + ml * 0.5 + 0.05)
      body.add(nozzle)
      const burner = new THREE.Mesh(
        new THREE.CylinderGeometry(0.012, 0.008, 0.02, 10),
        new THREE.MeshBasicMaterial({ color: 0xff7a1a }),
      )
      burner.rotation.x = Math.PI / 2
      burner.position.set(x, nozzle.position.y, nozzle.position.z + 0.06)
      body.add(burner)
      const fuel = new THREE.Mesh(new THREE.CylinderGeometry(mw * 0.28, mw * 0.28, mh * 0.65, 14), metal)
      fuel.position.set(x, mountY + mh * 0.45, bl * 0.02)
      body.add(fuel)
      const glow = new THREE.PointLight(0xff7a1a, 0.7, 0.9, 2)
      glow.position.copy(burner.position)
      body.add(glow)
    }
  }

  // ---- 安全模块：机顶挂载 ----
  let topCursor = -bw * 0.22
  for (const part of input.safety) {
    const [mw, , mh] = part.sizeM
    const moduleColor = new THREE.MeshStandardMaterial({
      color: colorOf(part.color, 0xdc2626),
      roughness: 0.5,
      metalness: 0.2,
    })
    const x = topCursor
    topCursor += mw + 0.02
    const baseY = bodyY + bh * 0.5 + mh * 0.5 + 0.01
    if (part.shape === 'canister') {
      const canister = new THREE.Mesh(new THREE.CylinderGeometry(mw * 0.4, mw * 0.4, mh, 14), moduleColor)
      canister.position.set(x, baseY, -bl * 0.3)
      body.add(canister)
    } else if (part.shape === 'dome') {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(mw * 0.5, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), moduleColor)
      dome.position.set(x, bodyY + bh * 0.5, bl * 0.3)
      body.add(dome)
    } else {
      const box = new THREE.Mesh(rounded(mw, mh, mw, 0.008), moduleColor)
      box.position.set(x, baseY, -bl * 0.3)
      body.add(box)
    }
  }

  body.traverse((object) => {
    if (object instanceof THREE.Mesh) object.castShadow = true
  })

  return { root, body, rotors, rotorDiscs }
}

/** 释放预览模型的几何与材质（光源不需要显式释放） */
export function disposeWorkshopDrone(model: WorkshopDroneModel | null): void {
  if (!model) return
  model.root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    object.geometry.dispose()
    const material = object.material
    if (Array.isArray(material)) material.forEach((item) => item.dispose())
    else material.dispose()
  })
  model.root.clear()
  model.body.clear()
}
