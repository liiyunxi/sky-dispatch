package com.skydispatch.service;

import com.skydispatch.common.BusinessException;
import com.skydispatch.domain.entity.DispatchTask;
import com.skydispatch.domain.entity.Telemetry;
import com.skydispatch.dto.TaskDtos;
import com.skydispatch.repository.DeliveryOrderRepository;
import com.skydispatch.repository.DispatchTaskRepository;
import com.skydispatch.repository.DroneRepository;
import com.skydispatch.repository.TelemetryRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;

/**
 * 任务轨迹回放：把遥测表里的采样点还原成一条可播放的航迹。
 *
 * <p>遥测按"每 N 拍一条"降采样落库，本身已经是稀疏点；这里再限制最多
 * {@value #MAX_POINTS} 个点，保证前端 SVG/图表不会因为一个长任务卡死。
 * 采样策略是等间隔抽稀并保留首尾点——回放看的是形状与趋势，不是每一拍。
 */
@Service
public class TrajectoryService {

    private static final int MAX_POINTS = 800;

    private final TelemetryRepository telemetryRepository;
    private final DispatchTaskRepository taskRepository;
    private final DroneRepository droneRepository;
    private final DeliveryOrderRepository orderRepository;

    public TrajectoryService(TelemetryRepository telemetryRepository,
                             DispatchTaskRepository taskRepository,
                             DroneRepository droneRepository,
                             DeliveryOrderRepository orderRepository) {
        this.telemetryRepository = telemetryRepository;
        this.taskRepository = taskRepository;
        this.droneRepository = droneRepository;
        this.orderRepository = orderRepository;
    }

    @Transactional(readOnly = true)
    public TaskDtos.Trajectory byTask(Long taskId) {
        DispatchTask task = taskRepository.findById(taskId)
                .orElseThrow(() -> BusinessException.notFound("任务 id=" + taskId));
        String droneCode = droneRepository.findById(task.getDroneId())
                .map(drone -> drone.getCode())
                .orElse(null);
        String orderNo = orderRepository.findById(task.getOrderId())
                .map(order -> order.getOrderNo())
                .orElse(null);

        List<Telemetry> raw = telemetryRepository.findByTaskIdOrderByIdAsc(taskId);
        List<Telemetry> sampled = downsample(raw);
        List<TaskDtos.TrajectoryPoint> points = new ArrayList<>(sampled.size());
        for (Telemetry telemetry : sampled) {
            points.add(new TaskDtos.TrajectoryPoint(
                    telemetry.getSimTimeS(), telemetry.getTs(),
                    telemetry.getLat(), telemetry.getLon(),
                    telemetry.getAltitudeM(), telemetry.getSpeedMps(),
                    telemetry.getHeadingDeg(), telemetry.getBatteryPct(),
                    telemetry.getProgressPct()));
        }
        BigDecimal start = points.isEmpty() ? null : points.get(0).simTimeS();
        BigDecimal end = points.isEmpty() ? null : points.get(points.size() - 1).simTimeS();
        return new TaskDtos.Trajectory(task.getId(), task.getTaskNo(), task.getOrderId(), orderNo,
                droneCode, start, end, points);
    }

    /** 等间隔抽稀，保留首尾点。 */
    private List<Telemetry> downsample(List<Telemetry> raw) {
        if (raw.size() <= MAX_POINTS) {
            return raw;
        }
        int step = (int) Math.ceil((double) raw.size() / MAX_POINTS);
        List<Telemetry> sampled = new ArrayList<>(MAX_POINTS + 1);
        for (int i = 0; i < raw.size(); i += step) {
            sampled.add(raw.get(i));
        }
        Telemetry last = raw.get(raw.size() - 1);
        if (sampled.get(sampled.size() - 1) != last) {
            sampled.add(last);
        }
        return sampled;
    }
}
