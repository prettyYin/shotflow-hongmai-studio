package com.company.tool;

import java.util.List;
import java.util.Optional;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class UserStore {
    private final JdbcTemplate jdbc;

    public UserStore(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    /** 按账号查找用户。密码哈希仅限认证使用，不得直接作为接口返回值。 */
    public Optional<UserAccount> find(String username) {
        return jdbc.query("SELECT id, username, password_hash, role, must_change_password FROM app_user WHERE username = ?",
                (rs, row) -> new UserAccount(rs.getLong("id"), rs.getString("username"),
                        rs.getString("password_hash"), rs.getString("role"), rs.getBoolean("must_change_password")), username).stream().findFirst();
    }

    public Optional<UserAccount> findById(long id) {
        return jdbc.query("SELECT id, username, password_hash, role, must_change_password FROM app_user WHERE id = ?",
                (rs, row) -> new UserAccount(rs.getLong("id"), rs.getString("username"),
                        rs.getString("password_hash"), rs.getString("role"), rs.getBoolean("must_change_password")), id).stream().findFirst();
    }

    public boolean hasAdmin() {
        return jdbc.queryForObject("SELECT COUNT(*) FROM app_user WHERE role = 'ADMIN'", Long.class) > 0;
    }

    /** Conditional update prevents a stale request from overwriting a concurrent account change. */
    public boolean updateCredentials(UserAccount before, String username, String passwordHash) {
        return jdbc.update("UPDATE app_user SET username = ?, password_hash = ?, must_change_password = FALSE WHERE id = ? AND username = ? AND password_hash = ?",
                username, passwordHash, before.id(), before.username(), before.passwordHash()) == 1;
    }

    /** 保存已编码的密码；角色仅由服务端指定。 */
    public void create(String username, String hash, String role) { create(username, hash, role, false); }
    public void create(String username, String hash, String role, boolean mustChangePassword) {
        jdbc.update("INSERT INTO app_user (username, password_hash, role, must_change_password) VALUES (?, ?, ?, ?)", username, hash, role, mustChangePassword);
    }

    public List<UserSummary> list() {
        return jdbc.query("SELECT id, username, role FROM app_user ORDER BY id LIMIT 100",
                (rs, row) -> new UserSummary(rs.getLong("id"), rs.getString("username"), rs.getString("role")));
    }

    public record UserAccount(long id, String username, String passwordHash, String role, boolean mustChangePassword) { }
    public record UserSummary(long id, String username, String role) { }
}
