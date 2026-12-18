package com.company.tool;

import java.io.IOException;

import jakarta.servlet.http.HttpServletResponse;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.access.intercept.AuthorizationFilter;

@Configuration
public class SecurityConfig {
    private static final Logger LOG = LoggerFactory.getLogger(SecurityConfig.class);
    @Bean
    PasswordEncoder passwordEncoder() { return new FullLengthPasswordEncoder(); }

    @Bean
    UserDetailsService userDetailsService(UserStore users) {
        return username -> {
            UserStore.UserAccount account = users.find(username)
                    .orElseThrow(() -> new UsernameNotFoundException("账号或密码错误"));
            return new AccountPrincipal(account);
        };
    }

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http, AuditStore audit, UserStore users) throws Exception {
        http.authorizeHttpRequests(auth -> auth
                .requestMatchers(HttpMethod.GET, "/api/auth/csrf", "/api/health").permitAll()
                .requestMatchers(HttpMethod.POST, "/api/auth/register", "/api/auth/login").permitAll()
                .requestMatchers("/api/admin/**").hasRole("ADMIN")
                .anyRequest().authenticated());
        // 保留默认CSRF及登录会话轮换；登录/注册/登出也必须携带CSRF令牌。
        http.requestCache(cache -> cache.disable());
        http.exceptionHandling(errors -> errors
                .authenticationEntryPoint((request, response, exception) -> json(response, 401, "请先登录"))
                .accessDeniedHandler((request, response, exception) -> json(response, 403, "权限不足或请求校验失败，请刷新后重试")));
        http.formLogin(form -> form.loginProcessingUrl("/api/auth/login")
                .successHandler((request, response, authentication) -> {
                    audit.record(authentication.getName(), "LOGIN", "SUCCESS");
                    json(response, 200, "登录成功");
                })
                .failureHandler((request, response, exception) -> {
                    audit.record("anonymous", "LOGIN", "FAILURE");
                    json(response, 401, "账号或密码错误");
                }));
        http.logout(logout -> logout.logoutUrl("/api/auth/logout")
                .logoutSuccessHandler((request, response, authentication) -> {
                    // 默认LogoutHandler已失效会话并清理认证；审计失败不能阻止安全退出。
                    try {
                        if (authentication != null) { audit.record(authentication.getName(), "LOGOUT", "SUCCESS"); }
                    } catch (RuntimeException ex) {
                        LOG.warn("退出已完成，但审计日志写入失败，请检查审计存储状态");
                    }
                    json(response, 200, "已退出登录");
                })
                .deleteCookies("TOOLSESSION"));
        http.addFilterBefore(new LoginThrottleFilter(audit), UsernamePasswordAuthenticationFilter.class);
        http.addFilterBefore(new AccountSessionFilter(users), AuthorizationFilter.class);
        http.addFilterBefore(new FirstLoginPasswordFilter(), AuthorizationFilter.class);
        return http.build();
    }

    private static void json(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        // message只能使用此文件内固定文本，不拼接用户输入。
        response.getWriter().write("{\"message\":\"" + message + "\"}");
    }
}
