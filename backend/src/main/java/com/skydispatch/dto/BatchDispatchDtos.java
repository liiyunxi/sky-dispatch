package com.skydispatch.dto;

import java.math.BigDecimal;
import java.util.List;

/**
 * 批量派单策略对比的请求/响应。
 *
 * <p>对比是<b>只读预览</b>：对同一批待派订单分别跑三种策略的候选筛选，
 * 汇总可派单数、直飞/补能、平均得分与总能耗；不会创建任务、不会写决策表。
 */
public final class BatchDispatchDtos {

    private BatchDispatchDtos() {
    }

    /** 对比请求：limit 限制最多评估多少单，strategies 留空表示全部可用策略。 */
    public record CompareRequest(Integer limit, List<String> strategies) {
    }

    /** 单条订单在某策略下的最优候选。 */
    public record OrderCompare(
            Long orderId,
            String orderNo,
            boolean assignable,
            int qualifiedCount,
            int directCount,
            int relayCount,
            String bestDroneCode,
            BigDecimal bestScore,
            BigDecimal missionEnergyWh,
            String reason
    ) {
    }

    /** 某策略的汇总结果。 */
    public record StrategyCompare(
            String strategy,
            int orderCount,
            int assignableOrders,
            int unassignableOrders,
            int directOrders,
            int relayOrders,
            BigDecimal avgScore,
            BigDecimal totalMissionEnergyWh,
            int totalChargingStops,
            List<OrderCompare> orders
    ) {
    }

    /** 对比响应。 */
    public record CompareResponse(int orderCount, List<StrategyCompare> strategies) {
    }
}
