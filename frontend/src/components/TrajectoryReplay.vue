<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { PauseCircleOutlined, PlayCircleOutlined, StepBackwardOutlined } from '@ant-design/icons-vue'
import type { TaskTrajectory, TrajectoryPoint } from '@/api'

/**
 * 任务轨迹回放：把遥测采样点画成"航线 + 高度/电量曲线"，并可逐点播放。
 *
 * <p>用 SVG 而不是地图瓦片：回放关心的是航迹形状、爬升/下降与电量变化，
 * 不依赖底图网络；也避免再引入一个 Leaflet 实例与实时看板抢资源。
 */
const props = defineProps<{ trajectory: TaskTrajectory }>()

const points = computed<TrajectoryPoint[]>(() => props.trajectory.points ?? [])
const cursor = ref(0)
const playing = ref(false)
const speed = ref(4)
const speedOptions = [1, 2, 4, 8].map((value) => ({ value, label: `${value}x` }))
let timer: number | null = null

const MAP_W = 760
const MAP_H = 280
const PAD = 34

const bounds = computed(() => {
  const list = points.value
  if (!list.length) return null
  const lats = list.map((point) => point.lat)
  const lons = list.map((point) => point.lon)
  const minLat = Math.min(...lats)
  const maxLat = Math.max(...lats)
  const minLon = Math.min(...lons)
  const maxLon = Math.max(...lons)
  return {
    minLat,
    maxLat,
    minLon,
    maxLon,
    latSpan: Math.max(1e-6, maxLat - minLat),
    lonSpan: Math.max(1e-6, maxLon - minLon),
  }
})

function mapX(lon: number): number {
  const b = bounds.value
  if (!b) return PAD
  return PAD + ((lon - b.minLon) / b.lonSpan) * (MAP_W - PAD * 2)
}

function mapY(lat: number): number {
  const b = bounds.value
  if (!b) return MAP_H - PAD
  return MAP_H - PAD - ((lat - b.minLat) / b.latSpan) * (MAP_H - PAD * 2)
}

const routePoints = computed(() =>
  points.value.map((point) => `${mapX(point.lon).toFixed(1)},${mapY(point.lat).toFixed(1)}`).join(' '),
)

const traveledPoints = computed(() =>
  points.value
    .slice(0, Math.max(1, cursor.value + 1))
    .map((point) => `${mapX(point.lon).toFixed(1)},${mapY(point.lat).toFixed(1)}`)
    .join(' '),
)

const current = computed(() => {
  if (!points.value.length) return null
  return points.value[Math.min(cursor.value, points.value.length - 1)]
})

// ---------------------------------------------------------------------------
// 高度 / 电量剖面
// ---------------------------------------------------------------------------

const CHART_W = 760
const CHART_H = 110
const CHART_PAD = 26

const maxAltitude = computed(() =>
  Math.max(1, ...points.value.map((point) => Number(point.altitudeM ?? 0))),
)

const chart = computed(() => {
  const list = points.value
  if (list.length < 2) return null
  const innerW = CHART_W - CHART_PAD * 2
  const innerH = CHART_H - CHART_PAD
  const x = (index: number) => CHART_PAD + (index / (list.length - 1)) * innerW
  const yAlt = (altitude: number) => CHART_PAD + innerH - (altitude / Math.max(1, maxAltitude.value)) * innerH
  const yBat = (battery: number) => CHART_PAD + innerH - (battery / 100) * innerH
  return {
    altitude: list
      .map((point, index) => `${x(index).toFixed(1)},${yAlt(Number(point.altitudeM ?? 0)).toFixed(1)}`)
      .join(' '),
    battery: list
      .map((point, index) => `${x(index).toFixed(1)},${yBat(Number(point.batteryPct ?? 0)).toFixed(1)}`)
      .join(' '),
    cursorX: x(cursor.value),
    innerW,
    innerH,
  }
})

