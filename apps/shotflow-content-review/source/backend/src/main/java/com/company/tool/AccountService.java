package com.company.tool;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class AccountService {
    private final UserStore users;
    private final PasswordEncoder encoder;
    private final AuditStore audit;

    public AccountService(UserStore users, PasswordEncoder encoder, AuditStore audit) {
        this.users = users; this.encoder = encoder; this.audit = audit;
    }

    @Transactional
    public void update(AccountPrincipal principal, String username, String currentPassword, String newPassword) {
        UserStore.UserAccount before = users.findById(principal.accountId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "请重新登录"));
        if (!principal.matches(before)) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "账号信息已变更，请重新登录");
        }
        if (!PasswordRules.valid(currentPassword) || !encoder.matches(currentPassword, before.passwordHash())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "当前密码不正确");
        }
        String target = username == null || username.isEmpty() ? before.username() : username;
        if (!target.matches("[a-zA-Z0-9_-]{3,40}")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "账号需为3-40位字母数字下划线或短横线");
        }
        boolean changePassword = newPassword != null && !newPassword.isEmpty();
        if (target.equals(before.username()) && (!changePassword || encoder.matches(newPassword, before.passwordHash()))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请修改账号或密码后再保存");
        }
        // Refresh the salt even on rename-only updates. Renaming back must never revive an old session.
        String hash = encoder.encode(changePassword ? newPassword : currentPassword);
        try {
            if (!users.updateCredentials(before, target, hash)) {
                throw new ResponseStatusException(HttpStatus.CONFLICT, "账号信息已变更，请重新登录后重试");
            }
        } catch (DuplicateKeyException ex) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "账号已存在");
        }
        audit.record(before.username(), "ACCOUNT_UPDATE", "SUCCESS");
    }
}
