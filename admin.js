/* Admin Panel Controller — Payment Verification, Users & Credits, Plans/Accounts, Conversion Logs, Settings */
(function () {
  const Q = s => document.querySelector(s);
  const Lg = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  const Sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  let _tt = null;
  function toast(msg, type = "") {
    const el = Q("#toast");
    if (!el) return;
    el.textContent = msg;
    el.className = type;
    el.classList.remove("hide");
    clearTimeout(_tt);
    _tt = setTimeout(() => el.classList.add("hide"), 3500);
  }

  function openModal(title, html) {
    Q("#m-title").textContent = title;
    Q("#m-body").innerHTML = html;
    Q("#modal-bg").classList.remove("hide");
  }
  function closeModal() { Q("#modal-bg").classList.add("hide"); }
  Q("#m-close").onclick = closeModal;
  Q("#modal-bg").onclick = e => { if (e.target.id === "modal-bg") closeModal(); };

  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let session = Lg("admin_session");
  if (!session || !session.token) session = null; // drop sessions left by the old app
  let payFilter = "all";
  let D = { users: [], purchases: [], uses: [], plans: [], pay_accounts: [], free: 30, rate: 10, min_deposit: 50 };

  /* Theme */
  let SET = Lg("settings") || { theme: "light" };
  function applyTheme(t) {
    SET.theme = t === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = SET.theme;
    Q("#theme-btn").innerHTML = SET.theme === "dark" ? "🌙 <span>Theme: Dark</span>" : "🖥 <span>Theme: Light</span>";
    Sv("settings", SET);
  }
  applyTheme(SET.theme || "light");
  Q("#theme-btn").onclick = () => applyTheme(SET.theme === "dark" ? "light" : "dark");


  /* ---------- Messages (customer <-> admin) ---------- */
  const CH = { threads: [], active: null, msgs: new Map(), lastId: 0, unread: 0, seen: null, busy: false, q: "" };
  const call = (a, d = {}) => {
    const B = window.FaydaBridge, p_token = session && session.token;
    if (a === "adminThreads") return B.rpc("fayda_admin_threads", { p_token });
    if (a === "adminMsgList") return B.rpc("fayda_admin_msg_list", { p_token, p_email: d.email, p_since: d.since || 0 });
    return B.rpc("fayda_admin_msg_send", { p_token, p_email: d.email, p_text: d.text });
  };
  const fmtT = t => new Date(t).toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" });

  function paintUnread() {
    const n = CH.unread || 0;
    const b = Q("#msg-badge"), d = Q("#msg-dot");
    if (b) { b.textContent = n > 99 ? "99+" : n; b.classList.toggle("hide", !n); }
    if (d) d.classList.toggle("hide", !n);
  }

  function renderThreads() {
    const box = Q("#ch-threads"); if (!box) return;
    const q = CH.q.trim().toLowerCase();
    const list = CH.threads.filter(t => !q || t.email.includes(q));
    box.textContent = "";
    if (!list.length) { const e = document.createElement("small"); e.style.cssText = "padding:10px;color:var(--muted)"; e.textContent = "No conversations yet."; box.appendChild(e); }
    list.forEach(t => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "ch-t" + (t.email === CH.active ? " on" : "");
      const h = document.createElement("b"); h.textContent = t.email;
      if (t.unread) { const s = document.createElement("span"); s.textContent = t.unread; h.appendChild(s); }
      const sm = document.createElement("small"); sm.textContent = (t.from === "admin" ? "You: " : "") + t.last;
      b.append(h, sm);
      b.onclick = () => openThread(t.email);
      box.appendChild(b);
    });
  }

  function renderLog() {
    const log = Q("#ch-log"); if (!log) return;
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
    const all = [...CH.msgs.values()].sort((a, b) => a.id - b.id);
    log.textContent = "";
    if (!CH.active) { const e = document.createElement("div"); e.className = "e"; e.textContent = "Select a conversation or start a new one."; log.appendChild(e); }
    else if (!all.length) { const e = document.createElement("div"); e.className = "e"; e.textContent = "No messages yet. Write the first one below."; log.appendChild(e); }
    all.forEach(m => {
      const d = document.createElement("div");
      d.className = "ch-m " + (m.from === "admin" ? "ad" : "us");
      d.textContent = m.text;
      const s = document.createElement("small");
      s.textContent = (m.from === "admin" ? "You" : CH.active) + " · " + fmtT(m.t) + (m.from === "admin" ? (m.read ? " · seen" : "") : "");
      d.appendChild(s);
      log.appendChild(d);
    });
    if (near) log.scrollTop = log.scrollHeight;
  }

  function renderMessages() {
    Q("#ch-wrap").classList.toggle("has-active", !!CH.active);
    Q("#ch-title").textContent = CH.active || "Select a conversation";
    Q("#ch-in").disabled = Q("#ch-send").disabled = !CH.active;
    renderThreads();
    renderLog();
  }

  async function pullThreads() {
    if (!session) return;
    try {
      const r = await call("adminThreads");
      if (CH.seen !== null && r.unread > CH.seen && !/^#\/messages/.test(location.hash)) {
        const t = r.threads.find(x => x.unread) || {};
        toast("New message" + (t.email ? " from " + t.email : ""), "ok");
      }
      CH.seen = r.unread; CH.unread = r.unread; CH.threads = r.threads;
      paintUnread();
      if (/^#\/messages/.test(location.hash)) renderThreads();
    } catch (e) { if (e.status === 401) logout(); }
  }

  async function pullMessages(reset) {
    const email = CH.active;
    if (!email || !session || CH.busy) return;
    CH.busy = true;
    try {
      const r = await call("adminMsgList", { email, since: reset ? 0 : CH.lastId });
      if (CH.active === email) {
        if (reset) { CH.msgs.clear(); CH.lastId = 0; }
        let fresh = false;
        r.messages.forEach(m => {
          if (!CH.msgs.has(m.id) || CH.msgs.get(m.id).read !== m.read) fresh = true;
          CH.msgs.set(m.id, m); CH.lastId = Math.max(CH.lastId, m.id);
        });
        const t = CH.threads.find(x => x.email === email);
        if (t && t.unread) { CH.unread = Math.max(0, CH.unread - t.unread); t.unread = 0; paintUnread(); }
        if (fresh || reset) { renderLog(); const log = Q("#ch-log"); if (log && reset) log.scrollTop = log.scrollHeight; }
      }
    } catch (e) { if (e.status === 401) logout(); else if (reset) toast(e.message, "err"); }
    CH.busy = false;
  }

  function openThread(email) {
    email = String(email || "").trim().toLowerCase();
    if (!email.includes("@")) return toast("Enter a valid customer email", "err");
    CH.active = email; CH.msgs.clear(); CH.lastId = 0;
    renderMessages();
    pullMessages(true).then(() => { renderThreads(); });
  }

  Q("#ch-new-go").onclick = () => { const v = Q("#ch-new").value; if (v) { openThread(v); Q("#ch-new").value = ""; } };
  Q("#ch-new").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); Q("#ch-new-go").click(); } };
  Q("#ch-q").oninput = e => { CH.q = e.target.value; renderThreads(); };
  Q("#ch-back").onclick = () => { CH.active = null; renderMessages(); };
  Q("#ch-in").onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); Q("#ch-form").requestSubmit(); } };
  Q("#ch-form").onsubmit = async e => {
    e.preventDefault();
    const text = Q("#ch-in").value.trim();
    if (!text || !CH.active) return;
    const email = CH.active, btn = Q("#ch-send");
    btn.disabled = true;
    try {
      const r = await call("adminMsgSend", { email, text });
      Q("#ch-in").value = "";
      if (CH.active === email) { CH.msgs.set(r.message.id, r.message); CH.lastId = Math.max(CH.lastId, r.message.id); renderLog(); const log = Q("#ch-log"); log.scrollTop = log.scrollHeight; }
      pullThreads();
    } catch (err) {
      if (err.status === 401) logout();
      toast(err.message, "err");
    }
    btn.disabled = !CH.active;
    Q("#ch-in").focus();
  };

  setInterval(() => {
    if (!session || document.hidden) return;
    pullThreads();
    if (/^#\/messages/.test(location.hash) && CH.active) pullMessages(false);
  }, 4000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && session) { pullThreads(); pullMessages(false); } });

  /* Live updates: new payments, credits and conversions appear without pressing refresh. */
  let liveSig = "";
  async function livePoll() {
    if (!session || document.hidden) return;
    const page = (location.hash.slice(2) || "overview").split("/")[0];
    if (["plans", "settings", "messages"].includes(page)) return;
    if (!Q("#modal-bg").classList.contains("hide")) return;
    try {
      const d = await window.FaydaBridge.call("adminOverview", { token: session.token });
      const sig = JSON.stringify([d.purchases, d.users, d.uses]);
      if (sig === liveSig) return;
      const known = new Set(D.purchases.map(x => x.ref));
      const fresh = liveSig ? d.purchases.filter(x => x.st === "pending" && !known.has(x.ref)) : [];
      liveSig = sig;
      D = d;
      if (typeof d.unread === "number") CH.unread = d.unread;
      route();
      if (fresh.length) toast(`New payment: ${fresh[0].email} · ${Number(fresh[0].etb).toLocaleString()} ETB`, "ok");
    } catch (e) {
      if (e.status === 401) logout();
    }
  }
  setInterval(livePoll, 2500);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) livePoll(); });

  async function load() {
    if (!session) return false;
    try {
      D = await window.FaydaBridge.call("adminOverview", { token: session.token });
      if (typeof D.unread === "number") CH.unread = D.unread;
      return true;
    } catch (e) {
      if (e.status === 401) logout();
      toast(e.message, "err");
      return false;
    }
  }

  async function act(action, data, okMsg) {
    try {
      const r = await window.FaydaBridge.call(action, { token: session.token, ...data });
      if (okMsg) toast(okMsg, "ok");
      await load();
      route();
      return r;
    } catch (e) {
      if (e.status === 401) logout();
      toast(e.message, "err");
      return null;
    }
  }

  const PAGES = ["overview", "payments", "users", "messages", "plans", "conversions", "settings"];
  function route() {
    const p = (location.hash.slice(2) || "overview").split("/")[0];
    const page = !session ? "login" : PAGES.includes(p) ? p : "overview";
    document.body.classList.toggle("is-login", page === "login");
    Q("#side").classList.toggle("hide", page === "login");
    document.querySelectorAll(".pg").forEach(el => el.classList.toggle("hide", el.id !== "p-" + page));
    document.querySelectorAll("#side nav a, #bnav nav a").forEach(a => a.classList.toggle("on", a.hash === "#/" + page));
    const pending = D.purchases.filter(x => x.st === "pending").length;
    Q("#pend-badge").textContent = pending;
    Q("#pend-badge").classList.toggle("hide", !pending);
    paintUnread();
    ({ overview: renderOverview, payments: renderPayments, users: renderUsers, messages: renderMessages, plans: renderPlansAndPay, conversions: renderConversions, settings: renderSettings })[page]?.();
  }
  addEventListener("hashchange", route);

  function logout() {
    session = null;
    localStorage.removeItem("admin_session");
    route();
  }
  Q("#logout-btn").onclick = logout;
  if (Q("#ov-logout-btn")) Q("#ov-logout-btn").onclick = logout;
  if (Q("#set-logout-btn")) Q("#set-logout-btn").onclick = logout;
  if (Q("#bnav-logout")) Q("#bnav-logout").onclick = e => { e.preventDefault(); logout(); };

  Q("#alf").onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await window.FaydaBridge.call("adminLogin", { email: Q("#a-em").value.trim(), password: Q("#a-pw").value });
      session = { token: r.token };
      Sv("admin_session", session);
      Q("#a-pw").value = "";
      await load();
      location.hash = "#/overview";
      route();
    } catch (err) {
      toast(err.message, "err");
    }
  };

  /* Forgot Password view (Email OTP reset matching screenshot) */
  function setAdminForgotView(open) {
    const signInBox = Q("#adm-signin-box");
    const fpCard = Q("#adm-fp-card");
    const arfEl = Q("#arf");
    if (signInBox) signInBox.classList.toggle("hide", open);
    if (fpCard) {
      fpCard.classList.toggle("hide", !open);
      fpCard.style.display = open ? "block" : "none";
    }
    if (open) {
      const typed = (Q("#a-em") && Q("#a-em").value.trim()) || "";
      if (typed && Q("#adm-fp-email")) Q("#adm-fp-email").value = typed;
      if (arfEl) {
        arfEl.classList.add("hide");
        arfEl.style.display = "none";
      }
      if (Q("#adm-fp-send-btn")) Q("#adm-fp-send-btn").textContent = "Send OTP to Email";
      setTimeout(() => { if (Q("#adm-fp-email")) Q("#adm-fp-email").focus(); }, 40);
    }
  }

  if (Q("#a-forgot")) {
    Q("#a-forgot").onclick = e => {
      e.preventDefault();
      setAdminForgotView(true);
    };
  }
  if (Q("#adm-fp-back-btn")) {
    Q("#adm-fp-back-btn").onclick = () => setAdminForgotView(false);
  }
  if (Q("#adm-fp-send-form")) {
    Q("#adm-fp-send-form").onsubmit = async e => {
      e.preventDefault();
      const email = (Q("#adm-fp-email") && Q("#adm-fp-email").value.trim().toLowerCase()) || "";
      if (!email || !email.includes("@")) return toast("Enter your admin email address", "err");
      const btn = Q("#adm-fp-send-btn");
      if (btn) btn.disabled = true;
      try {
        await window.FaydaBridge.rpc("fayda_admin_forgot", { p_email: email });
        toast("If the email is correct, a code was sent to your recovery inbox", "ok");
        const arfEl = Q("#arf");
        if (arfEl) {
          arfEl.classList.remove("hide");
          arfEl.style.display = "grid";
        }
        if (btn) btn.textContent = "Resend OTP to Email";
        if (Q("#ar-code")) Q("#ar-code").focus();
      } catch (err) {
        console.error("Admin EmailJS reset", err);
        toast(`Email not sent (${err.status || "?"}): ${err.text || err.message || err}`, "err");
      } finally {
        if (btn) btn.disabled = false;
      }
    };
  }
  if (Q("#arf")) {
    Q("#arf").onsubmit = async e => {
      e.preventDefault();
      const email = (Q("#adm-fp-email") && Q("#adm-fp-email").value.trim().toLowerCase()) || "";
      const code = (Q("#ar-code") && Q("#ar-code").value.trim()) || "";
      const newPassword = (Q("#ar-pw") && Q("#ar-pw").value) || "";
      const cfmPassword = (Q("#ar-cfm-pw") && Q("#ar-cfm-pw").value) || "";
      if (!/^\d{6}$/.test(code)) return toast("Enter the 6-digit code", "err");
      if (newPassword.length < 8) return toast("New password must be at least 8 characters", "err");
      if (newPassword !== cfmPassword) return toast("New passwords do not match", "err");
      const btn = Q("#adm-fp-save-btn");
      if (btn) btn.disabled = true;
      try {
        await window.FaydaBridge.rpc("fayda_admin_reset", { p_code: code, p_password: newPassword });
        Q("#arf").reset();
        if (Q("#a-em")) Q("#a-em").value = email;
        if (Q("#a-pw")) Q("#a-pw").value = "";
        setAdminForgotView(false);
        toast("Admin password changed! Sign in with your new password.", "ok");
      } catch (err) {
        toast(err.message || "Could not reset admin password", "err");
      } finally {
        if (btn) btn.disabled = false;
      }
    };
  }

  function receiptUrl(x) {
    return (/\bebirr/i.test(x.method) ? "https://receipt.ebirr.com/" : "https://transactioninfo.ethiotelecom.et/receipt/") + encodeURIComponent(x.ref);
  }

  function buttons(x) {
    const r = esc(x.ref);
    return `<button class="btn o" data-ver="${r}" type="button">🔍 Receipt</button>
      ${x.st !== "approved" ? `<button class="btn ok-b" data-app="${r}" type="button">✓ Approve</button>` : ""}
      ${x.st === "pending" ? `<button class="btn err-b" data-rej="${r}" type="button">✕ Reject</button>` : ""}
      ${x.st !== "approved" ? `<button class="btn o" data-del="${r}" type="button">🗑</button>` : ""}`;
  }

  function onRowClick(e) {
    const b = e.target.closest("button");
    if (!b) return;
    const ref = b.dataset.ver || b.dataset.app || b.dataset.rej || b.dataset.del;
    const x = D.purchases.find(p => p.ref === ref);
    if (!x) return;
    if (b.dataset.ver) window.open(receiptUrl(x), "_blank", "noopener");
    if (b.dataset.app) {
      const defAmt = Number(x.etb) > 0 ? String(x.etb) : "";
      const entered = prompt(`Enter deposited ETB amount for reference ${x.ref} (arrived on ${x.account}):`, defAmt);
      if (entered === null) return;
      const amt = Number(entered);
      if (!(amt > 0)) return toast("Enter a valid ETB amount greater than 0", "err");
      act("adminApprove", { ref, amount: amt }, `Approved ${ref} (+${amt} ETB)`);
    }
    if (b.dataset.rej) act("adminReject", { ref }, "Rejected " + ref);
    if (b.dataset.del && confirm("Delete this record?")) act("adminDelete", { ref }, "Deleted");
  }
  Q("#ov-pending").onclick = onRowClick;
  Q("#pay-tb").onclick = onRowClick;

  if (Q("#ov-change-pw")) {
    Q("#ov-change-pw").onclick = () => {
      openModal("Change Admin Password", `<div style="display:grid;gap:12px">
        <div><label>Current Password</label><input id="m-cur-pw" type="password" placeholder="Enter current password"></div>
        <div><label>New Password (min 6 characters)</label><input id="m-new-pw" type="password" minlength="6" placeholder="Enter new password"></div>
        <div><label>Confirm New Password</label><input id="m-cfm-pw" type="password" minlength="6" placeholder="Re-enter new password"></div>
        <button class="btn primary" id="m-pw-go" type="button">Update Password</button>
      </div>`);
      Q("#m-pw-go").onclick = async () => {
        const currentPassword = Q("#m-cur-pw").value;
        const newPassword = Q("#m-new-pw").value;
        const confirmPassword = Q("#m-cfm-pw").value;
        if (!currentPassword) return toast("Enter your current password", "err");
        if (newPassword.length < 8) return toast("New password must be at least 8 characters", "err");
        if (newPassword !== confirmPassword) return toast("New passwords do not match", "err");
        const r = await act("adminChangePassword", { currentPassword, newPassword }, "Admin password changed");
        if (r) closeModal();
      };
    };
  }

  Q("#refresh-all").onclick = async () => {
    if (await load()) toast("Updated", "ok");
    route();
  };

  function renderOverview() {
    const approved = D.purchases.filter(x => x.st === "approved");
    const pending = D.purchases.filter(x => x.st === "pending");
    const revenue = approved.reduce((s, x) => s + x.etb, 0);
    const left = D.users.reduce((s, u) => s + u.left, 0);
    Q("#kpi-grid").innerHTML = `
      <div class="kpi"><small>Approved Revenue</small><b>${revenue.toLocaleString()} ETB</b><span class="sub">${approved.length} approved orders</span></div>
      <div class="kpi"><small>Pending Payments</small><b>${pending.length}</b><span class="sub">Awaiting verification</span></div>
      <div class="kpi"><small>Registered Users</small><b>${D.users.length}</b><span class="sub">${left.toFixed(2)} ETB total balance active</span></div>
      <div class="kpi"><small>Recent Conversions</small><b>${D.uses.length}</b><span class="sub">Latest 200</span></div>`;
    Q("#ov-pending").innerHTML = pending.length ? pending.slice(0, 8).map(x => `<tr>
        <td><b>${esc(x.email)}</b></td><td>${esc(x.plan || "Wallet Deposit")}<br><small>+${Number(x.etb || 0).toFixed(2)} ETB</small></td>
        <td><small>${esc(x.method)}<br>${esc(x.account)}</small></td><td><code><b>${esc(x.ref)}</b></code></td>
        <td><b>${x.etb.toLocaleString()} ETB</b></td><td class="acts">${buttons(x)}</td></tr>`).join("")
      : `<tr><td colspan="6" style="text-align:center;padding:26px">No pending payments right now.</td></tr>`;
  }

  /* Paste a payment SMS from 127 to record money actually received. */
  function mountSmsBox() {
    const box = document.createElement("div");
    box.style.cssText = "display:grid;gap:8px;margin:14px 0";
    box.innerHTML = `<label>Paste a "You have received" SMS (only from sender 127)</label>
      <select id="sms-acc"></select><textarea id="sms-text" rows="3"></textarea>
      <button class="btn primary" type="button" id="sms-go">Record money received</button>`;
    Q("#p-payments .top").after(box);
    Q("#sms-go").onclick = async () => {
      const r = await act("adminSms", { account: Q("#sms-acc").value, text: Q("#sms-text").value.trim() });
      if (r) {
        toast(`Recorded ${r.amount} ETB, ref ${r.ref}`, "ok");
        Q("#sms-text").value = "";
      }
    };
  }

  function renderPayments() {
    const sel = Q("#sms-acc");
    const chosen = sel.value;
    sel.innerHTML = [...new Set(D.pay_accounts.map(a => a[2]))].map(n => `<option>${esc(n)}</option>`).join("");
    if (chosen) sel.value = chosen;
    const q = Q("#pay-q").value.trim().toLowerCase();
    const rows = D.purchases.filter(x => (payFilter === "all" || x.st === payFilter) &&
      (!q || `${x.ref} ${x.email} ${x.plan} ${x.method}`.toLowerCase().includes(q)));
    Q("#pay-tb").innerHTML = rows.length ? rows.map(x => `<tr>
        <td><b>${esc(x.email)}</b></td><td><b>${esc(x.plan || "Wallet Deposit")}</b><br><small>${x.conv} conversions</small></td>
        <td><small>${esc(x.method)}<br>${esc(x.account)}</small></td><td><code><b>${esc(x.ref)}</b></code></td>
        <td><b>${x.etb.toLocaleString()} ETB</b></td><td><small>${new Date(x.t).toLocaleString()}</small></td>
        <td><span class="st ${esc(x.st)}">${esc(x.st)}</span><br><small>${esc(x.reason)}</small></td>
        <td class="acts">${buttons(x)}</td></tr>`).join("")
      : `<tr><td colspan="8" style="text-align:center;padding:28px">No matching payment records.</td></tr>`;
  }
  Q("#pay-filters").onclick = e => {
    const b = e.target.closest("[data-st]");
    if (!b) return;
    payFilter = b.dataset.st;
    Q("#pay-filters").querySelectorAll(".chip").forEach(c => c.classList.toggle("on", c === b));
    renderPayments();
  };
  Q("#pay-q").oninput = renderPayments;

  function renderUsers() {
    const q = Q("#usr-q").value.trim().toLowerCase();
    const list = D.users.filter(u => !q || u.email.includes(q));
    Q("#usr-tb").innerHTML = list.length ? list.map(u => `<tr>
        <td><b>${esc(u.email)}</b></td><td><b>${u.left}</b></td><td>${u.used} / ${u.total}</td>
        <td><span class="st ${esc(u.status)}">${esc(u.status)}</span></td>
        <td><small>${new Date(u.created).toLocaleDateString()}</small></td>
        <td class="acts"><button class="btn o" data-topup="${esc(u.email)}" type="button">+ Credits</button>
        <button class="btn o" data-chat="${esc(u.email)}" type="button">💬 Message</button>
        <button class="btn o" data-toggle="${esc(u.email)}" type="button">${u.status === "suspended" ? "Activate" : "Suspend"}</button></td></tr>`).join("")
      : `<tr><td colspan="6" style="text-align:center;padding:28px">No users found.</td></tr>`;
  }
  Q("#usr-q").oninput = renderUsers;

  function creditModal(email) {
    openModal("Adjust Credits", `<div style="display:grid;gap:12px">
      <div><label>User Email</label><input id="mu-em" type="email" value="${esc(email)}"></div>
      <div><label>Credits (negative to deduct)</label><input id="mu-cr" type="number" step="0.5" value="10"></div>
      <button class="btn primary" id="mu-go" type="button">Apply</button></div>`);
    Q("#mu-go").onclick = () => {
      const em = Q("#mu-em").value.trim().toLowerCase();
      const delta = Number(Q("#mu-cr").value);
      if (!em.includes("@") || !delta) return toast("Enter a valid email and number", "err");
      closeModal();
      act("adminAdjust", { email: em, delta }, "Credits updated");
    };
  }
  Q("#add-usr-btn").onclick = () => creditModal("");
  Q("#usr-tb").onclick = e => {
    const t = e.target.closest("[data-topup]"), s = e.target.closest("[data-toggle]"), c = e.target.closest("[data-chat]");
    if (c) { openThread(c.dataset.chat); location.hash = "#/messages"; return; }
    if (t) creditModal(t.dataset.topup);
    if (s) act("adminToggle", { email: s.dataset.toggle }, "User updated");
  };

  function renderPlansAndPay() {
    Q("#plans-editor").innerHTML = D.plans.map(p => `<div class="edit-row">
        <div><label>Plan Name</label><input class="pe-name" value="${esc(p[0])}"></div>
        <div><label>Price (ETB)</label><input class="pe-etb" type="number" value="${esc(p[1])}"></div>
        <div><label>Conversions</label><input class="pe-conv" type="number" value="${esc(p[2])}"></div>
        <div><label>Badge</label><input class="pe-badge" value="${esc(p[4])}" placeholder="Optional"></div></div>`).join("");
    Q("#pay-editor").innerHTML = D.pay_accounts.map(m => `<div class="pay-row">
        <div><label>Method Label</label><input class="pm-lbl" value="${esc(m[0])}"></div>
        <div><label>Account Name</label><input class="pm-name" value="${esc(m[1])}"></div>
        <div><label>Phone Number</label><input class="pm-num" value="${esc(m[2])}"></div></div>`).join("");
  }

  const BUILTIN_TPL_NAMES = [
    [1, "Classic Mint (No White Halo)", "Balanced mint-teal · Clean cutout", 0],
    [2, "Bright Warm Glow (White Halo)", "Bright warm gold center · White photo halo", 1],
    [3, "Soft Pastel Teal (White Halo)", "Cool pastel teal · White photo halo", 1],
    [4, "Crisp Aqua Bright (No White Halo)", "Bright aqua-mint · Clean cutout", 0],
    [5, "Vivid Saturated Emerald (White Halo)", "Saturated emerald-lime · White photo halo", 1],
    [6, "Dark Golden Teal (No White Halo)", "Deep teal & warm gold · High contrast", 0],
    [7, "Soft Cream Pastel (Spaced FIN)", "Gentle aqua-cream · Spaced FIN format", 0],
    [8, "Classic Green Compact (Compact FIN)", "Crisp mint-green · Compact FAN & FIN", 0],
    [9, "Sky Azure Guilloche (No White Halo)", "Crisp sky-cyan & mint · Clean cutout", 0],
    [10, "Warm Amber Gold (White Halo)", "Rich golden-amber · White photo halo", 1],
    [11, "Meadow Jade & Gold (No White Halo)", "Vibrant jade & gold · Clean cutout", 0]
  ];

  let _draftTpl = null;

  function checkTplQuality(img, src) {
    const w = img.naturalWidth || 0, h = img.naturalHeight || 0;
    const sw = Math.min(w, 240), sh = Math.max(1, Math.round((sw * h) / Math.max(1, w)));
    const cv = document.createElement("canvas");
    cv.width = sw; cv.height = sh;
    const cx = cv.getContext("2d");
    cx.drawImage(img, 0, 0, sw, sh);
    const px = cx.getImageData(0, 0, sw, sh).data;
    let sum = 0, minL = 255, maxL = 0, n = 0;
    for (let i = 0; i < px.length; i += 16) {
      const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      sum += l; if (l < minL) minL = l; if (l > maxL) maxL = l; n++;
    }
    const avg = n ? sum / n : 128;
    const span = maxL - minL;
    const ratio = h > 0 ? w / h : 1;
    const notes = [];
    if (w < 600 || h < 360) notes.push(`Low res (${w}x${h})`);
    if (ratio < 1.15 || ratio > 2.2) notes.push(`Ratio ${ratio.toFixed(2)}:1`);
    if (avg < 45) notes.push("Too dark");
    if (avg > 246) notes.push("Too bright");
    if (span < 25) notes.push("Low contrast");
    const ok = w >= 600 && h >= 360 && avg >= 45 && avg <= 246 && span >= 25;
    return {
      ok,
      title: ok ? `Quality Check: Passed (${w}x${h}px · Contrast ${Math.round(span)})` : `Quality Check: Warning (${w}x${h}px)`,
      desc: notes.length ? notes.join(" · ") : `Resolution ${w}x${h}px · Ratio ${ratio.toFixed(2)}:1 · Good brightness & contrast`,
      src
    };
  }

  function renderTemplateHandlerEditor() {
    const ed = Q("#plans-editor");
    if (!ed) return;
    let custom = [];
    try { custom = JSON.parse(localStorage.getItem("custom_templates") || "[]"); } catch { custom = []; }
    if (!Array.isArray(custom)) custom = [];

    const allRows = [
      ...BUILTIN_TPL_NAMES.map(([id, name, tag, halo]) => ({ id, name, tag, halo, builtin: true })),
      ...custom.map(c => ({ id: c.id, name: c.name, tag: c.tag || "Custom template", halo: c.halo ? 1 : 0, builtin: false, qc: c.qcSummary || "" }))
    ];

    ed.innerHTML = allRows.map(r => `
      <div class="edit-row" style="grid-template-columns:1fr auto;align-items:center">
        <div>
          <b>${esc(String(r.id))}. ${esc(r.name)}</b> <small class="d">(${r.builtin ? "Built-in" : "Uploaded"})</small><br>
          <small class="d">${esc(r.tag)}${r.qc ? " · " + esc(r.qc) : ""}</small>
        </div>
        ${r.builtin
          ? `<span class="d" style="font-size:12px">Halo: ${r.halo ? "Yes" : "No"}</span>`
          : `<button class="btn r" type="button" data-th-del="${esc(String(r.id))}">Delete</button>`
        }
      </div>
    `).join("");
  }

  if (Q("#th-file")) {
    Q("#th-file").onchange = e => {
      const f = e.target.files && e.target.files[0];
      if (!f) { _draftTpl = null; return; }
      const rd = new FileReader();
      rd.onload = () => {
        const url = String(rd.result || "");
        const im = new Image();
        im.onload = () => {
          const q = checkTplQuality(im, url);
          _draftTpl = { ...q, url };
          if (Q("#th-qc-title")) Q("#th-qc-title").textContent = q.title;
          if (Q("#th-qc-desc")) Q("#th-qc-desc").textContent = q.desc;
          const pv = Q("#th-qc-img");
          if (pv) { pv.src = url; pv.style.display = "block"; }
        };
        im.src = url;
      };
      rd.readAsDataURL(f);
    };
  }

  if (Q("#th-add-btn")) {
    Q("#th-add-btn").onclick = () => {
      const name = (Q("#th-name") && Q("#th-name").value.trim()) || "";
      const tag = (Q("#th-tag") && Q("#th-tag").value.trim()) || (_draftTpl ? _draftTpl.desc : "Custom template");
      const halo = Number((Q("#th-halo") && Q("#th-halo").value) || 0);
      if (!name) return toast("Enter a template name", "err");
      if (!_draftTpl || !_draftTpl.url) return toast("Select a template image first", "err");
      let custom = [];
      try { custom = JSON.parse(localStorage.getItem("custom_templates") || "[]"); } catch { custom = []; }
      if (!Array.isArray(custom)) custom = [];
      const nextId = Math.max(100, ...custom.map(x => Number(x.id) || 100)) + 1;
      custom.push({
        id: nextId,
        name,
        tag,
        halo,
        bg: ["#cdece1", "#e3f5ec", "#e6f3d8", "#cae8df"],
        filter: _draftTpl.ok ? "contrast(1.04) saturate(1.10)" : "contrast(1.12) saturate(1.15)",
        thumb: _draftTpl.url,
        bgImage: _draftTpl.url,
        qcSummary: _draftTpl.title
      });
      try { localStorage.setItem("custom_templates", JSON.stringify(custom)); } catch (_) {}
      renderTemplateHandlerEditor();
      if (typeof renderAdminTplList === "function") renderAdminTplList();
      if (Q("#th-name")) Q("#th-name").value = "";
      if (Q("#th-tag")) Q("#th-tag").value = "";
      if (Q("#th-file")) Q("#th-file").value = "";
      _draftTpl = null;
      toast(`Template "${name}" added`, "ok");
    };
  }

  if (Q("#plans-editor")) {
    Q("#plans-editor").addEventListener("click", e => {
      const del = e.target.closest("[data-th-del]");
      if (!del) return;
      const id = Number(del.dataset.thDel);
      let custom = [];
      try { custom = JSON.parse(localStorage.getItem("custom_templates") || "[]"); } catch { custom = []; }
      if (!Array.isArray(custom)) custom = [];
      custom = custom.filter(x => Number(x.id) !== id);
      try { localStorage.setItem("custom_templates", JSON.stringify(custom)); } catch (_) {}
      renderTemplateHandlerEditor();
      if (typeof renderAdminTplList === "function") renderAdminTplList();
      toast("Template deleted", "ok");
    });
  }

  if (Q("#tc-default-id")) {
    try {
      const savedDef = Number(localStorage.getItem("default_tpl_id") || localStorage.getItem("tpl") || 1) || 1;
      Q("#tc-default-id").value = String(savedDef);
    } catch (_) {}
    Q("#tc-default-id").onchange = e => {
      const val = Number(e.target.value) || 1;
      try {
        localStorage.setItem("default_tpl_id", String(val));
        localStorage.setItem("tpl", String(val));
      } catch (_) {}
      toast(`Default customer template set to #${val}`, "ok");
    };
  }
  Q("#save-plans").onclick = () => {
    if (Q("#tc-default-id")) {
      const val = Number(Q("#tc-default-id").value) || 1;
      try {
        localStorage.setItem("default_tpl_id", String(val));
        localStorage.setItem("tpl", String(val));
      } catch (_) {}
    }
    renderTemplateHandlerEditor();
    toast("Template Controller settings saved", "ok");
  };
  if (Q("#reset-plans")) {
    Q("#reset-plans").onclick = () => {
      _draftTpl = null;
      if (Q("#th-name")) Q("#th-name").value = "";
      if (Q("#th-tag")) Q("#th-tag").value = "";
      if (Q("#th-file")) Q("#th-file").value = "";
      if (Q("#th-qc-img")) Q("#th-qc-img").style.display = "none";
      if (Q("#th-qc-title")) Q("#th-qc-title").textContent = "Quality Check: No file selected";
      if (Q("#th-qc-desc")) Q("#th-qc-desc").textContent = "Checks resolution, aspect ratio, brightness, and contrast before saving.";
      renderTemplateHandlerEditor();
      toast("Changes undone", "ok");
    };
  }
  renderTemplateHandlerEditor();
  Q("#save-pay").onclick = () => {
    const value = [...document.querySelectorAll("#pay-editor .pay-row")].map(r => {
      const v = c => r.querySelector(c).value.trim();
      const label = v(".pm-lbl");
      return [label, v(".pm-name"), v(".pm-num"), `Pay using ${/\bebirr/i.test(label) ? "Ebirr" : "Telebirr"} mobile money`];
    });
    if (value.some(m => !m[0] || !m[1] || !/^0[79]\d{8}$/.test(m[2]))) return toast("Check the account names and phone numbers", "err");
    act("adminSave", { key: "pay_accounts", value }, "Payment accounts saved");
  };
  Q("#reset-plans").onclick = renderPlansAndPay;
  Q("#reset-pay").onclick = renderPlansAndPay;
  Q("#reset-plans").textContent = Q("#reset-pay").textContent = "Undo Changes";

  function renderConversions() {
    Q("#conv-tb").innerHTML = D.uses.length ? D.uses.map(h => `<tr>
        <td><b>${esc(h.email)}</b></td><td><b>${esc(h.fcn || "—")}</b><br><small>${esc(h.file)}</small></td>
        <td><small>${new Date(h.ts).toLocaleString()}</small></td><td>—</td><td>—</td></tr>`).join("")
      : `<tr><td colspan="5" style="text-align:center;padding:28px">No conversions recorded yet.</td></tr>`;
  }

  function renderSettings() {
    Q("#cfg-free").value = D.free ?? 30;
    if (Q("#cfg-rate")) Q("#cfg-rate").value = D.rate ?? 10;
    if (Q("#cfg-min-dep")) Q("#cfg-min-dep").value = D.min_deposit ?? 50;
  }
  Q("#save-cfg").onclick = async () => {
    const rate = Math.max(1, Number(Q("#cfg-rate") ? Q("#cfg-rate").value : 10) || 10);
    const minDep = Math.max(1, Number(Q("#cfg-min-dep") ? Q("#cfg-min-dep").value : 50) || 50);
    const free = Math.max(0, Number(Q("#cfg-free").value) || 0);
    await act("adminSave", { key: "rate", value: rate });
    await act("adminSave", { key: "min_deposit", value: minDep });
    await act("adminSave", { key: "free", value: free }, "Settings saved");
  };
  if (Q("#save-ejs-cfg")) {
    Q("#save-ejs-cfg").onclick = () => {
      const serviceId = (Q("#ejs-service-id").value || "service_5f9y8sp").trim();
      const templateId = (Q("#ejs-template-id").value || "template_qum6x3o").trim();
      const publicKey = (Q("#ejs-public-key").value || "bw_id_SENguzJFCOG").trim();
      if (!serviceId || !templateId || !publicKey) return toast("Enter Service ID, Template ID, and Public Key", "err");
      Sv("emailjs_cfg", {
        serviceId,
        templateId,
        publicKey,
        keys: [{ serviceId, templateId, publicKey }]
      });
      toast("EmailJS configuration saved", "ok");
    };
  }
  if (Q("#save-veritas-key")) {
    Q("#save-veritas-key").onclick = async () => {
      const apiKey = Q("#veritas-api-key").value.trim();
      if (!apiKey) return toast("Enter your Veritas API key", "err");
      const r = await act("adminSetVeritasKey", { apiKey }, "Veritas API key saved");
      if (r) Q("#veritas-api-key").value = "";
    };
  }
  if (Q("#save-verify-et-key")) {
    Q("#save-verify-et-key").onclick = async () => {
      const apiKey = Q("#verify-et-api-key").value.trim();
      if (!apiKey || apiKey.includes("…") || apiKey.includes("...")) {
        return toast("Paste your full VERIFY_BANK_ET_... key (without ellipsis)", "err");
      }
      Sv("verify_et_cfg", { apiKey });
      const r = await act("adminSetVerifyEtKey", { apiKey }, "Verify.et backup key saved");
      if (r) Q("#verify-et-api-key").value = "";
    };
  }
  if (Q("#save-bv-key")) {
    Q("#save-bv-key").onclick = async () => {
      const apiKey = Q("#bv-api-key").value.trim();
      if (!apiKey) return toast("Enter your BirrVerify API key", "err");
      const r = await act("adminSetBirrVerifyKey", { apiKey }, "BirrVerify API key saved");
      if (r) Q("#bv-api-key").value = "";
    };
  }
  if (Q("#save-adm-pw")) {
    Q("#save-adm-pw").onclick = async () => {
      const currentPassword = Q("#adm-cur-pw").value;
      const newPassword = Q("#adm-new-pw").value;
      const confirmPassword = Q("#adm-cfm-pw").value;
      if (!currentPassword) return toast("Enter your current password", "err");
      if (newPassword.length < 8) return toast("New password must be at least 8 characters", "err");
      if (newPassword !== confirmPassword) return toast("New passwords do not match", "err");
      const r = await act("adminChangePassword", { currentPassword, newPassword }, "Admin password changed");
      if (r) {
        Q("#adm-cur-pw").value = "";
        Q("#adm-new-pw").value = "";
        Q("#adm-cfm-pw").value = "";
      }
    };
  }
  Q("#exp-db").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(D, null, 2)], { type: "application/json" }));
    a.download = "fayda_admin_backup_" + Date.now() + ".json";
    a.click();
  };

  // Settings that now live on the server
  ["#cfg-api", "#adm-email", "#adm-pass", "#save-adm", "#imp-db-btn", "#clear-thumbs"].forEach(id => {
    const el = Q(id);
    if (el) (el.tagName === "INPUT" ? el.parentElement : el).classList.add("hide");
  });

  mountSmsBox();
  route();
  load().then(route);
  setInterval(() => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "");
    if (session && !document.hidden && !typing && !/plans|settings/.test(location.hash)) load().then(route);
  }, 15000);
})();


  /* ---------- Admin Template Manager (Upload, Quality Check, Delete) ---------- */
  const TPL_STORE_KEY = "custom_templates";
  let _pendingTpl = null;

  const readCustomTpls = () => {
    try {
      const v = JSON.parse(localStorage.getItem(TPL_STORE_KEY) || "[]");
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  };
  const writeCustomTpls = arr => {
    try { localStorage.setItem(TPL_STORE_KEY, JSON.stringify(arr)); } catch (_) {}
  };

  function analyzeImageQuality(img, dataUrl) {
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    const sw = Math.min(w, 240);
    const sh = Math.max(1, Math.round((sw * h) / Math.max(1, w)));
    const cv = document.createElement("canvas");
    cv.width = sw; cv.height = sh;
    const cx = cv.getContext("2d");
    cx.drawImage(img, 0, 0, sw, sh);
    const px = cx.getImageData(0, 0, sw, sh).data;
    let sumLum = 0, minLum = 255, maxLum = 0, count = 0;
    for (let i = 0; i < px.length; i += 16) {
      const lum = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      sumLum += lum;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
      count++;
    }
    const avgLum = count ? sumLum / count : 128;
    const contrastSpan = maxLum - minLum;
    const ratio = h > 0 ? (w / h) : 1;
    const issues = [];
    if (w < 600 || h < 360) issues.push(`Low resolution (${w}x${h}px — recommend >= 800x500px)`);
    if (ratio < 1.15 || ratio > 2.2) issues.push(`Unusual card aspect ratio (${ratio.toFixed(2)}:1)`);
    if (avgLum < 45) issues.push("Image is very dark");
    if (avgLum > 246) issues.push("Image is over-bright / washed out");
    if (contrastSpan < 25) issues.push("Low visual contrast");

    const passed = w >= 600 && h >= 360 && avgLum >= 45 && avgLum <= 246 && contrastSpan >= 25;
    return {
      passed,
      summary: passed
        ? `Quality Check Passed (${w}x${h}px · Contrast ${Math.round(contrastSpan)})`
        : `Quality Warning (${w}x${h}px)`,
      detail: issues.length
        ? issues.join(" · ")
        : `Resolution ${w}x${h}px · Ratio ${ratio.toFixed(2)}:1 · Good brightness & contrast`,
      thumb: dataUrl
    };
  }

  function renderAdminTplList() {
    const box = Q("#admin-tpl-list");
    if (!box) return;
    const list = readCustomTpls();
    if (!list.length) {
      box.innerHTML = `<div class="d" style="font-size:13px">No custom uploaded templates yet.</div>`;
      return;
    }
    box.innerHTML = list.map(t => `
      <div class="edit-row" style="grid-template-columns:84px 1fr auto;align-items:center">
        <img src="${esc(t.thumb)}" alt="${esc(t.name)}" style="width:76px;height:48px;object-fit:cover;border-radius:8px;border:1px solid var(--border)">
        <div>
          <b>${esc(t.name)}</b> <small class="d">(#${esc(String(t.id))})</small><br>
          <small class="d">${esc(t.tag || "")} · ${esc(t.qcSummary || "Checked")}</small>
        </div>
        <button class="btn r" type="button" data-del-tpl="${esc(String(t.id))}">Delete</button>
      </div>
    `).join("");
  }

  if (Q("#tpl-file")) {
    Q("#tpl-file").onchange = e => {
      const file = e.target.files && e.target.files[0];
      if (!file) { _pendingTpl = null; return; }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const img = new Image();
        img.onload = () => {
          const qc = analyzeImageQuality(img, dataUrl);
          _pendingTpl = { ...qc, dataUrl };
          if (Q("#tpl-qc-status")) Q("#tpl-qc-status").textContent = qc.summary;
          if (Q("#tpl-qc-details")) Q("#tpl-qc-details").textContent = qc.detail;
          const prev = Q("#tpl-qc-preview");
          if (prev) { prev.src = dataUrl; prev.style.display = "block"; }
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    };
  }

  if (Q("#add-tpl-btn")) {
    Q("#add-tpl-btn").onclick = () => {
      const name = (Q("#tpl-name") && Q("#tpl-name").value.trim()) || "";
      const tag = (Q("#tpl-tag") && Q("#tpl-tag").value.trim()) || (_pendingTpl ? _pendingTpl.detail : "Custom template");
      const halo = Number((Q("#tpl-halo") && Q("#tpl-halo").value) || 0);
      if (!name) return toast("Enter a template name", "err");
      if (!_pendingTpl || !_pendingTpl.dataUrl) return toast("Choose a template image file first", "err");
      const list = readCustomTpls();
      const nextId = Math.max(100, ...list.map(x => Number(x.id) || 100)) + 1;
      const entry = {
        id: nextId,
        name,
        tag,
        halo,
        bg: ["#cdece1", "#e3f5ec", "#e6f3d8", "#cae8df"],
        filter: _pendingTpl.passed ? "contrast(1.04) saturate(1.10)" : "contrast(1.12) saturate(1.15)",
        thumb: _pendingTpl.dataUrl,
        bgImage: _pendingTpl.dataUrl,
        qcSummary: _pendingTpl.summary
      };
      list.push(entry);
      writeCustomTpls(list);
      renderAdminTplList();
      if (Q("#tpl-name")) Q("#tpl-name").value = "";
      if (Q("#tpl-tag")) Q("#tpl-tag").value = "";
      if (Q("#tpl-file")) Q("#tpl-file").value = "";
      _pendingTpl = null;
      toast(`Template "${name}" saved (${entry.qcSummary})`, "ok");
    };
  }

  if (Q("#admin-tpl-list")) {
    Q("#admin-tpl-list").onclick = e => {
      const delBtn = e.target.closest("[data-del-tpl]");
      if (!delBtn) return;
      const id = Number(delBtn.dataset.delTpl);
      const next = readCustomTpls().filter(x => Number(x.id) !== id);
      writeCustomTpls(next);
      renderAdminTplList();
      toast("Template deleted", "ok");
    };
  }

  if (Q("#reset-custom-tpls")) {
    Q("#reset-custom-tpls").onclick = () => {
      writeCustomTpls([]);
      renderAdminTplList();
      toast("Custom templates cleared", "ok");
    };
  }

  renderAdminTplList();
