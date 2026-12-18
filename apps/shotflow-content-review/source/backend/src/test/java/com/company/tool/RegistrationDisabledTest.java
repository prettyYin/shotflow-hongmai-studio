package com.company.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:starter-closed;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa", "spring.datasource.password=",
        "spring.datasource.driver-class-name=org.h2.Driver", "app.admin-username=", "app.admin-password=",
        "app.registration-enabled=false"
})
@AutoConfigureMockMvc
@Transactional
class RegistrationDisabledTest {
    private static final String BODY = "{\"username\":\"newmember\",\"password\":\"correct-horse-battery\",\"role\":\"ADMIN\"}";
    @Autowired MockMvc mvc;
    @Autowired UserStore users;
    @Autowired AuditStore audit;

    @Test
    void closedSelfRegistrationStillAllowsAdminToCreateMember() throws Exception {
        mvc.perform(post("/api/auth/register").with(csrf()).contentType(MediaType.APPLICATION_JSON).content(BODY))
                .andExpect(status().isForbidden());
        assertThat(users.find("newmember")).isEmpty();
        mvc.perform(post("/api/admin/users").with(csrf()).with(user("admin").roles("ADMIN"))
                .contentType(MediaType.APPLICATION_JSON).content(BODY)).andExpect(status().isCreated());
        assertThat(users.find("newmember").orElseThrow().role()).isEqualTo("MEMBER");
        assertThat(audit.latest()).anyMatch(event -> event.event().equals("CREATE_MEMBER") && event.actor().equals("admin"));
    }

    @Test
    void ordinaryMemberCannotCreateAccounts() throws Exception {
        mvc.perform(post("/api/admin/users").with(csrf()).with(user("member").roles("MEMBER"))
                .contentType(MediaType.APPLICATION_JSON).content(BODY)).andExpect(status().isForbidden());
        assertThat(users.find("newmember")).isEmpty();
    }
}
