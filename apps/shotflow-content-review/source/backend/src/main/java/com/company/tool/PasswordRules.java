package com.company.tool;

public final class PasswordRules {
    private PasswordRules() { }

    public static boolean valid(String password) {
        return password != null && !password.isEmpty();
    }
}
