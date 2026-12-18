package com.company.tool;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class RegistrationService {
    private final UserStore users;
    private final AuditStore audit;
    private final PasswordEncoder encoder;
    private final boolean enabled;

    public RegistrationService(UserStore users, AuditStore audit, PasswordEncoder encoder,
            @Value("${app.registration-enabled:true}") boolean enabled) {
        this.users = users; this.audit = audit; this.encoder = encoder; this.enabled = enabled;
    }

    /** 注册仅创建普通成员，不能由请求指定权限。 */
    @Transactional
    public void register(String username, String password) {
        if (!enabled) { throw new ResponseStatusException(HttpStatus.FORBIDDEN, "当前工具未开放注册，请联系管理员"); }
        createMember(username, password, false);
        audit.record(username, "REGISTER", "SUCCESS");
    }

    /** 管理员创建普通成员；关闭自助注册后仍可通过此入口分配试用账号。 */
    @Transactional
    public void createMemberByAdmin(String actor, String username, String password) {
        createMember(username, password, true);
        audit.record(actor, "CREATE_MEMBER", "SUCCESS");
    }

    private void createMember(String username, String password, boolean mustChangePassword) {
        if (!PasswordRules.valid(password)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "密码不能为空");
        }
        try {
            users.create(username, encoder.encode(password), "MEMBER", mustChangePassword);
        } catch (DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "账号已存在");
        }
    }
}
