package com.skydispatch.config;

import com.skydispatch.auth.AuthService;
import com.skydispatch.ws.TelemetryHandshakeInterceptor;
import com.skydispatch.ws.TelemetryWebSocketHandler;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

import java.util.Arrays;

/**
 * 注册原生 WebSocket 端点。
 *
 * <p>为什么不用 STOMP + SockJS？因为本项目只有"服务端单向推送态势"这一种需求，
 * 原生 WebSocket 足够，且浏览器端零依赖、易调试（浏览器控制台里就能收发）。
 *
 * <p>来源白名单通过 {@code sky.websocket.allowed-origins} 配置，默认只允许本地开发、
 * Render 与 Cloudflare 隧道域名；真正的访问控制仍由握手阶段的 token 校验负责。
 */
@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final TelemetryWebSocketHandler telemetryHandler;
    private final AuthService authService;
    private final SkyProperties properties;
    private final String allowedOrigins;

    public WebSocketConfig(TelemetryWebSocketHandler telemetryHandler,
                           AuthService authService,
                           SkyProperties properties,
                           @Value("${sky.websocket.allowed-origins:http://localhost:5173,http://127.0.0.1:5173,https://*.trycloudflare.com,https://*.onrender.com}")
                           String allowedOrigins) {
        this.telemetryHandler = telemetryHandler;
        this.authService = authService;
        this.properties = properties;
        this.allowedOrigins = allowedOrigins;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        String[] origins = Arrays.stream(allowedOrigins.split(","))
                .map(String::trim)
                .filter(origin -> !origin.isEmpty())
                .toArray(String[]::new);
        registry.addHandler(telemetryHandler, "/ws/telemetry")
                .addInterceptors(new TelemetryHandshakeInterceptor(properties, authService))
                .setAllowedOriginPatterns(origins);
    }
}
