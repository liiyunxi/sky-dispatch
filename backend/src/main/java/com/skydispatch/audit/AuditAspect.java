package com.skydispatch.audit;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.skydispatch.auth.AuthFilter;
import com.skydispatch.common.BusinessException;
import com.skydispatch.config.SkyProperties;
import com.skydispatch.domain.entity.AuditLog;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.aspectj.lang.reflect.MethodSignature;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.servlet.HandlerMapping;

import java.lang.reflect.Method;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 写接口审计切面。
 *
 * <p>覆盖 {@code com.skydispatch.web} 下所有 Controller 的写方法（POST/PUT/PATCH/DELETE），
 * 成功与失败都记录；读接口不记，避免把审计表变成访问日志。
 *
 * <p>几个刻意的取舍：
 * <ul>
 *   <li><b>参数脱敏</b>：字段名含 password / secret / token 一律替换为 {@code ***}；</li>
 *   <li><b>截断</b>：详情最多 2000 字符，避免大对象（如空域多边形）把表撑爆；</li>
 *   <li><b>只读 POST 跳过</b>：策略对比是只读预览，不属于"改动"，记录会污染审计列表；</li>
 *   <li><b>失败也记</b>：越权、状态冲突、参数错误恰恰是复盘时最需要看的。</li>
 * </ul>
 */
@Aspect
@Component
public class AuditAspect {

    private static final Logger log = LoggerFactory.getLogger(AuditAspect.class);

    private static final Set<String> WRITE_METHODS = Set.of("POST", "PUT", "PATCH", "DELETE");
    /** 只读的 POST 接口：语义上不属于写操作。 */
    private static final Set<String> READ_ONLY_POST_PATHS = Set.of("/api/v1/dispatch/compare");
    private static final int MAX_DETAIL = 2000;

    private final AuditLogService auditLogService;
    private final ObjectMapper objectMapper;
    private final SkyProperties properties;

    public AuditAspect(AuditLogService auditLogService, ObjectMapper objectMapper, SkyProperties properties) {
        this.auditLogService = auditLogService;
        this.objectMapper = objectMapper;
        this.properties = properties;
    }

    @Around("execution(public * com.skydispatch.web..*(..))")
    public Object around(ProceedingJoinPoint pjp) throws Throwable {
        ServletRequestAttributes attrs =
                (ServletRequestAttributes) RequestContextHolder.getRequestAttributes();
        // 非 HTTP 调用（内部方法、单元测试）无需审计
        if (attrs == null) {
            return pjp.proceed();
        }
        HttpServletRequest request = attrs.getRequest();
        String method = request.getMethod() == null ? "" : request.getMethod().toUpperCase(Locale.ROOT);
        String path = request.getRequestURI();
        if (!WRITE_METHODS.contains(method) || READ_ONLY_POST_PATHS.contains(path)) {
            return pjp.proceed();
        }

        long startNs = System.nanoTime();
        try {
            Object result = pjp.proceed();
            record(pjp, request, method, path, startNs, true, result, null);
            return result;
        } catch (Throwable ex) {
            record(pjp, request, method, path, startNs, false, null, ex);
            throw ex;
        }
    }

    private void record(ProceedingJoinPoint pjp, HttpServletRequest request, String method, String path,
                        long startNs, boolean success, Object result, Throwable error) {
        try {
            MethodSignature signature = (MethodSignature) pjp.getSignature();
            Method target = signature.getMethod();
            Audit annotation = target.getAnnotation(Audit.class);
            String action = annotation != null
                    ? annotation.value()
                    : method + " " + path;
            String targetType = annotation != null && !annotation.target().isBlank()
                    ? annotation.target() : null;

            String username = (String) request.getAttribute(AuthFilter.USER_ATTRIBUTE);
            String role = (String) request.getAttribute(AuthFilter.ROLE_ATTRIBUTE);
            if (username == null || username.isBlank()) {
                username = usernameFromArgs(pjp.getArgs());
            }
            if (username == null || username.isBlank()) {
                username = "anonymous";
            }
            if (role == null || role.isBlank()) {
                role = properties.auth().enabled() ? "UNKNOWN" : "ANONYMOUS";
            }

            String targetId = targetIdFromRequest(request);
            if (targetId == null) {
                targetId = targetIdFromResult(result);
            }

            AuditLog entry = AuditLog.builder()
                    .ts(Instant.now())
                    .username(username)
                    .role(role)
                    .action(truncate(action, 64))
                    .httpMethod(method)
                    .path(truncate(path, 255))
                    .targetType(targetType)
                    .targetId(truncate(targetId, 64))
                    .summary(truncate(action + (success ? " · 成功" : " · 失败"), 500))
                    .detail(describeArgs(pjp.getArgs()))
                    .ip(clientIp(request))
                    .success(success)
                    .durationMs((System.nanoTime() - startNs) / 1_000_000)
                    .errorMessage(error == null ? null : truncate(describeError(error), 500))
                    .build();
            auditLogService.record(entry);
        } catch (RuntimeException e) {
            // 审计是旁路：任何构造/写入异常都不能影响主请求
            log.warn("审计记录构造失败（不影响业务）：{}", e.getMessage());
        }
    }

