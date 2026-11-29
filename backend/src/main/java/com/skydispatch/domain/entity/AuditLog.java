package com.skydispatch.domain.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.Instant;

/**
 * 操作审计日志，对应表 {@code audit_log}。
 *
 * <p>与 {@code event_log} 的分工：
 * <ul>
 *   <li>event_log：业务/仿真发生了什么（任务状态、冲突、改航），用于回放；</li>
 *   <li>audit_log：谁通过接口改了什么（操作者、角色、IP、路径、结果），用于追责与复盘。</li>
 * </ul>
 *
 * <p>{@code action} 刻意用字符串而不是枚举：动作会随功能扩展不断增加，
 * 与事件类型同理，加枚举意味着每加一个接口都要改代码。
 */
@Entity
@Table(name = "audit_log")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class AuditLog {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** 操作时间（由写入方显式赋值，便于测试构造历史数据）。 */
    @Column(name = "ts", nullable = false)
    private Instant ts;

    /** 操作者用户名；未启用鉴权时为 anonymous。 */
    @Column(name = "username", nullable = false, length = 64)
    private String username;

    /** 操作者角色（ADMIN / VIEWER / ANONYMOUS）。 */
    @Column(name = "role", nullable = false, length = 16)
    private String role;

    /** 动作中文名，如「创建订单」；未标注注解时用「POST /api/v1/xxx」。 */
    @Column(name = "action", nullable = false, length = 64)
    private String action;

    @Column(name = "http_method", nullable = false, length = 10)
    private String httpMethod;

    @Column(name = "path", nullable = false, length = 255)
    private String path;

    /** 目标类型（ORDER / TASK / DRONE / ZONE / SIMULATION / SCENARIO）。 */
    @Column(name = "target_type", length = 32)
    private String targetType;

    /** 目标 id 或业务编号；从路径变量或返回值中尽力提取。 */
    @Column(name = "target_id", length = 64)
    private String targetId;

    /** 一句话摘要，直接展示在列表里。 */
    @Column(name = "summary", length = 500)
    private String summary;

    /** 请求参数（已脱敏、截断），用于展开详情复盘。 */
    @Column(name = "detail", length = 4000)
    private String detail;

    @Column(name = "ip", length = 64)
    private String ip;

    @Column(name = "success", nullable = false)
    private Boolean success;

    @Column(name = "duration_ms")
    private Long durationMs;

    /** 失败时的错误信息（业务异常 message 或异常类名）。 */
    @Column(name = "error_message", length = 500)
    private String errorMessage;
}