// ---------------------------------------------------------------------------
// 统计与播放
// ---------------------------------------------------------------------------

function haversineMeters(a: TrajectoryPoint, b: TrajectoryPoint): number {
  const earthRadius = 6371008.8
  const dLat = ((b.lat - a.lat) * Math.PI) / 180
  const dLon = ((b.lon - a.lon) * Math.PI) / 180
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(h)))
}

const totalDistanceM = computed(() => {
  let total = 0
  for (let i = 1; i < points.value.length; i++) {
    total += haversineMeters(points.value[i - 1], points.value[i])
  }
  return total
})

const maxSpeed = computed(() =>
  Math.max(0, ...points.value.map((point) => Number(point.speedMps ?? 0))),
)

const batteryDrop = computed(() => {
  const list = points.value
  if (!list.length) return 0
  return Math.max(0, Number(list[0].batteryPct ?? 0) - Number(list[list.length - 1].batteryPct ?? 0))
})

const durationS = computed(() => {
  const list = points.value
  if (list.length < 2) return 0
  return Math.max(0, Number(list[list.length - 1].simTimeS ?? 0) - Number(list[0].simTimeS ?? 0))
})

function simClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

function stopPlayback(): void {
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
  playing.value = false
}

function startPlayback(): void {
  if (points.value.length < 2) return
  if (cursor.value >= points.value.length - 1) cursor.value = 0
  playing.value = true
  timer = window.setInterval(() => {
    cursor.value = Math.min(points.value.length - 1, cursor.value + speed.value)
    if (cursor.value >= points.value.length - 1) stopPlayback()
  }, 300)
}

function togglePlayback(): void {
  if (playing.value) stopPlayback()
  else startPlayback()
}

function restart(): void {
  stopPlayback()
  cursor.value = 0
  startPlayback()
}

watch(
  () => props.trajectory.taskId,
  () => {
    stopPlayback()
    cursor.value = 0
  },
)

onUnmounted(stopPlayback)
</script>

