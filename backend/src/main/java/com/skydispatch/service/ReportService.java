package com.skydispatch.service;

import com.skydispatch.domain.entity.DeliveryOrder;
import com.skydispatch.domain.entity.DispatchTask;
import com.skydispatch.domain.entity.Drone;
import com.skydispatch.domain.entity.EventLog;
import com.skydispatch.domain.entity.Telemetry;
import com.skydispatch.repository.DeliveryOrderRepository;
import com.skydispatch.repository.DispatchTaskRepository;
import com.skydispatch.repository.DroneRepository;
import com.skydispatch.repository.EventLogRepository;
import com.skydispatch.repository.TelemetryRepository;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Slice;
import org.springframework.stereotype.Service;

import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * 报表导出服务：把遥测、事件、任务清单导成 CSV。
 *
 * <p><b>为什么改成流式</b>：原来的实现用 {@code StringBuilder} 拼完整张表再一次返回，
 * 内存占用随数据量线性增长——任务表几万行、遥测表几十万行时，
 * 一次导出就可能把堆撑爆（表现为接口超时或 OOM）。
 * 现在改成「游标分页查询 → 立即写入输出流 → flush」，任意大小都只占一页内存。
 *
 * <p>游标分页（{@code id > lastId}）而不是 offset 翻页：
 * offset 越翻越慢，导出百万行会退化成全表反复扫描。
 *
 * <p>两个仍保留的工程细节：
 * <ol>
 *   <li>文件开头加 UTF-8 BOM（{@code \uFEFF}），否则 Excel 打开中文会乱码；</li>
 *   <li>所有字段都做 CSV 转义（含逗号、引号、换行时用双引号包裹），
 *       否则客户名称里一个逗号就会把整张表的列错位。</li>
 * </ol>
 */
@Service
public class ReportService {

    /** UTF-8 BOM，让 Excel 正确识别中文编码。 */
    private static final String BOM = "\uFEFF";
    /** 每页行数：太小会增加往返，太大则失去流式意义。 */
    private static final int TASK_PAGE_SIZE = 500;
    private static final int TELEMETRY_PAGE_SIZE = 1000;
    private static final int EVENT_PAGE_SIZE = 1000;
    /** 不传 taskId 时的事件导出上限，与原有语义保持一致。 */
    private static final int RECENT_EVENT_LIMIT = 200;

    private final TelemetryRepository telemetryRepository;
    private final EventLogRepository eventLogRepository;
    private final DispatchTaskRepository taskRepository;
    private final DeliveryOrderRepository orderRepository;
    private final DroneRepository droneRepository;

    public ReportService(TelemetryRepository telemetryRepository,
                         EventLogRepository eventLogRepository,
                         DispatchTaskRepository taskRepository,
                         DeliveryOrderRepository orderRepository,
                         DroneRepository droneRepository) {
        this.telemetryRepository = telemetryRepository;
        this.eventLogRepository = eventLogRepository;
        this.taskRepository = taskRepository;
        this.orderRepository = orderRepository;
        this.droneRepository = droneRepository;
    }

