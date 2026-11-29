package com.skydispatch.web;

import com.skydispatch.common.ApiResponse;
import com.skydispatch.dto.OpsDtos;
import com.skydispatch.service.OpsService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 运营中心接口：把"看到异常"接到"处理异常"。
 *
 * <p>只读聚合接口，不产生写操作；重派动作复用订单接口
 * {@code POST /orders/{id}/redispatch}，避免同一业务出现在两个入口。
 */
@RestController
@RequestMapping("/api/v1/ops")
@Tag(name = "运营中心", description = "准时率、失败归因、超时待办与小时趋势")
public class OpsController {

    private final OpsService opsService;

    public OpsController(OpsService opsService) {
        this.opsService = opsService;
    }

    @GetMapping("/overview")
    @Operation(summary = "运营概览",
            description = "时间窗默认 24 小时（1~168）；一次返回指标、失败原因 TOP、待处理动作与近 12 小时趋势")
    public ApiResponse<OpsDtos.Overview> overview(@RequestParam(defaultValue = "24") int hours) {
        return ApiResponse.ok(opsService.overview(hours));
    }
}
