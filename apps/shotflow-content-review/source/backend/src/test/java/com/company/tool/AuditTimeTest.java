package com.company.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Calendar;
import java.util.TimeZone;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:audit-time;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa", "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver",
        "spring.datasource.hikari.connection-init-sql=SET TIME ZONE 'UTC'",
        "app.admin-username=", "app.admin-password="
})
@AutoConfigureMockMvc
@Transactional
class AuditTimeTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired AuditStore audit;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper mapper;

    @Test
    void storedInstantAndApiRemainUtcRegardlessOfJvmTimezone() throws Exception {
        Instant expected = Instant.parse("2026-11-05T16:25:59Z");
        jdbc.update(connection -> {
            var statement = connection.prepareStatement(
                    "INSERT INTO audit_event (actor, event, outcome, occurred_at) VALUES ('admin', 'LOGIN', 'SUCCESS', ?)");
            statement.setTimestamp(1, Timestamp.from(expected), Calendar.getInstance(TimeZone.getTimeZone("UTC")));
            return statement;
        });
        assertThat(audit.latest().get(0).occurredAt()).isEqualTo(expected);
        String body = mvc.perform(get("/api/admin/logs").with(user("admin").roles("ADMIN")))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertThat(mapper.readTree(body).get(0).get("occurredAt").asText())
                .isEqualTo("2026-11-05T16:25:59Z");
    }

    @Test
    void newlyRecordedEventUsesCurrentInstant() {
        Instant before = Instant.now().minusSeconds(1);
        audit.record("admin", "LOGIN", "SUCCESS");
        assertThat(audit.latest().get(0).occurredAt()).isBetween(before, Instant.now().plusSeconds(1));
    }
}