    /** 某任务的遥测轨迹 CSV：按 id 游标分页，边查边写。 */
    public void writeTelemetryCsv(Long taskId, OutputStream output) throws IOException {
        BufferedWriter writer = newWriter(output);
        writer.write("id,taskId,droneId,ts,simTimeS,stepIndex,lat,lon,altitudeM,speedMps,headingDeg,batteryPct,progressPct\n");
        long lastId = 0L;
        while (true) {
            Slice<Telemetry> page = telemetryRepository.findByTaskIdAndIdGreaterThanOrderByIdAsc(
                    taskId, lastId, PageRequest.of(0, TELEMETRY_PAGE_SIZE));
            List<Telemetry> rows = page.getContent();
            if (rows.isEmpty()) {
                break;
            }
            for (Telemetry t : rows) {
                writer.write(nullSafe(t.getId()));
                writer.write(',');
                writer.write(nullSafe(t.getTaskId()));
                writer.write(',');
                writer.write(nullSafe(t.getDroneId()));
                writer.write(',');
                writer.write(nullSafe(t.getTs()));
                writer.write(',');
                writer.write(nullSafe(t.getSimTimeS()));
                writer.write(',');
                writer.write(nullSafe(t.getStepIndex()));
                writer.write(',');
                writer.write(nullSafe(t.getLat()));
                writer.write(',');
                writer.write(nullSafe(t.getLon()));
                writer.write(',');
                writer.write(nullSafe(t.getAltitudeM()));
                writer.write(',');
                writer.write(nullSafe(t.getSpeedMps()));
                writer.write(',');
                writer.write(nullSafe(t.getHeadingDeg()));
                writer.write(',');
                writer.write(nullSafe(t.getBatteryPct()));
                writer.write(',');
                writer.write(nullSafe(t.getProgressPct()));
                writer.write('\n');
            }
            writer.flush();
            lastId = rows.get(rows.size() - 1).getId();
            if (!page.hasNext()) {
                break;
            }
        }
        writer.flush();
    }

    /**
     * 事件时间线 CSV。
     *
     * <p>传 taskId 时按任务游标分页全量导出；不传时保持"最近 200 条"的语义
     * （全量导出事件表在生产上通常是几十万行，不应该由一个按钮触发）。
     */
    public void writeEventsCsv(Long taskId, OutputStream output) throws IOException {
        BufferedWriter writer = newWriter(output);
        writer.write("id,ts,simTimeS,taskId,orderId,droneId,eventType,severity,message\n");
        if (taskId == null) {
            List<EventLog> recent = eventLogRepository.findTop200ByOrderByTsDesc().stream()
                    .limit(RECENT_EVENT_LIMIT)
                    // 侧栏查询是倒序，导出改回时间正序，方便 Excel 里按时间阅读
                    .sorted((a, b) -> Long.compare(a.getId(), b.getId()))
                    .toList();
            for (EventLog e : recent) {
                writeEventRow(writer, e);
            }
            writer.flush();
            return;
        }
        long lastId = 0L;
        while (true) {
            Slice<EventLog> page = eventLogRepository.findByTaskIdAndIdGreaterThanOrderByIdAsc(
                    taskId, lastId, PageRequest.of(0, EVENT_PAGE_SIZE));
            List<EventLog> rows = page.getContent();
            if (rows.isEmpty()) {
                break;
            }
            for (EventLog e : rows) {
                writeEventRow(writer, e);
            }
            writer.flush();
            lastId = rows.get(rows.size() - 1).getId();
            if (!page.hasNext()) {
                break;
            }
        }
        writer.flush();
    }

