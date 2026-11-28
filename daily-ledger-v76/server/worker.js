const assets = __ASSETS__;
const SESSION_COOKIE = "ledger_session";
const SESSION_SECONDS = 60 * 60 * 24 * 30;
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
function bytesToBase64Url(bytes) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomToken(size = 32) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}
async function sha256(value) {
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}
async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const derived = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: 100000 }, key, 256);
  return bytesToBase64Url(new Uint8Array(derived));
}
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let index = 0; index < a.length; index += 1) result |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return result === 0;
}
function cookieValue(request, name) {
  const cookies = request.headers.get("cookie") || "";
  for (const part of cookies.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return "";
}
function sessionCookie(token) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_SECONDS}`;
}
function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
function validMutationOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}
async function requestBody(request, maxBytes = 1048576) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > maxBytes) throw new Error("payload_too_large");
  const text = await request.text();
  if (text.length > maxBytes) throw new Error("payload_too_large");
  return JSON.parse(text || "{}");
}
function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}
function validEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
async function handleExchangeRates() {
  try {
    const response = await fetch("https://open.er-api.com/v6/latest/TWD", {
      headers: { accept: "application/json", "user-agent": "DailyLedgerTW/1.0" }
    });
    if (!response.ok) throw new Error("rate_service_unavailable");
    const data = await response.json();
    if (data.result !== "success" || !data.rates) throw new Error("invalid_rate_response");
    const supported = ["TWD", "USD", "JPY", "CNY", "HKD", "EUR", "GBP", "KRW", "AUD", "CAD", "SGD", "THB"];
    const rates = { TWD: 1 };
    supported.slice(1).forEach((code) => {
      const twdToCurrency = Number(data.rates[code]);
      if (twdToCurrency > 0) rates[code] = 1 / twdToCurrency;
    });
    return json({ rates, updatedAt: data.time_last_update_utc || new Date().toISOString() }, 200, {
      "cache-control": "public, max-age=21600"
    });
  } catch (error) {
    console.error("Exchange rate error", error?.message || String(error));
    return json({ error: "目前無法更新匯率" }, 503);
  }
}
async function currentUser(request, env) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare("SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?").bind(tokenHash, now).first();
  return row || null;
}
async function createSession(env, userId) {
  const token = randomToken();
  const tokenHash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(tokenHash, userId, now + SESSION_SECONDS, now).run();
  return token;
}
async function handleApi(request, env, pathname) {
  if (!env.DB) return json({ error: "資料庫尚未設定" }, 503);
  if (request.method !== "GET" && !validMutationOrigin(request)) return json({ error: "請求來源不正確" }, 403);
  try {
    if (pathname === "/api/auth/register" && request.method === "POST") {
      const body = await requestBody(request, 20000);
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      if (!validEmail(email)) return json({ error: "請輸入有效的 Email" }, 400);
      if (password.length < 8 || password.length > 128) return json({ error: "密碼需為 8～128 個字元" }, 400);
      const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").bind(email).first();
      if (existing) return json({ error: "此 Email 已註冊" }, 409);
      const id = crypto.randomUUID();
      const salt = randomToken(18);
      const hash = await passwordHash(password, salt);
      const now = Math.floor(Date.now() / 1000);
      const defaultAccounts = JSON.stringify([
        { id: "cash", type: "cash", name: "現金", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true },
        { id: "bank", type: "bank", name: "銀行", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true },
        { id: "post", type: "bank", name: "郵局", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true },
        { id: "credit", type: "credit", name: "信用卡", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true }
      ]);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO users (id, email, password_hash, password_salt, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, email, hash, salt, now),
        env.DB.prepare("INSERT INTO user_data (user_id, accounts_json, transactions_json, updated_at) VALUES (?, ?, '[]', ?)").bind(id, defaultAccounts, now)
      ]);
      const token = await createSession(env, id);
      return json({ user: { id, email } }, 201, { "set-cookie": sessionCookie(token) });
    }
    if (pathname === "/api/auth/login" && request.method === "POST") {
      const body = await requestBody(request, 20000);
      const email = normalizeEmail(body.email);
      const password = String(body.password || "");
      const user = await env.DB.prepare("SELECT id, email, password_hash, password_salt FROM users WHERE email = ? COLLATE NOCASE").bind(email).first();
      const candidate = user ? await passwordHash(password, user.password_salt) : await passwordHash(password || "invalid", "invalid-salt");
      if (!user || !constantTimeEqual(candidate, user.password_hash)) return json({ error: "Email 或密碼不正確" }, 401);
      const token = await createSession(env, user.id);
      return json({ user: { id: user.id, email: user.email } }, 200, { "set-cookie": sessionCookie(token) });
    }
    if (pathname === "/api/auth/logout" && request.method === "POST") {
      const token = cookieValue(request, SESSION_COOKIE);
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
      return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
    }
    const user = await currentUser(request, env);
    if (pathname === "/api/auth/me" && request.method === "GET") return user ? json({ user }) : json({ error: "尚未登入" }, 401);
    if (!user) return json({ error: "尚未登入" }, 401);
    if (pathname === "/api/auth/change-password" && request.method === "POST") {
      const body = await requestBody(request, 20000);
      const currentPassword = String(body.currentPassword || "");
      const newPassword = String(body.newPassword || "");
      if (newPassword.length < 8 || newPassword.length > 128) return json({ error: "新密碼需為 8～128 個字元" }, 400);
      if (currentPassword === newPassword) return json({ error: "新密碼不能和目前密碼相同" }, 400);
      const passwordRecord = await env.DB.prepare("SELECT password_hash, password_salt FROM users WHERE id = ?").bind(user.id).first();
      const candidate = passwordRecord ? await passwordHash(currentPassword, passwordRecord.password_salt) : await passwordHash(currentPassword || "invalid", "invalid-salt");
      if (!passwordRecord || !constantTimeEqual(candidate, passwordRecord.password_hash)) return json({ error: "目前密碼不正確" }, 401);
      const salt = randomToken(18);
      const hash = await passwordHash(newPassword, salt);
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?").bind(hash, salt, user.id),
        env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id)
      ]);
      const token = await createSession(env, user.id);
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
    }
    if (pathname === "/api/categories" && request.method === "PUT") {
      const body = await requestBody(request, 2000000);
      const types = ["expense", "income", "advance", "receivable"];
      const value = body.categories;
      if (!value || typeof value !== "object" || types.some((type) => !Array.isArray(value[type]) || value[type].length > 100 || value[type].some((group) => !group || typeof group.name !== "string" || !group.name.trim() || group.name.length > 40 || !Array.isArray(group.items) || group.items.length > 100 || group.items.some((name) => typeof name !== "string" || !name.trim() || name.length > 40)))) return json({ error: "分類格式不正確或超過數量上限" }, 400);
      const categories = Object.fromEntries(types.map((type) => [type, value[type].map((group) => ({
        name: group.name.trim(),
        icon: typeof group.icon === "string" ? group.icon.trim().slice(0, 8) : "",
        itemIcons: group.itemIcons && typeof group.itemIcons === "object" && !Array.isArray(group.itemIcons)
          ? Object.fromEntries(Object.entries(group.itemIcons)
              .filter(([name, icon]) => typeof name === "string" && typeof icon === "string" && name.trim() && icon.trim())
              .slice(0, 100)
              .map(([name, icon]) => [name.trim().slice(0, 40), icon.trim().slice(0, 8)]))
          : {},
        items: [...new Set(group.items.map((name) => name.trim()))]
      }))]));
      const encoded = JSON.stringify(categories);
      await env.DB.prepare("INSERT INTO user_data (user_id, accounts_json, transactions_json, custom_titles_json, updated_at) VALUES (?, '[]', '[]', json_object('__categories', json(?)), ?) ON CONFLICT(user_id) DO UPDATE SET custom_titles_json = json_set(user_data.custom_titles_json, '$.__categories', json(?)), updated_at = excluded.updated_at").bind(user.id, encoded, Math.floor(Date.now() / 1000), encoded).run();
      return json({ ok: true });
    }
    if (pathname === "/api/templates" && request.method === "PUT") {
      const body = await requestBody(request, 200000);
      const allowedTypes = ["expense", "income", "advance", "receivable", "transfer", "stock"];
      const fields = ["title", "amount", "account", "fromAccount", "toAccount", "toAmount", "person", "customer", "stockName", "stockCurrency", "stockExchangeRate", "stockPrincipal", "stockProfit", "note"];
      if (!Array.isArray(body.templates) || body.templates.length > 100 || body.templates.some((item) => !item || typeof item.id !== "string" || !item.id || typeof item.name !== "string" || !item.name.trim() || item.name.length > 40 || !allowedTypes.includes(item.type) || !item.fields || typeof item.fields !== "object")) return json({ error: "範本格式不正確" }, 400);
      const templates = body.templates.map((item) => ({ id: item.id.slice(0, 80), name: item.name.trim(), type: item.type, direction: item.direction === "loss" ? "loss" : "profit", fields: Object.fromEntries(fields.map((key) => [key, String(item.fields[key] || "").slice(0, 100)])) }));
      await env.DB.prepare("INSERT INTO user_data (user_id, accounts_json, transactions_json, custom_titles_json, updated_at) VALUES (?, '[]', '[]', json_object('__templates', json(?)), ?) ON CONFLICT(user_id) DO UPDATE SET custom_titles_json = json_set(user_data.custom_titles_json, '$.__templates', json(?)), updated_at = excluded.updated_at").bind(user.id, JSON.stringify(templates), Math.floor(Date.now() / 1000), JSON.stringify(templates)).run();
      return json({ ok: true });
    }
    if (pathname === "/api/data" && request.method === "GET") {
      const row = await env.DB.prepare("SELECT accounts_json, transactions_json, custom_titles_json, updated_at FROM user_data WHERE user_id = ?").bind(user.id).first();
      return json({ accounts: JSON.parse(row?.accounts_json || "[]"), transactions: JSON.parse(row?.transactions_json || "[]"), customTitles: JSON.parse(row?.custom_titles_json || "{}"), updatedAt: row?.updated_at || null });
    }
    if (pathname === "/api/data" && request.method === "PUT") {
      const body = await requestBody(request);
      if (!Array.isArray(body.accounts) || !Array.isArray(body.transactions) || typeof body.customTitles !== "object" || body.customTitles === null || Array.isArray(body.customTitles)) return json({ error: "資料格式不正確" }, 400);
      if (body.accounts.length > 200 || body.transactions.length > 20000) return json({ error: "資料筆數超過限制" }, 400);
      const accountsJson = JSON.stringify(body.accounts);
      const transactionsJson = JSON.stringify(body.transactions);
      const allowedCustomTitleTypes = ["expense", "income", "advance", "receivable"];
      const customTitles = Object.fromEntries(allowedCustomTitleTypes.map((type) => [type, [...new Set((Array.isArray(body.customTitles[type]) ? body.customTitles[type] : []).map((name) => String(name).trim()).filter(Boolean))].slice(0, 100)]));
      const customTitlesJson = JSON.stringify(customTitles);
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("INSERT INTO user_data (user_id, accounts_json, transactions_json, custom_titles_json, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET accounts_json = excluded.accounts_json, transactions_json = excluded.transactions_json, custom_titles_json = json_set(excluded.custom_titles_json, '$.__templates', json(COALESCE(json_extract(user_data.custom_titles_json, '$.__templates'), '[]')), '$.__categories', json(COALESCE(json_extract(user_data.custom_titles_json, '$.__categories'), '{}'))), updated_at = excluded.updated_at").bind(user.id, accountsJson, transactionsJson, customTitlesJson, now).run();
      return json({ ok: true, updatedAt: now });
    }
    return json({ error: "找不到功能" }, 404);
  } catch (error) {
    console.error("Ledger API error", error?.name || "Error", error?.message || String(error));
    if (error?.message === "payload_too_large") return json({ error: "資料量過大" }, 413);
    return json({ error: "系統暫時無法處理，請稍後再試" }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/exchange-rates" && request.method === "GET") return handleExchangeRates();
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url.pathname);
    const localLedger = /^\/ledger-local-v\d+\.html$/.test(url.pathname);
    const pathname = /^\/ledger(?:-local)?-v\d+\.html$/.test(url.pathname)
      ? "/ledger.html"
      : /^\/css\/style-v\d+\.css$/.test(url.pathname)
        ? "/css/style.css"
        : /^\/js\/app-v\d+\.js$/.test(url.pathname)
          ? "/js/app.js"
          : url.pathname;
    const asset = assets[pathname];
    if (!asset) return new Response("Not Found", { status: 404 });
    let body = asset.binary ? Uint8Array.from(atob(asset.body), (character) => character.charCodeAt(0)) : asset.body;
    if (localLedger && typeof body === "string") {
      body = body
        .replace("manifest.webmanifest?v=66", "manifest-local.webmanifest?v=66")
        .replace("日常帳本｜收支與代墊管理", "日常帳本｜免登入裝置版");
    }
    return new Response(body, { headers: { "content-type": asset.type, "cache-control": url.pathname.endsWith(".html") || url.pathname === "/" ? "no-cache" : "public, max-age=3600" } });
  }
};

