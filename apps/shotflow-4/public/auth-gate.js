(function () {
  if (window.self !== window.top) return;
  const TOKEN_KEY = "ks_ops_token";
  document.documentElement.style.visibility = "hidden";

  async function checkAuth() {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return false;
    try {
      const res = await fetch("/api/v1/auth/me", {
        headers: { Authorization: "Bearer " + token }
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  function showLoginOverlay() {
    const overlay = document.createElement("div");
    overlay.id = "shotflow-auth-gate";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:999999;background:#f8fafc;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;visibility:visible;";
    overlay.innerHTML = `
      <div style="width:100%;max-width:380px;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;padding:32px;box-shadow:0 10px 30px rgba(15,23,42,0.08);">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
          <span style="width:32px;height:32px;border-radius:8px;background:#2563eb;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:700;">红</span>
          <h2 style="margin:0;font-size:18px;color:#0f172a;font-weight:600;">红擎 ShotFlow · 运营极效工坊</h2>
        </div>
        <p style="margin:0 0 22px;font-size:13px;color:#64748b;">请先使用红脉工坊账号登录以进入工作台</p>
        <form id="sf-login-form" style="display:flex;flex-direction:column;gap:14px;">
          <div>
            <label style="display:block;font-size:12px;color:#475569;margin-bottom:6px;">用户名</label>
            <input id="sf-username" type="text" required autocomplete="username" placeholder="请输入用户名"
              style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;outline:none;" />
          </div>
          <div>
            <label style="display:block;font-size:12px;color:#475569;margin-bottom:6px;">密码</label>
            <input id="sf-password" type="password" required autocomplete="current-password" placeholder="请输入密码"
              style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;outline:none;" />
          </div>
          <div id="sf-login-err" style="display:none;font-size:12px;color:#dc2626;background:#fef2f2;border:1px solid #fecaca;padding:8px 10px;border-radius:6px;"></div>
          <button type="submit" id="sf-login-btn"
            style="margin-top:4px;padding:11px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:14px;font-weight:600;cursor:pointer;">
            登录进入工作台
          </button>
        </form>
      </div>
    `;
    document.body.appendChild(overlay);
    document.documentElement.style.visibility = "visible";

    const form = document.getElementById("sf-login-form");
    const errEl = document.getElementById("sf-login-err");
    const btn = document.getElementById("sf-login-btn");

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errEl.style.display = "none";
      btn.disabled = true;
      btn.textContent = "登录中...";
      try {
        const username = document.getElementById("sf-username").value.trim();
        const password = document.getElementById("sf-password").value;
        const res = await fetch("/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.access_token) {
          throw new Error(data.detail || "用户名或密码错误");
        }
        localStorage.setItem(TOKEN_KEY, data.access_token);
        overlay.remove();
      } catch (err) {
        errEl.textContent = err.message || "登录失败";
        errEl.style.display = "block";
        btn.disabled = false;
        btn.textContent = "登录进入工作台";
      }
    });
  }

  checkAuth().then((ok) => {
    if (ok) {
      document.documentElement.style.visibility = "visible";
    } else if (document.body) {
      showLoginOverlay();
    } else {
      window.addEventListener("DOMContentLoaded", showLoginOverlay, { once: true });
    }
  });
})();
