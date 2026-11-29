package com.skydispatch.auth;

import com.skydispatch.common.ApiResponse;
import com.skydispatch.common.BusinessException;
import com.skydispatch.common.ErrorCode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 登录接口：内部演示平台的唯一认证入口。
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService authService;
    private final LoginRateLimiter rateLimiter;

    public AuthController(AuthService authService, LoginRateLimiter rateLimiter) {
        this.authService = authService;
        this.rateLimiter = rateLimiter;
    }

    @PostMapping("/login")
    public ApiResponse<LoginResponse> login(@RequestBody LoginRequest request, HttpServletRequest httpRequest) {
        if (request == null || request.username() == null || request.password() == null) {
            throw BusinessException.invalidParam("用户名和密码不能为空");
        }
        String username = request.username().trim();
        String key = clientIp(httpRequest) + "|" + username;
        rateLimiter.check(key);
        AuthService.LoginResult result = authService.login(username, request.password());
        if (result == null) {
            // 不区分"用户名不存在"和"密码错误"，避免账号枚举
            rateLimiter.failure(key);
            throw new BusinessException(ErrorCode.UNAUTHORIZED, "用户名或密码错误");
        }
        rateLimiter.success(key);
        return ApiResponse.ok(new LoginResponse(
                result.token(), result.username(), result.role(), result.expiresAtEpochSeconds()));
    }

    /** 取真实客户端 IP：Render/隧道会经过代理，优先取 X-Forwarded-For 的第一段。 */
    private String clientIp(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        return request.getRemoteAddr();
    }

    public record LoginRequest(String username, String password) {
    }

    /** 前端依赖 token、角色与过期时间；username 用于右上角展示。 */
    public record LoginResponse(String token, String username, String role, long expiresAt) {
    }
}
