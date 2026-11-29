package com.skydispatch.service;

import com.skydispatch.domain.entity.DeliveryOrder;
import com.skydispatch.domain.enums.OrderStatus;
import com.skydispatch.dto.OpsDtos;
import com.skydispatch.repository.DeliveryOrderRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 运营闭环服务：准时率、失败归因、待处理动作与趋势。
 *
 * <p>口径说明（这几条决定了报表可信度）：
 * <ul>
 *   <li><b>准时率</b>用 {@code deliveredAt}（实际送达）而不是任务完成时间
 *       —— 任务完成包含返航，拿它和"承诺送达"比会系统性低估准时率；</li>
 *   <li><b>超时</b>指"已过承诺时间且尚未送达/未取消"，包含仍在飞和还没派的单，
 *       只统计已送达的超时会把最需要处理的积压漏掉；</li>
 *   <li><b>无承诺时间</b>的订单不计入准时率分母，避免"没承诺也算准时"。</li>
 * </ul>
 */
@Service
public class OpsService {

    private static final int MAX_WINDOW_HOURS = 168;
    private static final int MAX_ACTIONS = 20;
    private static final int TREND_HOURS = 12;
    private static final DateTimeFormatter HOUR_LABEL = DateTimeFormatter.ofPattern("HH:00");

    private final DeliveryOrderRepository orderRepository;

    public OpsService(DeliveryOrderRepository orderRepository) {
        this.orderRepository = orderRepository;
    }

    @Transactional(readOnly = true)
    public OpsDtos.Overview overview(int hours) {
        int window = Math.max(1, Math.min(MAX_WINDOW_HOURS, hours));
        Instant now = Instant.now();
        Instant since = now.minus(Duration.ofHours(window));
        List<DeliveryOrder> orders = orderRepository.findByCreatedAtAfterOrderByIdDesc(since);

        int delivered = 0;
        int failed = 0;
        int inFlight = 0;
        int pending = 0;
        int overtime = 0;
        int promisedDelivered = 0;
        int onTime = 0;
        long deliverySecondsSum = 0;
        int deliverySamples = 0;
        Map<String, Integer> reasons = new LinkedHashMap<>();
        List<OpsDtos.ActionItem> actions = new ArrayList<>();

        for (DeliveryOrder order : orders) {
            OrderStatus status = order.getStatus();
            switch (status) {
                case DELIVERED -> delivered++;
                case FAILED -> failed++;
                case ASSIGNED, IN_FLIGHT -> inFlight++;
                case CREATED, PLANNING, QUEUED -> pending++;
                default -> { /* CANCELLED 不进入任何活跃口径 */ }
            }

            // 准时率：只对已送达且设置过承诺时间的订单计算
            if (status == OrderStatus.DELIVERED && order.getExpectDeliveryAt() != null
                    && order.getDeliveredAt() != null) {
                promisedDelivered++;
                if (!order.getDeliveredAt().isAfter(order.getExpectDeliveryAt())) {
                    onTime++;
                }
            }
            // 平均配送时长：下单到实际送达
            if (status == OrderStatus.DELIVERED && order.getDeliveredAt() != null
                    && order.getCreatedAt() != null) {
                deliverySecondsSum += Duration.between(order.getCreatedAt(), order.getDeliveredAt()).getSeconds();
                deliverySamples++;
            }

            // 失败原因归因
            if (status == OrderStatus.FAILED) {
                String reason = order.getFailReason() == null || order.getFailReason().isBlank()
                        ? "未标注原因" : order.getFailReason();
                reasons.merge(reason, 1, Integer::sum);
                actions.add(action(order, "FAILED", null));
            } else if (isOvertime(order, now)) {
                overtime++;
                actions.add(action(order, "OVERTIME",
                        Duration.between(order.getExpectDeliveryAt(), now).getSeconds()));
            }
        }

        // 待处理排序：高优先级在前，其次超时更久的在前，最多 20 条
        actions.sort(Comparator
                .comparingInt((OpsDtos.ActionItem item) -> -priorityWeight(item.priority()))
                .thenComparing(item -> item.overdueSeconds() == null ? 0L : -item.overdueSeconds()));

        double onTimeRate = promisedDelivered == 0
                ? 100.0
                : Math.round(onTime * 1000.0 / promisedDelivered) / 10.0;
        Long avgSeconds = deliverySamples == 0 ? null : deliverySecondsSum / deliverySamples;

        OpsDtos.Summary summary = new OpsDtos.Summary(
                window, orders.size(), delivered, failed, inFlight, pending, overtime,
                onTimeRate, avgSeconds, actions.size());

        List<OpsDtos.ReasonCount> reasonList = reasons.entrySet().stream()
                .sorted(Map.Entry.<String, Integer>comparingByValue().reversed())
                .limit(8)
                .map(entry -> new OpsDtos.ReasonCount(entry.getKey(), entry.getValue()))
                .toList();

        return new OpsDtos.Overview(now, summary, reasonList,
                actions.stream().limit(MAX_ACTIONS).toList(), buildTrend(orders, now));
    }

    /** 超时：设了承诺时间、已过期，且订单还没送达/没取消。 */
    private boolean isOvertime(DeliveryOrder order, Instant now) {
        OrderStatus status = order.getStatus();
        if (status == OrderStatus.DELIVERED || status == OrderStatus.CANCELLED) {
            return false;
        }
        return order.getExpectDeliveryAt() != null && order.getExpectDeliveryAt().isBefore(now);
    }

    private OpsDtos.ActionItem action(DeliveryOrder order, String issue, Long overdueSeconds) {
        return new OpsDtos.ActionItem(
                order.getId(), order.getOrderNo(), order.getStatus(), order.getPriority(),
                order.getCustomerName(), issue, order.getFailReason(),
                order.getCreatedAt(), order.getExpectDeliveryAt(), overdueSeconds);
    }

    private int priorityWeight(com.skydispatch.domain.enums.Priority priority) {
        return priority == null ? 0 : priority.weight();
    }

    /**
     * 近 12 小时趋势：按小时统计新建与送达。
     *
     * <p>用内存分桶而不是 SQL date_trunc：H2（dev）与 PostgreSQL（生产）的
     * 时间函数写法不同，而这批数据本来就已经在内存里，没有必要为 12 个桶写两套 SQL。
     */
    private List<OpsDtos.TrendPoint> buildTrend(List<DeliveryOrder> orders, Instant now) {
        ZoneId zone = ZoneId.systemDefault();
        Map<String, int[]> buckets = new LinkedHashMap<>();
        // 先按时间顺序铺好 12 个空桶，保证没有订单的小时也出现在图上
        for (int i = TREND_HOURS - 1; i >= 0; i--) {
            buckets.put(now.minus(Duration.ofHours(i)).atZone(zone).format(HOUR_LABEL), new int[2]);
        }
        for (DeliveryOrder order : orders) {
            if (order.getCreatedAt() != null) {
                String label = order.getCreatedAt().atZone(zone).format(HOUR_LABEL);
                int[] bucket = buckets.get(label);
                if (bucket != null) {
                    bucket[0]++;
                }
            }
            if (order.getDeliveredAt() != null) {
                String label = order.getDeliveredAt().atZone(zone).format(HOUR_LABEL);
                int[] bucket = buckets.get(label);
                if (bucket != null) {
                    bucket[1]++;
                }
            }
        }
        return buckets.entrySet().stream()
                .map(entry -> new OpsDtos.TrendPoint(entry.getKey(), entry.getValue()[0], entry.getValue()[1]))
                .toList();
    }
}
