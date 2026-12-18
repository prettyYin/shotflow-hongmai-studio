package com.company.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.HashMap;
import java.util.Map;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:account-update;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa", "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver", "app.admin-username=", "app.admin-password="
})
@AutoConfigureMockMvc
@Transactional
class AccountUpdateTest {
    @Autowired MockMvc mvc;
    @Autowired UserStore users;
    @Autowired PasswordEncoder encoder;
    @Autowired AuditStore audit;
    @Autowired ObjectMapper mapper;

    @Test
    void renameAndPasswordUpdatePreserveIdentityRoleAndInvalidateEveryOldSession() throws Exception {
        users.create("original", encoder.encode("old-password"), "ADMIN");
        long id = users.find("original").orElseThrow().id();
        var first = login("original", "old-password");
        var second = login("original", "old-password");
        mvc.perform(post("/api/auth/account").session(first).with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(body("renamed", "old-password", "1")))
                .andExpect(status().isOk()).andExpect(jsonPath("$.message").value("账号信息已更新，请重新登录"));
        assertThat(first.isInvalid()).isTrue();
        mvc.perform(get("/api/auth/me").session(second)).andExpect(status().isUnauthorized());
        assertThat(second.isInvalid()).isTrue();
        assertThat(users.find("original")).isEmpty();
        var updated = users.find("renamed").orElseThrow();
        assertThat(updated.id()).isEqualTo(id);
        assertThat(updated.role()).isEqualTo("ADMIN");
        assertThat(encoder.matches("1", updated.passwordHash())).isTrue();
        assertThat(updated.passwordHash()).isNotEqualTo("1");
        rejectedLogin("original", "old-password");
        rejectedLogin("renamed", "old-password");
        mvc.perform(get("/api/auth/me").session(login("renamed", "1")))
                .andExpect(status().isOk()).andExpect(jsonPath("$.username").value("renamed"));
        assertThat(audit.latest()).extracting(AuditStore.AuditEvent::event).contains("ACCOUNT_UPDATE");
    }

