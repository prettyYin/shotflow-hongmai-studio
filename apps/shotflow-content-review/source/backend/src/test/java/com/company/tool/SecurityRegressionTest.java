package com.company.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doThrow;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:starter;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa", "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver", "app.admin-username=", "app.admin-password="
})
@AutoConfigureMockMvc
@Transactional
class SecurityRegressionTest {
    @Autowired MockMvc mvc;
    @Autowired UserStore users;
    @MockitoSpyBean AuditStore audit;
    @Autowired PasswordEncoder encoder;
    @Autowired ObjectMapper mapper;

    @Test
    void anonymousCannotReadPrivateData() throws Exception {
        mvc.perform(get("/api/auth/me")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/admin/logs")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/tools/example")).andExpect(status().isUnauthorized());
    }

    @Test
    void allPublicWriteEndpointsStillRequireCsrf() throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"member\",\"password\":\"correct-horse-battery\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/auth/login").param("username", "member").param("password", "correct-horse-battery"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/auth/logout").with(user("member"))).andExpect(status().isForbidden());
        assertThat(users.find("member")).isEmpty();
    }

    @Test
    void registrationCannotGrantAdminAndStoresOnlyPasswordHash() throws Exception {
        mvc.perform(post("/api/auth/register").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"member\",\"password\":\"correct-horse-battery\",\"role\":\"ADMIN\"}"))
                .andExpect(status().isCreated());
        UserStore.UserAccount account = users.find("member").orElseThrow();
        assertThat(account.role()).isEqualTo("MEMBER");
        assertThat(account.passwordHash()).isNotEqualTo("correct-horse-battery");
        assertThat(encoder.matches("correct-horse-battery", account.passwordHash())).isTrue();
        mvc.perform(get("/api/admin/logs").with(user("member").roles("MEMBER")))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/admin/users").with(user("member").roles("MEMBER")))
                .andExpect(status().isForbidden());
    }

    @Test
    void auditContainsMetadataButNeverSubmittedTextOrCredentials() throws Exception {
        String secretText = "PRIVATE_PAYLOAD_DO_NOT_LOG";
        mvc.perform(post("/api/tools/example").with(user("member").roles("MEMBER")).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content("{\"text\":\"" + secretText + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.result").value(secretText));
        String result = mvc.perform(get("/api/admin/logs").with(user("admin").roles("ADMIN")))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].event").value("EXAMPLE_RUN"))
                .andReturn().getResponse().getContentAsString();
        assertThat(result).doesNotContain(secretText, "password", "Cookie", "Authorization");
    }

    @Test
    void userListNeverExposesPasswordHashes() throws Exception {
        users.create("member", encoder.encode("correct-horse-battery"), "MEMBER");
        String response = mvc.perform(get("/api/admin/users").with(user("admin").roles("ADMIN")))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].username").value("member"))
                .andReturn().getResponse().getContentAsString();
        assertThat(response).doesNotContain("password", "$2");
    }

    @Test
    void realCsrfSessionSupportsLoginMeAndLogout() throws Exception {
        users.create("sessionuser", encoder.encode("correct-horse-battery"), "MEMBER");
        var csrfResult = mvc.perform(get("/api/auth/csrf")).andExpect(status().isOk()).andReturn();
        MockHttpSession session = (MockHttpSession) csrfResult.getRequest().getSession(false);
        var csrfData = mapper.readTree(csrfResult.getResponse().getContentAsString());
        String oldId = session.getId();
        mvc.perform(post("/api/auth/login").session(session)
                .header(csrfData.get("headerName").asText(), csrfData.get("token").asText())
                .param("username", "sessionuser").param("password", "correct-horse-battery"))
                .andExpect(status().isOk());
        assertThat(session.getId()).isNotEqualTo(oldId);
        mvc.perform(get("/api/auth/me").session(session)).andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("sessionuser"))
                .andExpect(jsonPath("$.role").value("MEMBER"));
        var freshResult = mvc.perform(get("/api/auth/csrf").session(session)).andReturn();
        var freshCsrf = mapper.readTree(freshResult.getResponse().getContentAsString());
        mvc.perform(post("/api/auth/logout").session(session)
                .header(freshCsrf.get("headerName").asText(), freshCsrf.get("token").asText()))
                .andExpect(status().isOk());
        assertThat(session.isInvalid()).isTrue();
        mvc.perform(get("/api/auth/me")).andExpect(status().isUnauthorized());
        assertThat(audit.latest()).extracting(AuditStore.AuditEvent::event).contains("LOGIN", "LOGOUT");
    }

    @Test
    void auditFailureCannotPreventLogoutAndSessionInvalidation() throws Exception {
        users.create("logoutuser", encoder.encode("correct-horse-battery"), "MEMBER");
        var csrfResult = mvc.perform(get("/api/auth/csrf")).andReturn();
        MockHttpSession session = (MockHttpSession) csrfResult.getRequest().getSession(false);
        var token = mapper.readTree(csrfResult.getResponse().getContentAsString());
        mvc.perform(post("/api/auth/login").session(session)
                .header(token.get("headerName").asText(), token.get("token").asText())
                .param("username", "logoutuser").param("password", "correct-horse-battery"))
                .andExpect(status().isOk());
        doThrow(new IllegalStateException("simulated audit outage")).when(audit).record("logoutuser", "LOGOUT", "SUCCESS");
        mvc.perform(post("/api/auth/logout").session(session).with(csrf())).andExpect(status().isOk());
        assertThat(session.isInvalid()).isTrue();
        mvc.perform(get("/api/auth/me")).andExpect(status().isUnauthorized());
    }

    @Test
    void shortAndWhitespacePasswordsCanRegisterAndLogin() throws Exception {
        registerAndLogin("shortuser", "1");
        registerAndLogin("spaceuser", " ");
    }

    @Test
    void longUnicodePasswordUsesItsEntireValueForLogin() throws Exception {
        String prefix = "密".repeat(100);
        registerAndLogin("longuser", prefix + "甲");
        mvc.perform(post("/api/auth/login").with(csrf())
                .param("username", "longuser").param("password", prefix + "乙"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void missingAndEmptyPasswordsAreRejected() throws Exception {
        for (String body : new String[] {"{\"username\":\"member\"}",
                "{\"username\":\"member\",\"password\":null}",
                "{\"username\":\"member\",\"password\":\"\"}"}) {
            mvc.perform(post("/api/auth/register").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                    .content(body)).andExpect(status().isBadRequest());
        }
        assertThat(users.find("member")).isEmpty();
    }

    @Test
    void existingBcryptAccountStillAuthenticatesWithoutAcceptingLongerSuffix() throws Exception {
        String password = "x".repeat(72);
        String previousHash = new BCryptPasswordEncoder(12).encode(password);
        users.create("legacyuser", previousHash, "MEMBER");
        mvc.perform(post("/api/auth/login").with(csrf())
                .param("username", "legacyuser").param("password", password))
                .andExpect(status().isOk());
        mvc.perform(post("/api/auth/login").with(csrf())
                .param("username", "legacyuser").param("password", password + "suffix"))
                .andExpect(status().isUnauthorized());
        assertThat(users.find("legacyuser").orElseThrow().passwordHash()).isEqualTo(previousHash);
    }

    @Test
    void initialAdminUsesConfiguredShortPasswordAndDoesNotOverwriteExistingAccount() throws Exception {
        AdminBootstrap bootstrap = new AdminBootstrap(users, audit, encoder, "admin", "123456");
        bootstrap.run(null);
        var original = users.find("admin").orElseThrow();
        assertThat(original.role()).isEqualTo("ADMIN");
        mvc.perform(post("/api/auth/login").with(csrf())
                .param("username", "admin").param("password", "123456"))
                .andExpect(status().isOk());
        new AdminBootstrap(users, audit, encoder, "admin", "replacement").run(null);
        assertThat(users.find("admin").orElseThrow()).isEqualTo(original);
        assertThat(encoder.matches("123456", original.passwordHash())).isTrue();
        assertThat(encoder.matches("replacement", original.passwordHash())).isFalse();
    }

    private void registerAndLogin(String username, String password) throws Exception {
        mvc.perform(post("/api/auth/register").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(mapper.writeValueAsString(java.util.Map.of("username", username, "password", password))))
                .andExpect(status().isCreated());
        assertThat(users.find(username).orElseThrow().role()).isEqualTo("MEMBER");
        assertThat(encoder.matches(password, users.find(username).orElseThrow().passwordHash())).isTrue();
        mvc.perform(post("/api/auth/login").with(csrf())
                .param("username", username).param("password", password))
                .andExpect(status().isOk());
    }

    @Test
    void malformedInputDoesNotEchoPassword() throws Exception {
        String response = mvc.perform(post("/api/auth/register").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"!\",\"password\":\"PRIVATE_PASSWORD\"}"))
                .andExpect(status().isBadRequest()).andReturn().getResponse().getContentAsString();
        assertThat(response).doesNotContain("PRIVATE_PASSWORD", "passwordHash", "rejectedValue");
    }
}
