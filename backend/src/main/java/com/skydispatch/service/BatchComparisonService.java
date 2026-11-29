package com.skydispatch.service;

import com.skydispatch.common.BusinessException;
import com.skydispatch.dispatch.DispatchStrategyFactory;
import com.skydispatch.domain.entity.DeliveryOrder;
import com.skydispatch.dto.BatchDispatchDtos;
import com.skydispatch.dto.TaskDtos;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.List;

/**
 * 批量派单策略对比（只读）。
 *
 * <p>直接复用 {@link DispatchService#previewCandidates} 的候选筛选与评分，
 * 不复制一份"预览用"的调度逻辑——否则预览结果和真正派单会漂移。
 * 代价是每单每策略都要跑一次可达性分析，所以 limit 限制在 20 单以内。
 */
@Service
public class BatchComparisonService {

    private static final Logger log = LoggerFactory.getLogger(BatchComparisonService.class);
    private static final int MAX_LIMIT = 20;

    private final OrderService orderService;
    private final DispatchService dispatchService;
    private final DispatchStrategyFactory strategyFactory;

    public BatchComparisonService(OrderService orderService,
                                  DispatchService dispatchService,
                                  DispatchStrategyFactory strategyFactory) {
        this.orderService = orderService;
        this.dispatchService = dispatchService;
        this.strategyFactory = strategyFactory;
    }

    @Transactional(readOnly = true)
    public BatchDispatchDtos.CompareResponse compare(Integer limit, List<String> strategies) {
        int cap = limit == null ? 10 : Math.max(1, Math.min(MAX_LIMIT, limit));
        List<DeliveryOrder> orders = orderService.findDispatchable().stream().limit(cap).toList();
        List<String> strategyNames = resolveStrategies(strategies);

        List<BatchDispatchDtos.StrategyCompare> results = new ArrayList<>();
        for (String strategy : strategyNames) {
            results.add(compareOne(strategy, orders));
        }
        return new BatchDispatchDtos.CompareResponse(orders.size(), results);
    }

    private BatchDispatchDtos.StrategyCompare compareOne(String strategy, List<DeliveryOrder> orders) {
        List<BatchDispatchDtos.OrderCompare> rows = new ArrayList<>();
        int assignable = 0;
        int direct = 0;
        int relay = 0;
        int chargingStops = 0;
        BigDecimal scoreSum = BigDecimal.ZERO;
        BigDecimal energySum = BigDecimal.ZERO;

        for (DeliveryOrder order : orders) {
            try {
                TaskDtos.CandidatePreview preview = dispatchService.previewCandidates(order.getId(), strategy);
                if (preview.qualified().isEmpty()) {
                    rows.add(new BatchDispatchDtos.OrderCompare(
                            order.getId(), order.getOrderNo(), false,
                            0, 0, 0, null, null, null, "无满足载重/电量/半径的候选"));
                    continue;
                }
                TaskDtos.QualifiedDrone best = preview.qualified().get(0);
                assignable++;
                scoreSum = scoreSum.add(best.score() == null ? BigDecimal.ZERO : best.score());
                energySum = energySum.add(best.missionEnergyWh() == null ? BigDecimal.ZERO : best.missionEnergyWh());
                chargingStops += best.chargingStops();
                if (best.chargingStops() == 0) {
                    direct++;
                } else {
                    relay++;
                }
                rows.add(new BatchDispatchDtos.OrderCompare(
                        order.getId(), order.getOrderNo(), true,
                        preview.qualifiedCount(), preview.directCount(), preview.relayCount(),
                        best.droneCode(), best.score(), best.missionEnergyWh(), null));
            } catch (BusinessException e) {
                rows.add(new BatchDispatchDtos.OrderCompare(
                        order.getId(), order.getOrderNo(), false,
                        0, 0, 0, null, null, null, e.getMessage()));
            } catch (RuntimeException e) {
                log.warn("批量策略对比失败: orderNo={}, strategy={}, 原因={}",
                        order.getOrderNo(), strategy, e.getMessage());
                rows.add(new BatchDispatchDtos.OrderCompare(
                        order.getId(), order.getOrderNo(), false,
                        0, 0, 0, null, null, null, "评估失败：" + e.getMessage()));
            }
        }

        BigDecimal avgScore = assignable == 0
                ? BigDecimal.ZERO
                : scoreSum.divide(BigDecimal.valueOf(assignable), 2, RoundingMode.HALF_UP);
        return new BatchDispatchDtos.StrategyCompare(
                strategy, orders.size(), assignable, orders.size() - assignable,
                direct, relay, avgScore, energySum.setScale(2, RoundingMode.HALF_UP),
                chargingStops, rows);
    }

    private List<String> resolveStrategies(List<String> requested) {
        List<String> available = strategyFactory.availableTypes().stream().map(Enum::name).toList();
        if (requested == null || requested.isEmpty()) {
            return available;
        }
        List<String> normalized = requested.stream()
                .filter(name -> name != null && !name.isBlank())
                .map(name -> name.trim().toUpperCase())
                .filter(available::contains)
                .distinct()
                .toList();
        if (normalized.isEmpty()) {
            throw BusinessException.invalidParam("未提供有效的派单策略，可选值: " + available);
        }
        return normalized;
    }
}
