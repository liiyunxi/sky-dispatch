package com.skydispatch.audit;

import com.skydispatch.common.BusinessException;
import com.skydispatch.domain.entity.AuditLog;
import com.skydispatch.dto.AuditDtos;
import com.skydispatch.dto.CommonDtos;
import com.skydispatch.repository.AuditLogRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;

/**
 * 审计日志写入服务。
 *
 * <p><b>为什么用 {@code REQUIRES_NEW}</b>：审计必须记录"失败的操作"。
 * 如果与业务共用事务，业务异常回滚会把审计一起回滚，最需要追查的那条记录反而消失。
 * 独立事务还能保证审计写入失败不会污染业务结果。
 *
 * <p>写入异常只记 warn 不抛出：审计是旁路能力，不能因为日志表不可写就让下单/派单失败。
 */
@Service
public class AuditLogService {

    private static final Logger log = LoggerFactory.getLogger(AuditLogService.class);

    private final AuditLogRepository repository;

    public AuditLogService(AuditLogRepository repository) {
        this.repository = repository;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(AuditLog entry) {
        try {
            if (entry.getTs() == null) {
                entry.setTs(Instant.now());
            }
            repository.save(entry);
        } catch (RuntimeException e) {
            log.warn("审计日志写入失败（不影响业务）：action={}, path={}, 原因={}",
                    entry.getAction(), entry.getPath(), e.getMessage());
        }
    }

    /** 审计列表：按人/动作/结果过滤，强制时间倒序（忽略前端传的排序，避免翻页乱序）。 */
    @Transactional(readOnly = true)
    public CommonDtos.PageResponse<AuditDtos.Item> search(String username, String action,
                                                         Boolean success, int page, int size) {
        int safeSize = Math.max(1, Math.min(200, size));
        Page<AuditLog> result = repository.search(blankToNull(username), blankToNull(action), success,
                PageRequest.of(Math.max(0, page), safeSize));
        return CommonDtos.PageResponse.of(result, AuditDtos.Item::from);
    }

    /** 单条详情（含请求参数 JSON）。 */
    @Transactional(readOnly = true)
    public AuditDtos.Detail detail(Long id) {
        return repository.findById(id)
                .map(AuditDtos.Detail::from)
                .orElseThrow(() -> BusinessException.notFound("审计日志 id=" + id));
    }

    /** 筛选下拉的可选项。 */
    @Transactional(readOnly = true)
    public AuditDtos.FilterOptions filterOptions() {
        return new AuditDtos.FilterOptions(repository.findDistinctActions(), repository.findDistinctUsernames());
    }

    private String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
