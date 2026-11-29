package com.skydispatch.config;

import com.skydispatch.domain.enums.DroneStatus;
import com.skydispatch.domain.enums.OrderStatus;
import com.skydispatch.domain.enums.TaskStatus;
import com.skydispatch.engine.SimulationRuntimeState;
import com.skydispatch.engine.SimulationService;
import com.skydispatch.repository.DeliveryOrderRepository;
import com.skydispatch.repository.DispatchTaskRepository;
import com.skydispatch.repository.DroneRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 业务指标绑定（Micrometer Gauge）。
 *
 * <p>为什么用 Gauge 而不是定时写库：
 * <ul>
 *   <li>Gauge 是"拉取时求值"，Prometheus 多久抓一次就多快更新，不产生额外写放大；</li>
 *   <li>指标本来就应该由监控系统拉取并长期保存，应用只负责暴露当前值；</li>
 *   <li>不依赖应用内的时间序列存储，多实例部署时不会各算各的。</li>
 * </ul>
 *
 * <p>端点：{@code /actuator/prometheus}（需登录，见 application.yml 与 AuthFilter）。
 * 常用查询示例：
 * <pre>
 *   sky_orders_pending             待派订单积压
 *   sky_orders_failed              失败订单数
 *   sky_tasks_active               在飞/待飞任务数
 *   sky_drones_idle                空闲无人机数
 *   sky_simulation_engine_active   引擎是否推进（0/1）
 * </pre>
 *
 * <p>注意：Gauge 求值时执行一次 count 查询。抓取间隔通常是 15~60 秒，
 * 相对仿真每拍几十条 SQL 可以忽略；若未来库表极大，应改为缓存值 + 定时刷新。
 */
@Component
public class SkyMetricsBinder {

    /** 占用运力的任务状态：与派单"忙碌判断"保持一致。 */
    private static final List<TaskStatus> ACTIVE_TASK_STATUSES = List.of(
            TaskStatus.PENDING, TaskStatus.ASSIGNED, TaskStatus.TAKEOFF,
            TaskStatus.CRUISING, TaskStatus.DELIVERING, TaskStatus.RETURNING,
            TaskStatus.CHARGING);

    private static final List<OrderStatus> PENDING_ORDER_STATUSES = List.of(
            OrderStatus.CREATED, OrderStatus.PLANNING, OrderStatus.QUEUED);

    // 显式持有引用：Micrometer 的 Gauge 对目标对象使用弱引用，
    // 虽然这些 Repository 都是单例 Bean，但显式字段更不容易在重构中被破坏
    private final DeliveryOrderRepository orderRepository;
    private final DispatchTaskRepository taskRepository;
    private final DroneRepository droneRepository;
    private final SimulationService simulationService;

    public SkyMetricsBinder(MeterRegistry registry,
                            DeliveryOrderRepository orderRepository,
                            DispatchTaskRepository taskRepository,
                            DroneRepository droneRepository,
                            SimulationService simulationService,
                            SimulationRuntimeState runtimeState) {
        this.orderRepository = orderRepository;
        this.taskRepository = taskRepository;
        this.droneRepository = droneRepository;
        this.simulationService = simulationService;

        Gauge.builder("sky.orders.pending", orderRepository,
                        repo -> repo.countByStatusIn(PENDING_ORDER_STATUSES))
                .description("待派订单数（CREATED / PLANNING / QUEUED）")
                .register(registry);

        Gauge.builder("sky.orders.failed", orderRepository,
                        repo -> repo.countByStatus(OrderStatus.FAILED))
                .description("失败订单数（可用于告警：失败数持续增长说明运力或空域出了问题）")
                .register(registry);

        Gauge.builder("sky.tasks.active", taskRepository,
                        repo -> repo.countByStatusIn(ACTIVE_TASK_STATUSES))
                .description("占用运力的任务数（待飞/在飞/返航/补能）")
                .register(registry);

        Gauge.builder("sky.drones.idle", droneRepository,
                        repo -> repo.countByStatus(DroneStatus.IDLE))
                .description("空闲无人机数（接近 0 说明运力打满）")
                .register(registry);

        Gauge.builder("sky.simulation.engine_active", runtimeState,
                        state -> state.isEngineActive() ? 1 : 0)
                .description("仿真引擎是否推进（1=推进，0=暂停）")
                .register(registry);

        Gauge.builder("sky.simulation.sim_time_seconds", simulationService,
                        service -> {
                            var run = service.currentOrNull();
                            return run == null || run.getSimTimeS() == null
                                    ? 0.0 : run.getSimTimeS().doubleValue();
                        })
                .description("当前运行的仿真时间（秒）")
                .register(registry);
    }
}
