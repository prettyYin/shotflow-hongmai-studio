package com.company.tool;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.web.filter.OncePerRequestFilter;

/** 单实例演示限流；上线由可信网关提供真实客户端识别及跨实例限流。 */
public class LoginThrottleFilter extends OncePerRequestFilter {
    private static final long WINDOW_MS = 60_000;
    private static final int MAX_KEYS = 10_000;
    private final Map<String, Bucket> buckets = new HashMap<>();
    private final Clock clock;
    private long nextCleanup;
    private final AuditStore audit;

    public LoginThrottleFilter(AuditStore audit) { this(audit, Clock.systemUTC()); }
    LoginThrottleFilter(AuditStore audit, Clock clock) { this.audit = audit; this.clock = clock; }

    synchronized boolean allow(String address) {
        long now = clock.millis();
        if (now >= nextCleanup) {
            buckets.entrySet().removeIf(entry -> now - entry.getValue().startedAt >= WINDOW_MS);
            nextCleanup = now + WINDOW_MS;
        }
        Bucket bucket = buckets.get(address);
        if (bucket == null || now - bucket.startedAt >= WINDOW_MS) {
            if (bucket == null && buckets.size() >= MAX_KEYS) { return false; }
            buckets.put(address, new Bucket(now, 1));
            return true;
        }
        if (bucket.count >= 5) { return false; }
        bucket.count++;
        return true;
    }

    /** 同一代理下按不同账号分别计数；只保存哈希键，不信任客户端转发头。 */
    static String bucketKey(String remoteAddress, String username) {
        String normalized = username != null && username.length() >= 3 && username.length() <= 40 && username.matches("[a-zA-Z0-9_-]{3,40}")
                ? username.toLowerCase(Locale.ROOT) : "<invalid>";
        String source = String.valueOf(remoteAddress) + "|" + normalized;
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(source.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("当前JDK不支持SHA-256", ex);
        }
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        if ("POST".equals(request.getMethod()) && "/api/auth/login".equals(request.getServletPath())
                && !allow(bucketKey(request.getRemoteAddr(), request.getParameter("username")))) {
            audit.record("anonymous", "LOGIN_RATE_LIMIT", "BLOCKED");
            response.setStatus(429);
            response.setHeader("Retry-After", "60");
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"message\":\"登录尝试过于频繁，请稍后再试\"}");
            return;
        }
        chain.doFilter(request, response);
    }

    private static final class Bucket {
        final long startedAt;
        int count;
        Bucket(long startedAt, int count) { this.startedAt = startedAt; this.count = count; }
    }
}
