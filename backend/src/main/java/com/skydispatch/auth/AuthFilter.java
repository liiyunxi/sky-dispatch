package com.skydispatch.auth;

import com.skydispatch.config.SkyProperties;
import com.skydispatch.domain.entity.AuditLog;
import com.skydispatch.repository.AuditLogRepository;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.time.Instant;

/**
 * API 鉴权与角色过滤器。
 *
 * <p>只拦 {@code /api/**} 与需要保护的 Actuator 端点（仅 health 匿名放行）：
 * 静态资源、SPA 路由、Swagger 放行，保证登录页能打开、健康检查能被 Render 访问。
 *
 * <p>角色规则很薄但边界清晰：{@code VIEWER} 只能读（GET），
 * 任何写操作（POST/PUT/PATCH/DELETE）都要求 {@code ADMIN}。
 * 只读账号依然可以登录、看实时态势、回放历史，用于大屏投放或旁听演示。
 *
 * <p>不走 Spring Security 是为了不引入额外依赖；如果后续需要更细的权限/方法级注解，
 * 再把本过滤器替换成 SecurityFilterChain 即可，前端协议（Bearer Token）不用变。
 */
@Component
public class AuthFilter extends OncePerRequestFilter {

    /** 通过鉴权后写入 request 的用户名，Controller 可注入使用。 */
    public static final String USER_ATTRIBUTE = "sky.auth.user";
    /** 通过鉴权后写入 request 的角色（ADMIN / VIEWER）。 */
    public static final String ROLE_ATTRIBUTE = "sky.auth.role";

    private static final Logger log = LoggerFactory.getLogger(AuthFilter.class);

    private final SkyProperties properties;
    private final AuthService authService;
    private final AuditLogRepository auditLogRepository;

    public AuthFilter(SkyProperties properties, AuthService authService,
                      AuditLogRepository auditLogRepository) {
        this.properties = properties;
        this.authService = authService;
        this.auditLogRepository = auditLogRepository;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        if (!properties.auth().enabled()) {
            return true;
        }
        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            return true;
        }
        String path = request.getRequestURI();
        // Actuator 只放行健康检查（Render 探活），其余端点一律要求登录
        if (path.startsWith("/actuator/")) {
            return path.equals("/actuator/health") || path.startsWith("/actuator/health/");
        }
        // 非 API（静态前端、SPA 路由、swagger）不拦
        if (!path.startsWith("/api/")) {
            return true;
        }
        // 登录接口本身必须匿名可访问
        return path.startsWith("/api/v1/auth/login");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        String header = request.getHeader("Authorization");
        String token = header != null && header.startsWith("Bearer ")
                ? header.substring("Bearer ".length()).trim()
                : null;
        AuthService.Principal principal = authService.verifyAndGetPrincipal(token);
        if (principal == null) {
            writeJson(response, HttpServletResponse.SC_UNAUTHORIZED, 1005,
                    "未登录或登录已过期，请重新登录");
            return;
        }
        // 只读账号禁止一切写操作：GET/HEAD/OPTIONS 之外的方法统一 403
        if (AuthService.ROLE_VIEWER.equals(principal.role()) && isWriteMethod(request.getMethod())) {
            recordDeniedWrite(request, principal);
            writeJson(response, HttpServletResponse.SC_FORBIDDEN, 1007,
                    "只读账号无操作权限，请使用管理账号登录");
            return;
        }
        request.setAttribute(USER_ATTRIBUTE, principal.username());
        request.setAttribute(ROLE_ATTRIBUTE, principal.role());
        filterChain.doFilter(request, response);
    }

    /**
     * 记录越权写尝试。
     *
     * <p>为什么要在过滤器里记、而不是等 Controller 切面：
     * 越权请求在过滤器就被拦下了，永远进不了 Controller；而"谁试图改什么"
     * 恰恰是安全审计最该留痕的信息。写入失败只记 warn，绝不因为它影响 403 响应。
     */
    private void recordDeniedWrite(HttpServletRequest request, AuthService.Principal principal) {
        try {
            String forwarded = request.getHeader("X-Forwarded-For");
            String ip = forwarded != null && !forwarded.isBlank()
                    ? forwarded.split(",")[0].trim() : request.getRemoteAddr();
            auditLogRepository.save(AuditLog.builder()
                    .ts(Instant.now())
                    .username(principal.username())
                    .role(principal.role())
                    .action("越权写操作")
                    .httpMethod(request.getMethod())
                    .path(request.getRequestURI())
                    .summary("只读账号尝试执行写操作，已被拒绝")
                    .ip(ip)
                    .success(false)
                    .durationMs(0L)
                    .errorMessage("只读账号无操作权限")
                    .build());
        } catch (RuntimeException e) {
            log.warn("越权审计写入失败（不影响 403 响应）：{}", e.getMessage());
        }
    }

    /** 是否写操作：只读账号对这些方法一律拒绝。 */
    private static boolean isWriteMethod(String method) {
        return "POST".equalsIgnoreCase(method)
                || "PUT".equalsIgnoreCase(method)
                || "PATCH".equalsIgnoreCase(method)
                || "DELETE".equalsIgnoreCase(method);
    }

    /** 统一的错误响应体，保证前端仍按 {@code {code,message,data}} 解包。 */
    private static void writeJson(HttpServletResponse response, int status, int code, String message)
            throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write(
                "{\"code\":" + code + ",\"message\":\"" + message + "\",\"data\":null}");
    }
}
