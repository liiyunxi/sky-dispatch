package com.skydispatch.dto;

import com.skydispatch.domain.enums.OrderStatus;
import com.skydispatch.domain.enums.Priority;

import java.time.Instant;
import java.util.List;

/**
 * 运营闭环 DTO：把"看到异常"接到"处理异常"。
 *
 * <p>设计取舍：概览接口一次返回指标 + 失败归因 + 待处理动作 + 趋势，
 * 而不是拆成四个接口。运营中心是"接班第一眼"的页面，
 * 四个请求会让数字与列表在刷新时对不上，反而增加判断成本。
 */
public final class OpsDtos {

    private OpsDtos() {
    }

    /** 顶部指标。 */
    public record Summary(
            int windowHours,
            int totalOrders,
            int delivered,
            int failed,
            int inFlight,
            int pending,
            /** 已过承诺时间但仍在执行/待派的订单数。 */
            int overtime,
            /** 准时率（%）：已送达且有承诺时间的订单里，实际送达不晚于承诺的比例。 */
            double onTimeRatePct,
            /** 平均配送时长（秒）：下单 → 实际送达；无样本时为 null。 */
            Long avgDeliverySeconds,
            /** 待处理动作条数（失败 + 超时未送达）。 */
            int pendingActions
    ) {
    }

    /** 失败原因计数（TOP N）。 */
    public record ReasonCount(String reason, int count) {
    }

    /** 趋势分桶：按小时统计新建与送达。 */
    public record TrendPoint(String label, int created, int delivered) {
    }

    /** 待处理动作：失败订单可一键重派；超时订单需要催办或改派。 */
    public record ActionItem(
            Long orderId,
            String orderNo,
            OrderStatus status,
            Priority priority,
            String customerName,
            /** 问题类型：FAILED / OVERTIME。 */
            String issue,
            String failReason,
            Instant createdAt,
            Instant expectDeliveryAt,
            /** 超时秒数（OVERTIME 时有值）。 */
            Long overdueSeconds
    ) {
    }

    public record Overview(
            Instant ts,
            Summary summary,
            List<ReasonCount> failReasons,
            List<ActionItem> actions,
            List<TrendPoint> trend
    ) {
    }
}