<template>
  <div class="trajectory-replay">
    <div class="trajectory-head">
      <div class="trajectory-title">
        <span class="title-sigil" />
        <span class="text-mono">{{ trajectory.taskNo }}</span>
        <span class="title-order">{{ trajectory.orderNo ?? `订单 #${trajectory.orderId}` }}</span>
        <span class="title-drone">{{ trajectory.droneCode ?? '—' }}</span>
      </div>
      <span class="point-count text-mono">{{ points.length }} 个采样点</span>
    </div>

    <div class="trajectory-stats">
      <div><em>轨迹里程</em><strong>{{ (totalDistanceM / 1000).toFixed(2) }} km</strong></div>
      <div><em>飞行时长</em><strong>{{ simClock(durationS) }}</strong></div>
      <div><em>最高高度</em><strong>{{ maxAltitude.toFixed(0) }} m</strong></div>
      <div><em>最高速度</em><strong>{{ maxSpeed.toFixed(1) }} m/s</strong></div>
      <div><em>电量消耗</em><strong>{{ batteryDrop.toFixed(0) }}%</strong></div>
    </div>

    <template v-if="points.length >= 2">
      <!-- 航线 -->
      <div class="map-wrap">
        <svg class="route-svg" :viewBox="`0 0 ${MAP_W} ${MAP_H}`" role="img" aria-label="任务航线">
          <defs>
            <linearGradient id="traj-line" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stop-color="#1677ff" />
              <stop offset="100%" stop-color="#38e8ff" />
            </linearGradient>
          </defs>
          <rect x="0" y="0" :width="MAP_W" :height="MAP_H" class="map-bg" />
          <g class="map-grid">
            <line v-for="i in 7" :key="`v${i}`" :x1="(MAP_W / 7) * i" y1="0" :x2="(MAP_W / 7) * i" :y2="MAP_H" />
            <line v-for="i in 4" :key="`h${i}`" x1="0" :y1="(MAP_H / 4) * i" :x2="MAP_W" :y2="(MAP_H / 4) * i" />
          </g>
          <polyline :points="routePoints" class="route-path" />
          <polyline :points="traveledPoints" class="route-path traveled" />
          <circle
            v-if="points[0]"
            :cx="mapX(points[0]?.lon ?? 0)"
            :cy="mapY(points[0]?.lat ?? 0)"
            r="5"
            class="marker-start"
          />
          <circle
            v-if="points[points.length - 1]"
            :cx="mapX(points[points.length - 1]?.lon ?? 0)"
            :cy="mapY(points[points.length - 1]?.lat ?? 0)"
            r="5"
            class="marker-end"
          />
          <circle
            v-if="current"
            :cx="mapX(current.lon)"
            :cy="mapY(current.lat)"
            r="6"
            class="marker-current"
          />
        </svg>
        <div class="map-legend">
          <span><i class="dot start" />起点</span>
          <span><i class="dot end" />终点</span>
          <span><i class="dot current" />当前</span>
        </div>
      </div>

      <!-- 高度 / 电量剖面 -->
      <div v-if="chart" class="chart-wrap">
        <svg class="profile-svg" :viewBox="`0 0 ${CHART_W} ${CHART_H}`" role="img" aria-label="高度与电量剖面">
          <line :x1="CHART_PAD" :y1="CHART_H - CHART_PAD + 18" :x2="CHART_W - CHART_PAD" :y2="CHART_H - CHART_PAD + 18" class="chart-axis" />
          <polyline :points="chart.altitude" class="alt-line" />
          <polyline :points="chart.battery" class="battery-line" />
          <line :x1="chart.cursorX" :y1="CHART_PAD - 8" :x2="chart.cursorX" :y2="CHART_H - CHART_PAD + 18" class="chart-cursor" />
          <text :x="4" :y="CHART_PAD + 4" class="chart-label">高度</text>
          <text :x="4" :y="CHART_H - CHART_PAD + 14" class="chart-label">电量</text>
        </svg>
        <div class="chart-legend">
          <span><i class="line alt" />高度（0~{{ maxAltitude.toFixed(0) }}m）</span>
          <span><i class="line battery" />电量（0~100%）</span>
        </div>
      </div>

      <!-- 播放控制 -->
      <div class="play-controls">
        <a-button type="primary" shape="circle" @click="togglePlayback">
          <template #icon>
            <PauseCircleOutlined v-if="playing" />
            <PlayCircleOutlined v-else />
          </template>
        </a-button>
        <a-button size="small" @click="restart">
          <template #icon><StepBackwardOutlined /></template>
          从头
        </a-button>
        <a-select v-model:value="speed" size="small" :options="speedOptions" style="width: 80px" />
        <input v-model.number="cursor" type="range" :min="0" :max="points.length - 1" class="time-range" />
        <span class="play-time text-mono">
          T+{{ simClock(Number(current?.simTimeS ?? 0)) }} · {{ cursor + 1 }}/{{ points.length }}
        </span>
      </div>

      <div v-if="current" class="current-facts text-mono">
        <span>高度 {{ Number(current.altitudeM ?? 0).toFixed(1) }} m</span>
        <span>速度 {{ Number(current.speedMps ?? 0).toFixed(1) }} m/s</span>
        <span>电量 {{ Number(current.batteryPct ?? 0).toFixed(1) }}%</span>
        <span>进度 {{ Number(current.progressPct ?? 0).toFixed(0) }}%</span>
      </div>
    </template>

    <a-empty v-else description="该任务还没有遥测采样点（可能尚未起飞或未开启遥测落库）" />
  </div>
</template>

<style scoped>
.trajectory-replay {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.trajectory-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.trajectory-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: #d9f6ff;
}

.title-sigil {
  width: 5px;
  height: 5px;
  background: #38e8ff;
  box-shadow: 0 0 8px rgba(56, 232, 255, 0.9);
  transform: rotate(45deg);
}

