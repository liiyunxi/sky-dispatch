package com.skydispatch.dto;

import com.skydispatch.domain.entity.AuditLog;

import java.time.Instant;
import java.util.List;

/**
 * 审计日志 DTO。
 */
public final class AuditDtos {

    private AuditDtos() {
    }

    /** 列表行：详情字段不进列表，避免一次传输大量 JSON。 */
    public record Item(
            Long id,
            Instant ts,
            String username,
            String role,
            String action,
            String httpMethod,
            String path,
            String targetType,
            String targetId,
            String summary,
            String ip,
            boolean success,
            Long durationMs,
            String errorMessage
    ) {
        public static Item from(AuditLog log) {
            return new Item(log.getId(), log.getTs(), log.getUsername(), log.getRole(),
                    log.getAction(), log.getHttpMethod(), log.getPath(),
                    log.getTargetType(), log.getTargetId(), log.getSummary(),
                    log.getIp(), Boolean.TRUE.equals(log.getSuccess()),
                    log.getDurationMs(), log.getErrorMessage());
        }
    }

    /** 详情（展开行时才需要）。 */
    public record Detail(
            Long id,
            Instant ts,
            String username,
            String role,
            String action,
            String httpMethod,
            String path,
            String targetType,
            String targetId,
            String summary,
            String detail,
            String ip,
            boolean success,
            Long durationMs,
            String errorMessage
    ) {
        public static Detail from(AuditLog log) {
            return new Detail(log.getId(), log.getTs(), log.getUsername(), log.getRole(),
                    log.getAction(), log.getHttpMethod(), log.getPath(),
                    log.getTargetType(), log.getTargetId(), log.getSummary(), log.getDetail(),
                    log.getIp(), Boolean.TRUE.equals(log.getSuccess()),
                    log.getDurationMs(), log.getErrorMessage());
        }
    }

    /** 筛选条件回显 + 可选项，前端不用硬编码动作列表。 */
    public record FilterOptions(List<String> actions, List<String> usernames) {
    }
}
