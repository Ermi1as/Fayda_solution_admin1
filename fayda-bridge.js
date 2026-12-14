/* Bridge between the customer app, the admin app and Supabase. The database is the only source of truth.
   All calls go to the SQL function public.fayda_api (created by schema.sql). Nothing needs deploying. */
(function () {
  const BASE = "https://uspcpkohblqmijsdhokg.supabase.co";
  const KEY = "sb_publishable_0hLzaZ8jfjcEuuWQO_lNPg_7tfKa9JY";
  const NET_ERR = "Cannot reach the server. Check your internet connection.";
  const SETUP_ERR = "Server is not set up yet. Run schema.sql in the Supabase SQL Editor.";
  const POLL_MS = 6000;

  const get = k => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let onSync = null, started = false, lastSt = null, busy = false;

  const fail = (message, status) => Object.assign(new Error(message), { status });

  async function post(path, body) {
    let r;
    try {
      r = await fetch(BASE + "/rest/v1/rpc/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: KEY },
        body: JSON.stringify(body)
      });
    } catch (_) {
      throw fail(NET_ERR, 0);
    }
    const j = await r.json().catch(() => null);
    return { r, j };
  }

  /* Every app action: { action, ...data } -> the result object, or an Error with .status */
  async function call(action, data = {}) {
    const { r, j } = await post("fayda_api", { p: { action, ...data } });
    if (r.status === 404 || (j && j.code === "PGRST202")) throw fail(SETUP_ERR, 404);
    if (!r.ok || j === null) throw fail((j && (j.message || j.error)) || `Server error (${r.status})`, r.status);
    if (j.error) throw fail(j.error, Number(j.code) || 400);
    return j;
  }

  /* Direct database function call (messages). */
  async function rpc(name, args = {}) {
    const { r, j } = await post(name, args);
    if (!r.ok || j === null || j.error) {
      const msg = (j && (j.message || j.error)) || `Server error (${r.status})`;
      const expired = /Session expired/i.test(msg);
      throw fail(
        expired ? msg : /PGRST202|Could not find the function/i.test(msg + (j && j.code)) ? SETUP_ERR : msg,
        expired ? 401 : r.status
      );
    }
    return j;
  }

  const token = () => (get("user") || {}).token;
  const asUser = (action, data) => call(action, { ...data, token: token() });

  function say(msg, type) {
    try {
      if (typeof window.toast === "function") { window.toast(msg, type); return; }
      const el = document.querySelector("#toast");
      if (!el) return;
      el.textContent = msg;
      el.className = type || "";
      el.classList.remove("hide");
      clearTimeout(say._t);
      say._t = setTimeout(() => el.classList.add("hide"), 4500);
    } catch (_) {}
  }

  function applyConfig(c) {
    if (c.plans) set("custom_plans", c.plans);
    if (c.pay_accounts) set("custom_pay", c.pay_accounts.filter(row => !(Array.isArray(row) && /ebirr/i.test(String(row[0] || "")))));
    if (c.rate !== undefined || c.min_deposit !== undefined) {
      const cfg = get("app_cfg") || {};
      if (c.rate !== undefined) cfg.rate = Number(c.rate) || 10;
      if (c.min_deposit !== undefined) cfg.minDeposit = Number(c.min_deposit) || 10;
      set("app_cfg", cfg);
    }
  }
  function applyBal(b) {
    const u = get("user");
    set("bal", b);
    if (u && u.email) {
      const k = u.email.toLowerCase();
      set("users_db", { [k]: { email: u.email, name: u.name || "", status: "active", ...b } });
    }
  }

  /* Tell the customer when a pending deposit is approved or rejected. */
  function announce(purchases) {
    const now = {};
    purchases.forEach(p => { now[p.ref] = p.st; });
    if (lastSt) {
      purchases.forEach(p => {
        if (lastSt[p.ref] !== "pending" || p.st === "pending") return;
        if (p.st === "approved") say(`✅ Deposit ${p.ref} approved. +${Number(p.etb).toFixed(2)} ETB added to your balance.`, "ok");
        else say(`❌ Deposit ${p.ref} rejected${p.reason ? ": " + p.reason : "."}`, "err");
        try { window.dispatchEvent(new CustomEvent("fayda:payment", { detail: p })); } catch (_) {}
      });
    }
    lastSt = now;
  }

  async function pull() {
    if (!token()) {
      if (get("user")) { localStorage.removeItem("user"); location.reload(); }
      return null;
    }
    if (busy) return null;
    busy = true;
    try {
      const me = await asUser("me");
      applyConfig(me);
      applyBal(me.bal);
      set("purch", me.purchases);
      announce(me.purchases);
      if (onSync) onSync(me);
      return me;
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        ["user", "bal", "purch", "users_db"].forEach(k => localStorage.removeItem(k));
        location.hash = "";
        location.reload();
      }
      return null;
    } finally {
      busy = false;
    }
  }

  async function use(cost, meta = {}) {
    try {
      const r = await asUser("use", { cost, fcn: meta.fcn, file: meta.file });
      applyBal(r.bal);
      if (onSync) onSync(r);
    } catch (_) {}
  }

  function panel() {
    const bg = document.createElement("div");
    bg.style.cssText = "position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:18px";
    const box = document.createElement("div");
    box.style.cssText = "background:#fff;color:#111;border-radius:14px;padding:22px;width:100%;max-width:360px;font:15px/1.6 system-ui";
    bg.appendChild(box);
    document.body.appendChild(bg);
    const line = (text, bold) => {
      const d = document.createElement("div");
      d.textContent = text;
      if (bold) d.style.fontWeight = "700";
      box.appendChild(d);
      return d;
    };
    return { bg, box, line };
  }

  /* Verifies the receipt number via BirrVerify API, detects the deposited ETB amount, and approves automatically. */
  async function pay({ method, reference }) {
    const ui = panel();
    ui.line("Verifying your deposit", true);
    ui.line("Paid to: 0920889688 or 0902682361");
    const count = ui.line("Confirming receipt…");
    const timer = null;
    const run = asUser("submit", { method, reference }).then(r => ({ r }), e => ({ e }));

    await new Promise(res => setTimeout(res, 3000));
    const { r, e } = await run;
    clearInterval(timer);
    const p = r && r.purchase;
    count.style.fontWeight = "700";
    if (e) { count.textContent = "❌ " + e.message; count.style.color = "#b91c1c"; }
    else if (p && p.st === "approved") {
      const rate = Number((get("app_cfg") && get("app_cfg").rate) || 10);
      const convCount = (Number(p.etb) / rate).toFixed(1).replace(/\.0$/, "");
      count.textContent = `✅ Verified & Approved! +${Number(p.etb).toFixed(2)} ETB added (${convCount} conversions at ${rate} ETB each).`;
      count.style.color = "#15803d";
    }
    else if (p && p.st === "rejected") { count.textContent = "❌ " + p.reason; count.style.color = "#b91c1c"; }
    else {
      count.textContent = "⏳ Reference submitted (" + (p && p.ref ? p.ref : reference) + "). Waiting for receipt confirmation to credit your balance.";
      count.style.color = "#b45309";
    }
    const ok = document.createElement("button");
    ok.textContent = "Close";
    ok.type = "button";
    ok.style.cssText = "margin-top:14px;width:100%;padding:10px;border:0;border-radius:9px;background:#111;color:#fff";
    ok.onclick = () => ui.bg.remove();
    ui.box.appendChild(ok);
    await pull();
    return p || null;
  }

  function start(role, cb) {
    if (role !== "customer") return;
    onSync = cb;
    if (started) return;
    started = true;
    call("config").then(c => { applyConfig(c); if (onSync) onSync(c); }).catch(() => {});
    pull();
    setInterval(() => { if (!document.hidden) pull(); }, POLL_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) pull(); });
    window.addEventListener("focus", () => pull());
    window.addEventListener("online", () => pull());
  }

  window.FaydaBridge = { call, rpc, pull, use, pay, start, publish() {} };
})();
