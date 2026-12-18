package com.company.tool;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.List;

import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.userdetails.User;

/** Immutable credential identity survives Spring erasing the authentication password. */
public final class AccountPrincipal extends User {
    private static final long serialVersionUID = 1L;
    private final long accountId;
    private final boolean mustChangePassword;
    private final byte[] credentialFingerprint;

    public AccountPrincipal(UserStore.UserAccount account) {
        super(account.username(), account.passwordHash(), List.of(new SimpleGrantedAuthority("ROLE_" + account.role())));
        accountId = account.id();
        mustChangePassword = account.mustChangePassword();
        credentialFingerprint = fingerprint(account.passwordHash());
    }

    public long accountId() { return accountId; }
    public boolean mustChangePassword() { return mustChangePassword; }

    public boolean matches(UserStore.UserAccount account) {
        return accountId == account.id() && getUsername().equals(account.username()) && mustChangePassword == account.mustChangePassword()
                && MessageDigest.isEqual(credentialFingerprint, fingerprint(account.passwordHash()));
    }

    private static byte[] fingerprint(String hash) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(hash.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("当前JDK不支持SHA-256", ex);
        }
    }
}