.title-order,
.title-drone {
  padding-left: 8px;
  font-size: 11px;
  color: rgba(150, 199, 232, 0.65);
  border-left: 1px solid rgba(56, 232, 255, 0.18);
}

.point-count {
  font-size: 10px;
  color: rgba(150, 199, 232, 0.5);
}

.trajectory-stats {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}

.trajectory-stats div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px 8px;
  border: 1px solid rgba(56, 232, 255, 0.12);
  background: rgba(8, 21, 35, 0.55);
}

.trajectory-stats em {
  font-size: 9px;
  font-style: normal;
  color: rgba(150, 199, 232, 0.5);
}

.trajectory-stats strong {
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 12px;
  font-weight: 600;
  color: #dffbff;
}

.map-wrap {
  position: relative;
  overflow: hidden;
  border: 1px solid rgba(56, 232, 255, 0.14);
}

.route-svg {
  display: block;
  width: 100%;
  height: 280px;
}

.map-bg {
  fill: rgba(5, 16, 27, 0.85);
}

.map-grid line {
  stroke: rgba(56, 232, 255, 0.06);
  stroke-width: 1;
}

.route-path {
  fill: none;
  stroke: rgba(56, 232, 255, 0.18);
  stroke-width: 2;
  stroke-dasharray: 4 4;
}

.route-path.traveled {
  stroke: url(#traj-line);
  stroke-width: 2.6;
  stroke-dasharray: none;
  filter: drop-shadow(0 0 5px rgba(56, 232, 255, 0.65));
}

.marker-start {
  fill: #2fd6a5;
  stroke: #06111d;
  stroke-width: 1.5;
}

.marker-end {
  fill: #fa8c16;
  stroke: #06111d;
  stroke-width: 1.5;
}

.marker-current {
  fill: #eafcff;
  stroke: #38e8ff;
  stroke-width: 2;
  filter: drop-shadow(0 0 6px rgba(56, 232, 255, 0.9));
}

.map-legend {
  position: absolute;
  left: 10px;
  bottom: 8px;
  display: flex;
  gap: 12px;
  font-size: 10px;
  color: rgba(150, 199, 232, 0.6);
}

.map-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.dot.start {
  background: #2fd6a5;
}
.dot.end {
  background: #fa8c16;
}
.dot.current {
  background: #eafcff;
  box-shadow: 0 0 6px #38e8ff;
}

.chart-wrap {
  border: 1px solid rgba(56, 232, 255, 0.12);
  background: rgba(8, 21, 35, 0.4);
}

.profile-svg {
  display: block;
  width: 100%;
  height: 110px;
}

.chart-axis {
  stroke: rgba(56, 232, 255, 0.18);
  stroke-width: 1;
}

.alt-line {
  fill: none;
  stroke: #38e8ff;
  stroke-width: 1.4;
  opacity: 0.85;
}

.battery-line {
  fill: none;
  stroke: #2fd6a5;
  stroke-width: 1.4;
  opacity: 0.85;
}

.chart-cursor {
  stroke: #ffe0b0;
  stroke-width: 1;
  stroke-dasharray: 3 3;
}

.chart-label {
  fill: rgba(150, 199, 232, 0.45);
  font-size: 9px;
}

.chart-legend {
  display: flex;
  gap: 14px;
  padding: 0 8px 6px;
  font-size: 10px;
  color: rgba(150, 199, 232, 0.55);
}

.chart-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.line {
  display: inline-block;
  width: 14px;
  height: 2px;
}

.line.alt {
  background: #38e8ff;
}
.line.battery {
  background: #2fd6a5;
}

.play-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.time-range {
  flex: 1 1 200px;
  accent-color: #38e8ff;
}

.play-time {
  flex: 0 0 auto;
  font-size: 11px;
  color: #9ff0ff;
}

.current-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 10px;
  color: rgba(159, 240, 255, 0.8);
}

@media (max-width: 720px) {
  .trajectory-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
