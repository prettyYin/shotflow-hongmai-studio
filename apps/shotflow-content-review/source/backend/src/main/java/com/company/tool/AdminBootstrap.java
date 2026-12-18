package com.company.tool;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
public class AdminBootstrap implements ApplicationRunner {
    private final UserStore users;
    private final AuditStore audit;
    private final PasswordEncoder encoder;
    private final String username;
    private final String password;
    private final String demoUsername;
    private final String demoPassword;

    public AdminBootstrap(UserStore users, AuditStore audit, PasswordEncoder encoder,
            @Value("${app.admin-username:}") String username, @Value("${app.admin-password:}") String password,
            @Value("${app.demo-username:}") String demoUsername, @Value("${app.demo-password:}") String demoPassword) {
        this.users = users; this.audit = audit; this.encoder = encoder; this.username = username; this.password = password;
        this.demoUsername = demoUsername; this.demoPassword = demoPassword;
    }

    /** 显式初始化管理员；不会将第一个注册者提权，也不会覆盖已有账号或密码。 */
    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        if (username.isEmpty() && password.isEmpty()) { return; }
        if (!username.matches("[a-zA-Z0-9_-]{3,40}") || !PasswordRules.valid(password)) {
            throw new IllegalArgumentException("管理员初始化配置无效：账号3-40位字母数字下划线短横线，密码不能为空");
        }
        // An administrator may have renamed the bootstrap account. Never recreate its old login.
        if (users.hasAdmin() || users.find(username).isPresent()) { return; }
        users.create(username, encoder.encode(password), "ADMIN", true);
        audit.record(username, "ADMIN_BOOTSTRAP", "SUCCESS");
        if (!demoUsername.isEmpty() || !demoPassword.isEmpty()) {
            if (!demoUsername.matches("[a-zA-Z0-9_-]{3,40}") || !PasswordRules.valid(demoPassword)) {
                throw new IllegalArgumentException("演示账号初始化配置无效");
            }
            if (users.find(demoUsername).isEmpty()) {
                users.create(demoUsername, encoder.encode(demoPassword), "MEMBER", true);
                audit.record(demoUsername, "DEMO_BOOTSTRAP", "SUCCESS");
            }
        }
    }
}
