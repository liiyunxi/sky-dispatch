# 性能基线与构建体积预算

本文件记录**可复现的基线**，用于判断"这次改动有没有变慢/变胖"。
数字不是承诺指标，而是同一台机器上前后对比的参照。

## 1. 复测方法

### API 压测

```bash
# 后端需先启动（默认 http://localhost:8080）
node tools/load-test.mjs
node tools/load-test.mjs --concurrency 16 --duration 20
```

脚本只压**读接口**（看板 KPI、订单列表、任务列表、运营概览、审计列表），
写接口会改数据，压出来的数字不可比。输出每个端点的请求数、错误数、
平均 / p50 / p95 / max 耗时与总吞吐。

### 构建体积

```bash
cd frontend
npm run build
npm run check:bundle
```

`check:bundle` 超限会以非零码退出，CI 在构建后自动执行。
阈值可用环境变量临时覆盖：`BUDGET_MAX_FILE_KB`、`BUDGET_MAX_FILE_GZIP_KB`、`BUDGET_MAX_TOTAL_KB`。

## 2. 基线（2026-11-29）

**环境**：Windows 11、JDK 23 运行（target 21）、dev profile（H2 内存库 + 演示数据）、
后端与压测脚本同机、未启用 Python 算法服务。

### API 压测（8 并发 × 10 秒）

| 端点 | 请求数 | 错误 | 平均 ms | p50 ms | p95 ms | max ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 看板 KPI | 2498 | 0 | 7.9 | 7.6 | 11.7 | 32.4 |
| 订单列表 | 2497 | 0 | 5.1 | 4.8 | 8.1 | 24.1 |
| 任务列表 | 2497 | 0 | 10.8 | 11.0 | 16.4 | 42.1 |
| 运营概览 | 2497 | 0 | 5.1 | 4.6 | 7.7 | 99.8 |
| 审计列表 | 2497 | 0 | 3.1 | 2.7 | 5.7 | 63.1 |

合计 12,486 请求 / 10.0 秒，0 错误，吞吐约 **1,247 req/s**。

> 这是 H2 内存库 + 小数据集的结果，只适合做**回归对比**，
> 不代表 PostgreSQL 生产环境的容量规划。

### 构建体积

| 文件 | 原始 | gzip |
| --- | ---: | ---: |
| `antd-*.js` | 1516.9 KB | 465.6 KB |
| `OrbitControls-*.js`（Three.js 核心 + OrbitControls，DroneMap/DronesView/制造工坊共享） | 624.8 KB | 158.5 KB |
| `echarts-*.js` | 522.3 KB | 178.7 KB |
| `leaflet-*.js` | 146.1 KB | 42.3 KB |
| `DronesView-*.js` | 94.1 KB | 36.8 KB |

合计 **3,615 KB / gzip 1,115 KB**（40 个文件）。

> `public/models/*.glb` 为 12 个 glTF 资产（9 建筑 + 3 无人机，含内嵌程序化贴图），
> 合计约 1.15 MB，按需加载（不进 JS 包）：建筑地标只在立体视图首次出现时请求，
> 无人机模型只在打开 3D 抽屉 / 进入立体视图时请求。
>
> 制造工坊是独立路由分包（约 49 KB JS + 9 KB CSS），不进入看板首屏；
> 它的 Three.js 依赖与立体视图共用同一个 `OrbitControls` 共享块。

预算阈值：单文件 1700 KB、单文件 gzip 550 KB、总量 5000 KB。

## 3. 已知瓶颈与后续方向

| 观察 | 说明 | 方向 |
| --- | --- | --- |
| `antd` 单块约 1.5 MB | 全量引入 Ant Design Vue；当前走的是 Vite 自动分包 | 按需引入或 `unplugin-vue-components` 自动导入 |
| Three.js 共享块约 625 KB | Three 核心 + OrbitControls；由态势地图、机队 3D 抽屉与制造工坊共享 | 已是共享分包；可进一步把 Three 做预加载策略或升级按需引入 |
| 任务列表 p95 高于订单列表 | 任务表字段多、含进度与能耗 | 加索引或做列表专用投影 |
| 压测为同机 | 网络与 TLS 成本未计入 | 上线前在真实网关后复测一次 |
