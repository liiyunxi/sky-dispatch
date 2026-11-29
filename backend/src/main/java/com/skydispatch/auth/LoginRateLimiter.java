package com.skydispatch.auth;

import com.skydispatch.common.BusinessException;
import com.skydispatch.common.ErrorCode;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 登录失败限流：同一 IP + 用户名在 5 分钟内失败 5 次后暂时拒绝。
 *
 * <p>用进程内计数器而不是 Redis，是因为当前是单实例部署；多实例时把
 * {@link #attempts} 换成 Redis 计数器即可，接口不用变。计数只保留 5 分钟窗口，
 * 过期后自动重置，不会无限占内存。
 */
@Component
public class LoginRateLimiter {

    private static final int MAX_FAILURES = 5;
    private static final Duration WINDOW = Duration.ofMinutes(5);
    private static final int CLEANUP_THRESHOLD = 10_000;

    private final Map<String, Attempt> attempts = new ConcurrentHashMap<>();

    private record Attempt(int failures, Instant windowStart) {
    }

    /** 登录前检查；超限直接抛业务异常。 */
    public void check(String key) {
        Attempt attempt = attempts.get(key);
        if (attempt == null) {
            return;
        }
        if (attempt.windowStart().plus(WINDOW).isBefore(Instant.now())) {
            attempts.remove(key);
            return;
        }
        if (attempt.failures() >= MAX_FAILURES) {
            throw new BusinessException(ErrorCode.RATE_LIMITED,
                    "登录失败次数过多，请 " + WINDOW.toMinutes() + " 分钟后再试");
        }
    }

    /** 记录一次失败；窗口过期则重新计数。 */
    public void failure(String key) {
        Instant now = Instant.now();
        if (attempts.size() > CLEANUP_THRESHOLD) {
            attempts.entrySet().removeIf(entry -> entry.getValue().windowStart().plus(WINDOW).isBefore(now));
        }
        attempts.compute(key, (ignored, previous) -> {
            if (previous == null || previous.windowStart().plus(WINDOW).isBefore(now)) {
                return new Attempt(1, now);
            }
            return new Attempt(previous.failures() + 1, previous.windowStart());
        });
    }

    /** 登录成功清除计数。 */
    public void success(String key) {
        attempts.remove(key);
    }
}
