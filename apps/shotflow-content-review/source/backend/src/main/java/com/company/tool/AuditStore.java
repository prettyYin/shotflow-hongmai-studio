package com.company.tool;

import java.time.Instant;
import java.util.Calendar;
import java.util.List;
import java.util.TimeZone;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class AuditStore {
    private final JdbcTemplate jdbc;

    public AuditStore(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    /** 只写白名单元数据；调用者不得传入请求体、密码、令牌或报文头。 */
    public void record(String actor, String event, String outcome) {
        jdbc.update("INSERT INTO audit_event (actor, event, outcome) VALUES (?, ?, ?)", actor, event, outcome);
    }

    /** 返回最近一百条日志，避免无界读取；本模板日志尚不具备防篡改保证。 */
    public List<AuditEvent> latest() {
        return jdbc.query("SELECT id, actor, event, outcome, occurred_at FROM audit_event ORDER BY id DESC LIMIT 100",
                (rs, row) -> new AuditEvent(rs.getLong("id"), rs.getString("actor"), rs.getString("event"),
                        rs.getString("outcome"), rs.getTimestamp("occurred_at",
                                Calendar.getInstance(TimeZone.getTimeZone("UTC"))).toInstant()));
    }

    public record AuditEvent(long id, String actor, String event, String outcome, Instant occurredAt) { }
}
