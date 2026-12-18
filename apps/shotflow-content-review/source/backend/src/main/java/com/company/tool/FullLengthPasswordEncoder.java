package com.company.tool;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;

import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

/** Hash the complete UTF-8 password before BCrypt, with an unambiguous stored format. */
public final class FullLengthPasswordEncoder implements PasswordEncoder {
    private static final String PREFIX = "{bcrypt-sha256}";
    private final BCryptPasswordEncoder bcrypt = new BCryptPasswordEncoder(12);

    @Override
    public String encode(CharSequence rawPassword) {
        if (rawPassword == null || rawPassword.isEmpty()) {
            throw new IllegalArgumentException("密码不能为空");
        }
        return PREFIX + bcrypt.encode(prehash(rawPassword));
    }

    @Override
    public boolean matches(CharSequence rawPassword, String encodedPassword) {
        if (rawPassword == null || rawPassword.isEmpty() || encodedPassword == null) { return false; }
        if (encodedPassword.startsWith(PREFIX)) {
            return bcrypt.matches(prehash(rawPassword), encodedPassword.substring(PREFIX.length()));
        }
        // Previous accounts used raw BCrypt and only accepted passwords up to 72 UTF-8 bytes.
        // Reject a longer candidate instead of accepting a matching truncated prefix.
        if (rawPassword.toString().getBytes(StandardCharsets.UTF_8).length > 72) { return false; }
        return bcrypt.matches(rawPassword, encodedPassword);
    }

    private static String prehash(CharSequence password) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256")
                    .digest(password.toString().getBytes(StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(hash);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }
}
