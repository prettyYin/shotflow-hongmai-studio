package com.company.tool;

import java.io.IOException;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.filter.OncePerRequestFilter;

/** Blocks application API use until an issued initial password has been changed. */
public final class FirstLoginPasswordFilter extends OncePerRequestFilter {
    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.isAuthenticated() && auth.getPrincipal() instanceof AccountPrincipal principal
                && principal.mustChangePassword() && request.getRequestURI().startsWith("/api/")
                && !request.getRequestURI().equals("/api/auth/me")
                && !request.getRequestURI().equals("/api/auth/account")
                && !request.getRequestURI().equals("/api/auth/logout")
                && !request.getRequestURI().equals("/api/auth/csrf")) {
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"message\":\"首次登录请先修改密码\",\"code\":\"PASSWORD_CHANGE_REQUIRED\"}");
            return;
        }
        chain.doFilter(request, response);
    }
}
