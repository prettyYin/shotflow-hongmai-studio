package com.company.tool;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;

import org.junit.jupiter.api.Test;

class LoginThrottleTest {
    @Test
    void allowsFiveAttemptsThenRecoversAfterWindow() {
        MutableClock clock = new MutableClock();
        LoginThrottleFilter filter = new LoginThrottleFilter(mock(AuditStore.class), clock);
        for (int i = 0; i < 5; i++) { assertThat(filter.allow("127.0.0.1")).isTrue(); }
        assertThat(filter.allow("127.0.0.1")).isFalse();
        assertThat(filter.allow("127.0.0.2")).isTrue();
        clock.now = 60_001;
        assertThat(filter.allow("127.0.0.1")).isTrue();
    }

    @Test
    void accountsBehindSameProxyDoNotShareTheirAttemptBudget() {
        LoginThrottleFilter filter = new LoginThrottleFilter(mock(AuditStore.class), new MutableClock());
        String first = LoginThrottleFilter.bucketKey("172.18.0.2", "firstuser");
        String second = LoginThrottleFilter.bucketKey("172.18.0.2", "seconduser");
        for (int i = 0; i < 5; i++) { assertThat(filter.allow(first)).isTrue(); }
        assertThat(filter.allow(first)).isFalse();
        assertThat(filter.allow(second)).isTrue();
        assertThat(first).isEqualTo(LoginThrottleFilter.bucketKey("172.18.0.2", "FIRSTUSER"));
        assertThat(first).hasSize(64).doesNotContain("firstuser", "172.18.0.2");
        assertThat(LoginThrottleFilter.bucketKey("172.18.0.2", "x".repeat(100_000)))
                .isEqualTo(LoginThrottleFilter.bucketKey("172.18.0.2", "!"));
    }

    @Test
    void mapCapacityRefusesNewKeysButExistingWindowStillRecovers() {
        MutableClock clock = new MutableClock();
        LoginThrottleFilter filter = new LoginThrottleFilter(mock(AuditStore.class), clock);
        for (int i = 0; i < 10_000; i++) { assertThat(filter.allow("key-" + i)).isTrue(); }
        assertThat(filter.allow("overflow")).isFalse();
        assertThat(filter.allow("key-0")).isTrue();
        clock.now = 60_001;
        assertThat(filter.allow("overflow")).isTrue();
    }

    private static final class MutableClock extends Clock {
        long now;
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return Instant.ofEpochMilli(now); }
    }
}