    /** 任务清单 CSV：按 id 游标分页，每页批量补齐订单号，避免 N+1。 */
    public void writeTasksCsv(OutputStream output) throws IOException {
        BufferedWriter writer = newWriter(output);
        writer.write("id,taskNo,orderNo,droneCode,strategy,status,progressPct,"
                + "plannedDistanceM,actualDistanceM,plannedEnergyWh,consumedEnergyWh,"
                + "batteryStartPct,batteryEndPct,assignedAt,startedAt,finishedAt,durationS,failReason\n");
        // 机队规模小（几十架），一次查出机身编号；任务量大，按页游标
        Map<Long, String> droneCodes = droneRepository.findAll().stream()
                .collect(Collectors.toMap(Drone::getId, Drone::getCode, (a, b) -> a));
        long lastId = 0L;
        while (true) {
            Slice<DispatchTask> page = taskRepository.findByIdGreaterThanOrderByIdAsc(
                    lastId, PageRequest.of(0, TASK_PAGE_SIZE));
            List<DispatchTask> rows = page.getContent();
            if (rows.isEmpty()) {
                break;
            }
            Map<Long, String> orderNos = orderNoMap(rows);
            for (DispatchTask t : rows) {
                writer.write(nullSafe(t.getId()));
                writer.write(',');
                writer.write(escape(t.getTaskNo()));
                writer.write(',');
                writer.write(escape(orderNos.get(t.getOrderId())));
                writer.write(',');
                writer.write(escape(droneCodes.get(t.getDroneId())));
                writer.write(',');
                writer.write(escape(t.getStrategy()));
                writer.write(',');
                writer.write(nullSafe(t.getStatus()));
                writer.write(',');
                writer.write(nullSafe(t.getProgressPct()));
                writer.write(',');
                writer.write(nullSafe(t.getPlannedDistanceM()));
                writer.write(',');
                writer.write(nullSafe(t.getActualDistanceM()));
                writer.write(',');
                writer.write(nullSafe(t.getPlannedEnergyWh()));
                writer.write(',');
                writer.write(nullSafe(t.getConsumedEnergyWh()));
                writer.write(',');
                writer.write(nullSafe(t.getBatteryStartPct()));
                writer.write(',');
                writer.write(nullSafe(t.getBatteryEndPct()));
                writer.write(',');
                writer.write(nullSafe(t.getAssignedAt()));
                writer.write(',');
                writer.write(nullSafe(t.getStartedAt()));
                writer.write(',');
                writer.write(nullSafe(t.getFinishedAt()));
                writer.write(',');
                writer.write(nullSafe(t.getDurationS()));
                writer.write(',');
                writer.write(escape(t.getFailReason()));
                writer.write('\n');
            }
            writer.flush();
            lastId = rows.get(rows.size() - 1).getId();
            if (!page.hasNext()) {
                break;
            }
        }
        writer.flush();
    }

    private void writeEventRow(BufferedWriter writer, EventLog e) throws IOException {
        writer.write(nullSafe(e.getId()));
        writer.write(',');
        writer.write(nullSafe(e.getTs()));
        writer.write(',');
        writer.write(nullSafe(e.getSimTimeS()));
        writer.write(',');
        writer.write(nullSafe(e.getTaskId()));
        writer.write(',');
        writer.write(nullSafe(e.getOrderId()));
        writer.write(',');
        writer.write(nullSafe(e.getDroneId()));
        writer.write(',');
        writer.write(escape(e.getEventType()));
        writer.write(',');
        writer.write(nullSafe(e.getSeverity()));
        writer.write(',');
        writer.write(escape(e.getMessage()));
        writer.write('\n');
    }

    /** 一页任务的订单号映射：一条 IN 查询补齐，避免逐条 findById。 */
    private Map<Long, String> orderNoMap(List<DispatchTask> tasks) {
        List<Long> orderIds = tasks.stream()
                .map(DispatchTask::getOrderId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .toList();
        if (orderIds.isEmpty()) {
            return Map.of();
        }
        Map<Long, String> map = new HashMap<>();
        for (DeliveryOrder order : orderRepository.findAllById(orderIds)) {
            map.put(order.getId(), order.getOrderNo());
        }
        return map;
    }

    private BufferedWriter newWriter(OutputStream output) throws IOException {
        BufferedWriter writer = new BufferedWriter(
                new OutputStreamWriter(output, StandardCharsets.UTF_8));
        writer.write(BOM);
        return writer;
    }

    private String nullSafe(Object value) {
        if (value == null) {
            return "";
        }
        if (value instanceof BigDecimal decimal) {
            return decimal.toPlainString();
        }
        return value.toString();
    }

    /** CSV 字段转义：含逗号/引号/换行时用双引号包裹，内部引号翻倍。 */
    private String escape(String value) {
        if (value == null || value.isEmpty()) {
            return "";
        }
        boolean needQuote = value.indexOf(',') >= 0 || value.indexOf('"') >= 0
                || value.indexOf('\n') >= 0 || value.indexOf('\r') >= 0;
        if (!needQuote) {
            return value;
        }
        return '"' + value.replace("\"", "\"\"") + '"';
    }
}