    @Test
    void renameOnlyKeepsPasswordAndPasswordOnlyKeepsUsernameAndEntireLongPassword() throws Exception {
        users.create("renameonly", encoder.encode(" "), "MEMBER");
        var before = users.find("renameonly").orElseThrow();
        mvc.perform(post("/api/auth/account").session(login("renameonly", " ")).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content(body("newname", " ", "")))
                .andExpect(status().isOk());
        String renamedHash = users.find("newname").orElseThrow().passwordHash();
        assertThat(renamedHash).isNotEqualTo(before.passwordHash());
        assertThat(encoder.matches(" ", renamedHash)).isTrue();
        String prefix = "密".repeat(100);
        String replacement = prefix + "甲";
        mvc.perform(post("/api/auth/account").session(login("newname", " ")).with(csrf())
                .contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsString(Map.of("currentPassword", " ", "newPassword", replacement))))
                .andExpect(status().isOk());
        login("newname", replacement);
        rejectedLogin("newname", prefix + "乙");
    }

    @Test
    void wrongPasswordInvalidUsernameAndNoChangeLeaveAccountAndSessionUntouched() throws Exception {
        users.create("unchanged", encoder.encode("current-secret"), "MEMBER");
        var before = users.find("unchanged").orElseThrow();
        var session = login("unchanged", "current-secret");
        for (String request : new String[] {
                body("changed", "wrong-secret", "new-secret"),
                body("!", "current-secret", "new-secret"),
                body("", "current-secret", ""),
                body("unchanged", "current-secret", "current-secret"),
                "{\"username\":\"changed\",\"newPassword\":\"new-secret\"}"}) {
            String response = mvc.perform(post("/api/auth/account").session(session).with(csrf())
                    .contentType(MediaType.APPLICATION_JSON).content(request))
                    .andExpect(status().isBadRequest()).andReturn().getResponse().getContentAsString();
            assertThat(response).doesNotContain("current-secret", "wrong-secret", "new-secret", "passwordHash");
        }
        assertThat(users.find("unchanged").orElseThrow()).isEqualTo(before);
        assertThat(session.isInvalid()).isFalse();
        mvc.perform(get("/api/auth/me").session(session)).andExpect(status().isOk());
    }

    @Test
    void conflictingRenameCannotPartiallyChangePasswordOrRevokeSession() throws Exception {
        users.create("owner", encoder.encode("original-password"), "MEMBER");
        users.create("occupied", encoder.encode("other-password"), "MEMBER");
        var before = users.find("owner").orElseThrow();
        var session = login("owner", "original-password");
        mvc.perform(post("/api/auth/account").session(session).with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(body("occupied", "original-password", "replacement")))
                .andExpect(status().isConflict());
        assertThat(users.find("owner").orElseThrow()).isEqualTo(before);
        assertThat(session.isInvalid()).isFalse();
        mvc.perform(get("/api/auth/me").session(session)).andExpect(status().isOk());
    }

    @Test
    void accountUpdateRequiresAuthenticationAndCsrf() throws Exception {
        users.create("protected", encoder.encode("secret"), "MEMBER");
        mvc.perform(post("/api/auth/account").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(body("changed", "secret", "new"))).andExpect(status().isUnauthorized());
        var session = login("protected", "secret");
        mvc.perform(post("/api/auth/account").session(session).contentType(MediaType.APPLICATION_JSON)
                .content(body("changed", "secret", "new"))).andExpect(status().isForbidden());
        assertThat(users.find("protected")).isPresent();
    }

    @Test
    void renamedBootstrapAdminIsNotRecreatedOnRestart() throws Exception {
        var bootstrap = new AdminBootstrap(users, audit, encoder, "admin", "123456");
        bootstrap.run(null);
        mvc.perform(post("/api/auth/account").session(login("admin", "123456")).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content(body("renamedadmin", "123456", "")))
                .andExpect(status().isOk());
        bootstrap.run(null);
        assertThat(users.find("admin")).isEmpty();
        assertThat(users.find("renamedadmin").orElseThrow().role()).isEqualTo("ADMIN");
    }

    @Test
    void renamingBackCannotReviveAnUnusedOldSession() throws Exception {
        users.create("returnname", encoder.encode("password"), "MEMBER");
        var oldSession = login("returnname", "password");
        mvc.perform(post("/api/auth/account").session(login("returnname", "password")).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content(body("temporary", "password", "")))
                .andExpect(status().isOk());
        mvc.perform(post("/api/auth/account").session(login("temporary", "password")).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content(body("returnname", "password", "")))
                .andExpect(status().isOk());
        mvc.perform(get("/api/auth/me").session(oldSession)).andExpect(status().isUnauthorized());
        assertThat(oldSession.isInvalid()).isTrue();
    }

    @Test
    void staleCredentialUpdateCannotOverwriteCommittedChange() {
        users.create("stale", encoder.encode("old"), "MEMBER");
        var before = users.find("stale").orElseThrow();
        assertThat(users.updateCredentials(before, "fresh", encoder.encode("new"))).isTrue();
        assertThat(users.updateCredentials(before, "overwritten", encoder.encode("other"))).isFalse();
        assertThat(users.find("fresh")).isPresent();
        assertThat(users.find("overwritten")).isEmpty();
    }

    private String body(String username, String currentPassword, String newPassword) throws Exception {
        Map<String, String> body = new HashMap<>();
        body.put("username", username); body.put("currentPassword", currentPassword); body.put("newPassword", newPassword);
        return mapper.writeValueAsString(body);
    }

    private MockHttpSession login(String username, String password) throws Exception {
        var csrfResult = mvc.perform(get("/api/auth/csrf")).andExpect(status().isOk()).andReturn();
        var session = (MockHttpSession) csrfResult.getRequest().getSession(false);
        var token = mapper.readTree(csrfResult.getResponse().getContentAsString());
        mvc.perform(post("/api/auth/login").session(session)
                .header(token.get("headerName").asText(), token.get("token").asText())
                .param("username", username).param("password", password)).andExpect(status().isOk());
        return session;
    }

    private void rejectedLogin(String username, String password) throws Exception {
        mvc.perform(post("/api/auth/login").with(csrf()).param("username", username).param("password", password))
                .andExpect(status().isUnauthorized());
    }
}
