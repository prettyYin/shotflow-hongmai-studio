package com.company.tool;

import java.util.List;
import java.util.Locale;
import java.util.Map;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.bind.annotation.ResponseStatus;

@RestController
public class ApiController {
    private final RegistrationService registration;
    private final UserStore users;
    private final AuditStore audit;

    public ApiController(RegistrationService registration, UserStore users, AuditStore audit) {
        this.registration = registration; this.users = users; this.audit = audit;
    }

    @GetMapping("/api/health")
    public Map<String, String> health() { return Map.of("status", "UP"); }

    @GetMapping("/api/auth/csrf")
    public Map<String, String> csrf(CsrfToken csrf) {
        return Map.of("token", csrf.getToken(), "headerName", csrf.getHeaderName());
    }

    @PostMapping("/api/auth/register")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, String> register(@Valid @RequestBody RegisterRequest request) {
        registration.register(request.username(), request.password());
        return Map.of("message", "注册成功，请登录");
    }

    @GetMapping("/api/auth/me")
    public Map<String, Object> me(Authentication auth) {
        AccountPrincipal principal = auth.getPrincipal() instanceof AccountPrincipal value ? value : null;
        String role = auth.getAuthorities().stream().map(Object::toString)
                .filter(value -> value.startsWith("ROLE_")).findFirst().orElse("ROLE_MEMBER").substring(5);
        return Map.of("username", auth.getName(), "role", role, "mustChangePassword", principal != null && principal.mustChangePassword());
    }

    @GetMapping("/api/admin/logs")
    public List<AuditStore.AuditEvent> logs() { return audit.latest(); }

    @GetMapping("/api/admin/users")
    public List<UserStore.UserSummary> users() { return users.list(); }

    @PostMapping("/api/admin/users")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, String> createMember(@Valid @RequestBody RegisterRequest request, Authentication auth) {
        registration.createMemberByAdmin(auth.getName(), request.username(), request.password());
        return Map.of("message", "成员账号已创建");
    }

    @GetMapping("/api/tools/example")
    public Map<String, String> example() { return Map.of("message", "基础功能已就绪，可以开始开发你的业务工具"); }

    @PostMapping("/api/tools/example")
    public Map<String, String> example(@Valid @RequestBody ExampleRequest request, Authentication auth) {
        audit.record(auth.getName(), "EXAMPLE_RUN", "SUCCESS");
        return Map.of("result", request.text().toUpperCase(Locale.ROOT));
    }

    public record RegisterRequest(
            @NotBlank @Pattern(regexp = "[a-zA-Z0-9_-]{3,40}", message = "账号需为3-40位字母数字下划线或短横线") String username,
            @NotEmpty(message = "密码不能为空") String password) { }
    public record ExampleRequest(@NotBlank @Size(max = 1000, message = "文本最多1000个字符") String text) { }
}
