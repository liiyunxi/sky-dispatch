package com.skydispatch.web;

import com.skydispatch.audit.Audit;
import com.skydispatch.common.ApiResponse;
import com.skydispatch.dispatch.DispatchStrategyFactory;
import com.skydispatch.domain.enums.DispatchStrategyType;
import com.skydispatch.dto.BatchDispatchDtos;
import com.skydispatch.dto.TaskDtos;
import com.skydispatch.service.BatchComparisonService;
import com.skydispatch.service.DispatchBatchService;
import com.skydispatch.service.DispatchService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 调度接口。
 *
 * <p>这是最能体现"策略可插拔"的入口：同一批订单，换个 {@code strategy} 参数，
 * 派单结果就不同。调用 {@code /dispatch/decisions} 可以看到每种策略的打分与淘汰原因，
 * 非常适合做课堂演示或对比实验。
 */
@RestController
@RequestMapping("/api/v1/dispatch")
@Tag(name = "调度派单", description = "单订单派单、批量派单、调度决策明细")
public class DispatchController {

    private final DispatchService dispatchService;
    private final DispatchBatchService dispatchBatchService;
    private final DispatchStrategyFactory strategyFactory;
    private final BatchComparisonService comparisonService;

    public DispatchController(DispatchService dispatchService,
                              DispatchBatchService dispatchBatchService,
                              DispatchStrategyFactory strategyFactory,
                              BatchComparisonService comparisonService) {
        this.dispatchService = dispatchService;
        this.dispatchBatchService = dispatchBatchService;
        this.strategyFactory = strategyFactory;
        this.comparisonService = comparisonService;
    }

    @PostMapping("/orders/{orderId}")
    @Audit(value = "指定订单派单", target = "ORDER")
    @Operation(summary = "为指定订单派单")
    public ApiResponse<TaskDtos.DispatchResult> dispatchOrder(
            @PathVariable Long orderId,
            @RequestParam(required = false) String strategy) {
        return ApiResponse.ok(dispatchService.dispatchOrder(orderId, strategy));
    }

    @PostMapping("/auto")
    @Audit(value = "批量派单", target = "ORDER")
    @Operation(summary = "批量派单",
            description = "按「优先级高 → 创建时间早」扫描待派订单，最多处理 limit 单；单个失败不影响其余")
    public ApiResponse<List<TaskDtos.DispatchResult>> dispatchAuto(
            @RequestParam(required = false) String strategy,
            @RequestParam(defaultValue = "10") int limit) {
        return ApiResponse.ok(dispatchBatchService.dispatchPending(strategy, limit));
    }

    @GetMapping("/decisions")
    @Operation(summary = "查询调度决策明细",
            description = "返回每架候选无人机的得分、排名、是否被选中，以及未入选的具体原因")
    public ApiResponse<List<TaskDtos.DecisionResponse>> decisions(@RequestParam Long orderId) {
        return ApiResponse.ok(dispatchService.decisions(orderId));
    }

    @GetMapping("/candidates")
    @Operation(summary = "搜罗可承接订单的无人机（派单前预览）",
            description = "按订单重量与往返能耗筛选，只返回载重够、电量够返回的入围无人机（按策略排序），不展示不合格候选")
    public ApiResponse<TaskDtos.CandidatePreview> candidates(
            @RequestParam Long orderId,
            @RequestParam(required = false) String strategy) {
        return ApiResponse.ok(dispatchService.previewCandidates(orderId, strategy));
    }

    @GetMapping("/strategies")
    @Operation(summary = "列出可用派单策略")
    public ApiResponse<List<DispatchStrategyType>> strategies() {
        return ApiResponse.ok(strategyFactory.availableTypes());
    }

    @PostMapping("/compare")
    @Operation(summary = "批量派单策略对比（只读）",
            description = "对同一批待派订单分别按多种策略评估候选，汇总可派单数、直飞/补能、平均得分与总能耗；不创建任务")
    public ApiResponse<BatchDispatchDtos.CompareResponse> compare(
            @RequestBody(required = false) BatchDispatchDtos.CompareRequest request) {
        Integer limit = request == null ? null : request.limit();
        List<String> strategies = request == null ? null : request.strategies();
        return ApiResponse.ok(comparisonService.compare(limit, strategies));
    }
}
