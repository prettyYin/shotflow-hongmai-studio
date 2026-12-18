package com.company.tool;

import java.util.Map;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
public class AccountController {
    private final AccountService accounts;

    public AccountController(AccountService accounts) { this.accounts = accounts; }

    @PostMapping("/api/auth/account")
    public Map<String, String> update(@RequestBody AccountRequest request, Authentication authentication,
            HttpServletRequest httpRequest, HttpServletResponse httpResponse) {
        if (!(authentication.getPrincipal() instanceof AccountPrincipal principal)) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "请重新登录");
        }
        if (principal.mustChangePassword() && (request.newPassword() == null || request.newPassword().isBlank())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "首次登录必须设置新密码");
        }
        accounts.update(principal, request.username(), request.currentPassword(), request.newPassword());
        var session = httpRequest.getSession(false);
        if (session != null) session.invalidate();
        SecurityContextHolder.clearContext();
        Cookie cookie = new Cookie("TOOLSESSION", "");
        cookie.setPath("/");
        cookie.setHttpOnly(true);
        cookie.setSecure(httpRequest.isSecure());
        cookie.setMaxAge(0);
        httpResponse.addCookie(cookie);
        return Map.of("message", "账号信息已更新，请重新登录");
    }

    public record AccountRequest(String username, String currentPassword, String newPassword) { }
}
