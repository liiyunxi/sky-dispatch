package com.skydispatch.web;

import com.skydispatch.audit.AuditLogService;
import com.skydispatch.common.ApiResponse;
import com.skydispatch.dto.AuditDtos;
import com.skydispatch.dto.CommonDtos;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 审计日志查询接口（只读）。
 *
 * <p>为什么只读账号也能查：审计的价值是"任何人都能核对谁改了什么"，
 * 只读角色本身就是把大屏/旁听账号纳入监督，不应限制其查看操作记录。
 */
@RestController
@RequestMapping("/api/v1/audit")
@Tag(name = "审计日志", description = "写操作留痕查询：谁、何时、改了什么、是否成功")
public class AuditController {

    private final AuditLogService auditLogService;

    public AuditController(AuditLogService auditLogService) {
        this.auditLogService = auditLogService;
    }

    @GetMapping
    @Operation(summary = "分页查询审计日志", description = "可按操作者、动作关键字、成功与否过滤；按时间倒序")
    public ApiResponse<CommonDtos.PageResponse<AuditDtos.Item>> list(
            @RequestParam(required = false) String username,
            @RequestParam(required = false) String action,
            @RequestParam(required = false) Boolean success,
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size) {
        return ApiResponse.ok(auditLogService.search(username, action, success, page, size));
    }

    @GetMapping("/{id}")
    @Operation(summary = "审计详情", description = "含脱敏后的请求参数，用于复盘具体改了什么")
    public ApiResponse<AuditDtos.Detail> detail(@PathVariable Long id) {
        return ApiResponse.ok(auditLogService.detail(id));
    }

    @GetMapping("/filters")
    @Operation(summary = "审计筛选可选项", description = "出现过的动作与操作者，供前端下拉使用")
    public ApiResponse<AuditDtos.FilterOptions> filters() {
        return ApiResponse.ok(auditLogService.filterOptions());
    }
}