    /** 参考参数 JSON：跳过 Servlet 对象，脱敏并截断。 */
    private String describeArgs(Object[] args) {
        if (args == null || args.length == 0) {
            return null;
        }
        List<Object> payload = new ArrayList<>();
        for (Object arg : args) {
            if (arg == null || arg instanceof HttpServletRequest || arg instanceof HttpServletResponse) {
                continue;
            }
            payload.add(arg);
        }
        if (payload.isEmpty()) {
            return null;
        }
        try {
            JsonNode node = objectMapper.valueToTree(payload);
            mask(node);
            String text = objectMapper.writeValueAsString(node);
            return truncate(text, MAX_DETAIL);
        } catch (Exception e) {
            return null;
        }
    }

    /** 递归脱敏：password / secret / token 字段值替换为 ***。 */
    private void mask(JsonNode node) {
        if (node instanceof ObjectNode obj) {
            List<String> names = new ArrayList<>();
            obj.fieldNames().forEachRemaining(names::add);
            for (String name : names) {
                String lower = name.toLowerCase(Locale.ROOT);
                if (lower.contains("password") || lower.contains("secret") || lower.contains("token")) {
                    obj.put(name, "***");
                } else {
                    mask(obj.get(name));
                }
            }
        } else if (node instanceof ArrayNode array) {
            array.forEach(this::mask);
        }
    }

    /** 从登录请求体里取用户名，让"登录失败"也能落到具体账号上。 */
    private String usernameFromArgs(Object[] args) {
        if (args == null) {
            return null;
        }
        for (Object arg : args) {
            if (arg == null) {
                continue;
            }
            JsonNode node = objectMapper.valueToTree(arg);
            JsonNode username = node.path("username");
            if (username.isTextual() && !username.asText().isBlank()) {
                return username.asText();
            }
        }
        return null;
    }

    /** 路径变量里的 id 最可靠：/orders/12/dispatch → 12。 */
    private String targetIdFromRequest(HttpServletRequest request) {
        Object variables = request.getAttribute(HandlerMapping.URI_TEMPLATE_VARIABLES_ATTRIBUTE);
        if (variables instanceof Map<?, ?> map) {
            Object id = map.get("id");
            if (id != null) {
                return String.valueOf(id);
            }
            Object taskId = map.get("taskId");
            if (taskId != null) {
                return String.valueOf(taskId);
            }
        }
        return null;
    }

    /** 创建类接口没有路径 id：从返回值 ApiResponse.data.id 兜底。 */
    private String targetIdFromResult(Object result) {
        if (result == null) {
            return null;
        }
        try {
            JsonNode id = objectMapper.valueToTree(result).path("data").path("id");
            return id.isMissingNode() || id.isNull() ? null : id.asText();
        } catch (RuntimeException e) {
            return null;
        }
    }

    private String describeError(Throwable error) {
        if (error instanceof BusinessException) {
            return error.getMessage();
        }
        String message = error.getMessage();
        return message == null || message.isBlank()
                ? error.getClass().getSimpleName()
                : error.getClass().getSimpleName() + ": " + message;
    }

    private String clientIp(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        return request.getRemoteAddr();
    }

    private String truncate(String value, int max) {
        if (value == null) {
            return null;
        }
        return value.length() <= max ? value : value.substring(0, max - 1) + "…";
    }
}
