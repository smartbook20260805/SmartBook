(() => {
  "use strict";
  const TRANSACTION_KEY = "daily-ledger-transactions-v1";
  const ACCOUNT_KEY = "daily-ledger-accounts-v1";
  const CUSTOM_TITLES_KEY = "daily-ledger-custom-titles-v1";
  const RATE_CACHE_KEY = "daily-ledger-exchange-rates-v1";
  const RATE_CACHE_MS = 24 * 60 * 60 * 1000;
  const LOCAL_MODE = /^\/ledger-local(?:-v\d+)?\.html$/.test(window.location.pathname);
  const $ = (id) => document.getElementById(id);
  const els = {
    list: $("transactionList"),
    empty: $("emptyState"),
    dialog: $("transactionDialog"),
    form: $("transactionForm"),
    confirm: $("confirmDialog"),
    recovery: $("recoveryDialog"),
    recoveryForm: $("recoveryForm"),
    receivable: $("receivableDialog"),
    receivableForm: $("receivableForm"),
    accountDialog: $("accountDialog"),
    accountDetailDialog: $("accountDetailDialog"),
    accountForm: $("accountForm"),
    accountList: $("accountList"),
    accountOverview: $("accountOverview"),
    toast: $("toast")
  };
  const legacyTransactions = loadTransactions();
  const legacyAccounts = loadAccounts();
  let transactions = [];
  let accounts = defaultAccounts();
  let customTitles = loadCustomTitles();
  let currentUser = null;
  let cloudSyncTimer = null;
  let pendingDeleteId = null;
  let selectedDate = today();
  let weekCursor = selectedDate;
  let calendarSelectedDate = today();
  let accountReorderMode = false;
  let accountDragState = null;
  let calculatorExpression = "";
  let calculatorJustEvaluated = false;
  let selectedMainCategory = "";
  let customCategories = { expense: [], income: [], advance: [], receivable: [] };
  const CATEGORY_KEY = "daily-ledger-categories-v1";
  function normalizeCategories(value) {
    return Object.fromEntries(["expense", "income", "advance", "receivable"].map((type) => [type, (Array.isArray(value?.[type]) ? value[type] : []).filter((group) => group && typeof group.name === "string" && group.name.trim()).slice(0, 100).map((group) => ({ name: group.name.trim().slice(0, 40), items: [...new Set((Array.isArray(group.items) ? group.items : []).filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim().slice(0, 40)))].slice(0, 100) }))]));
  }
  let transactionTemplates = [];
  const TEMPLATE_KEY = "daily-ledger-templates-v1";
  const templateFields = ["title", "amount", "account", "fromAccount", "toAccount", "toAmount", "person", "customer", "stockName", "stockCurrency", "stockExchangeRate", "stockPrincipal", "stockProfit", "note"];
  function renderTemplates() {
    $("templateList").innerHTML = transactionTemplates.length ? transactionTemplates.map((item) => `<div class="template-item"><button type="button" data-template-use="${escapeHtml(item.id)}"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(typeLabel(item.type))} · ${escapeHtml(item.fields.title || item.fields.stockName || "帳戶轉帳")}</small></button><button type="button" data-template-delete="${escapeHtml(item.id)}" aria-label="刪除範本 ${escapeHtml(item.name)}">×</button></div>`).join("") : '<p>尚無範本，先填寫交易內容，再輸入範本名稱儲存。</p>';
  }
  async function persistTemplates(next) {
    if (LOCAL_MODE) localStorage.setItem(TEMPLATE_KEY, JSON.stringify(next));
    else await api("/api/templates", { method: "PUT", body: JSON.stringify({ templates: next }) });
    transactionTemplates = next;
    renderTemplates();
  }

  function defaultAccounts() {
    return [
      { id: "cash", type: "cash", name: "現金", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true },
      { id: "bank", type: "bank", name: "銀行", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true },
      { id: "post", type: "bank", name: "郵局", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true },
      { id: "credit", type: "credit", name: "信用卡", initialBalance: 0, currency: "TWD", exchangeRate: 1, rateMode: "auto", includeInNetWorth: true }
    ];
  }
  function normalizeAccount(account) {
    const currency = account?.currency || "TWD";
    const exchangeRate = currency === "TWD" ? 1 : Number(account?.exchangeRate || 1);
    return { ...account, currency, exchangeRate: exchangeRate > 0 ? exchangeRate : 1, rateMode: account?.rateMode || "auto", rateUpdatedAt: account?.rateUpdatedAt || "", includeInNetWorth: account?.includeInNetWorth !== false };
  }
  function normalizeAccounts(list) {
    return (Array.isArray(list) ? list : []).map(normalizeAccount);
  }
  function loadTransactions() {
    try {
      const data = JSON.parse(localStorage.getItem(TRANSACTION_KEY));
      return Array.isArray(data)
        ? data.map((item) => ({
            ...item,
            account: item.account || "cash",
            fromAccount: item.fromAccount || "",
            toAccount: item.toAccount || "",
            recoveredAccount: item.recoveredAccount || "",
            recoveredAmount: Number(item.recoveredAmount || 0),
            customer: item.customer || "",
            dueDate: item.dueDate || "",
            receivedAccount: item.receivedAccount || "",
            receivedAmount: Number(item.receivedAmount || 0),
            stockName: item.stockName || (item.type === "stock" ? item.title || "" : ""),
            stockPrincipal: Number(item.stockPrincipal || 0),
            profitRate: Number(item.profitRate || 0),
            stockCurrency: item.stockCurrency || "",
            stockExchangeRate: Number(item.stockExchangeRate || 0),
            stockOriginalPrincipal: Number(item.stockOriginalPrincipal || 0),
            stockOriginalProfit: Number(item.stockOriginalProfit || 0)
          }))
        : [];
    } catch {
      return [];
    }
  }
  function loadAccounts() {
    try {
      const data = JSON.parse(localStorage.getItem(ACCOUNT_KEY));
      if (Array.isArray(data) && data.length) return normalizeAccounts(data);
    } catch {}
    const defaults = defaultAccounts();
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify(defaults));
    return defaults;
  }
  function normalizeCustomTitles(value) {
    const allowed = ["expense", "income", "advance", "receivable"];
    return Object.fromEntries(allowed.map((type) => [type, [...new Set((Array.isArray(value?.[type]) ? value[type] : []).map((name) => String(name).trim()).filter(Boolean))].slice(0, 100)]));
  }
  function loadCustomTitles() {
    try { return normalizeCustomTitles(JSON.parse(localStorage.getItem(CUSTOM_TITLES_KEY) || "{}")); }
    catch { return normalizeCustomTitles({}); }
  }
  function saveTransactions() {
    if (LOCAL_MODE) {
      localStorage.setItem(TRANSACTION_KEY, JSON.stringify(transactions));
      return;
    }
    scheduleCloudSync();
  }
  function saveAccounts() {
    if (LOCAL_MODE) {
      localStorage.setItem(ACCOUNT_KEY, JSON.stringify(accounts));
      return;
    }
    scheduleCloudSync();
  }
  function saveCustomTitles() {
    if (LOCAL_MODE) localStorage.setItem(CUSTOM_TITLES_KEY, JSON.stringify(customTitles));
    else scheduleCloudSync();
  }
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers: { "content-type": "application/json", ...(options.headers || {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "連線失敗，請稍後再試");
    return data;
  }
  function scheduleCloudSync() {
    if (!currentUser) return;
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => syncCloudData(), 250);
  }
  async function syncCloudData(showSuccess = false) {
    if (!currentUser) return;
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = null;
    try {
      await api("/api/data", { method: "PUT", body: JSON.stringify({ accounts, transactions, customTitles }) });
      if (showSuccess) notify("資料已安全儲存到帳號");
    } catch (error) {
      notify(error.message || "雲端儲存失敗，請稍後再試");
    }
  }
  function setAuthMode(mode) {
    const registering = mode === "register";
    $("authForm").dataset.mode = mode;
    $("loginModeButton").classList.toggle("active", !registering);
    $("registerModeButton").classList.toggle("active", registering);
    $("authTitle").textContent = registering ? "建立新帳號" : "歡迎回來";
    $("authDescription").textContent = registering ? "註冊後即可在不同裝置同步帳本。" : "使用你的 Email 與密碼登入。";
    $("authSubmit").textContent = registering ? "註冊並開始使用" : "登入";
    $("authPassword").autocomplete = registering ? "new-password" : "current-password";
    $("authPassword").type = "password";
    $("passwordToggle").setAttribute("aria-label", "顯示密碼");
    $("passwordToggle").setAttribute("aria-pressed", "false");
    $("authError").hidden = true;
  }
  function showAuthError(message) {
    $("authError").textContent = message;
    $("authError").hidden = false;
  }
  function legacyDataIsMeaningful() {
    return legacyTransactions.length > 0 || legacyAccounts.some((account) => Number(account.initialBalance || 0) !== 0 || !["cash", "bank", "post", "credit"].includes(account.id));
  }
  function renderImportSetting() {
    $("legacyImportOpenButton").hidden = LOCAL_MODE;
    if (LOCAL_MODE) {
      $("importSettingLabel").textContent = "資料保存位置";
      $("importSettingTitle").textContent = "目前這台裝置";
      $("importStatusText").textContent = "帳戶與交易只保存在這個瀏覽器。清除網站資料或更換裝置後，資料不會自動同步。";
      $("importLocalButton").hidden = true;
      return;
    }
    const importChoice = localStorage.getItem(`daily-ledger-import-choice-${currentUser.id}`);
    const hasLegacyData = legacyDataIsMeaningful();
    if (importChoice === "imported") {
      $("importStatusText").textContent = "這台裝置的舊資料已匯入目前帳號。";
      $("importLocalButton").hidden = true;
      return;
    }
    if (hasLegacyData && transactions.length === 0) {
      $("importStatusText").textContent = `找到 ${legacyTransactions.length} 筆舊交易，可由你決定是否匯入目前帳號。`;
      $("importLocalButton").hidden = false;
      return;
    }
    if (hasLegacyData) {
      $("importStatusText").textContent = "目前帳號已有記帳資料，為避免覆蓋，舊資料匯入已停用。";
      $("importLocalButton").hidden = true;
      return;
    }
    $("importStatusText").textContent = "這台裝置目前沒有可匯入的舊記帳資料。";
    $("importLocalButton").hidden = true;
  }
  function configureModeUI() {
    if (!LOCAL_MODE) return;
    document.title = "日常帳本｜免登入裝置版";
    $("modeBadge").textContent = "免登入版・僅存此裝置";
    $("modeBadge").classList.add("local");
    $("accountSettingLabel").textContent = "使用方式";
    $("settingsEmail").textContent = "不需要登入帳號";
    $("settingsAccountNote").textContent = "開啟這個連結即可使用，不會同步到其他裝置。";
    $("logoutButton").hidden = true;
    $("passwordSettingsCard").hidden = true;
    $("currentModeName").textContent = "免登入裝置版";
    $("currentModeNote").textContent = "資料只保存在目前瀏覽器。";
    $("alternateModeLink").href = "ledger-v71.html";
    $("alternateModeLink").textContent = "開啟帳號登入版";
    $("privacyList").innerHTML = "<li>免登入版不會將帳本內容傳送到雲端帳號。</li><li>帳戶與交易資料保存在目前瀏覽器的 localStorage。</li><li>清除瀏覽器網站資料，可能會一併刪除帳本內容。</li><li>更換手機、電腦或瀏覽器時，資料不會自動同步。</li>";
  }
  function enterLocalApp() {
    try { customCategories = normalizeCategories(JSON.parse(localStorage.getItem(CATEGORY_KEY) || "{}")); } catch { customCategories = normalizeCategories({}); }
    try { const stored = JSON.parse(localStorage.getItem(TEMPLATE_KEY) || "[]"); transactionTemplates = Array.isArray(stored) ? stored : []; } catch { transactionTemplates = []; }
    currentUser = { id: "local-device", email: "" };
    accounts = normalizeAccounts(legacyAccounts.length ? legacyAccounts : defaultAccounts());
    transactions = legacyTransactions;
    customTitles = loadCustomTitles();
    configureModeUI();
    $("authScreen").hidden = true;
    document.body.classList.remove("auth-pending");
    renderInitialApp();
    switchView("home");
    renderImportSetting();
    refreshExchangeRates();
  }
  async function enterApp(user) {
    const data = await api("/api/data");
    currentUser = user;
    accounts = normalizeAccounts(Array.isArray(data.accounts) && data.accounts.length ? data.accounts : defaultAccounts());
    transactions = Array.isArray(data.transactions) ? data.transactions : [];
    customTitles = normalizeCustomTitles(data.customTitles || {});
    customCategories = normalizeCategories(data.customTitles?.__categories);
    transactionTemplates = Array.isArray(data.customTitles?.__templates) ? data.customTitles.__templates : [];
    $("settingsEmail").textContent = user.email;
    $("authScreen").hidden = true;
    document.body.classList.remove("auth-pending");
    renderInitialApp();
    switchView("home");
    renderImportSetting();
    refreshExchangeRates();
  }
  async function initializeAuth() {
    if (LOCAL_MODE) {
      enterLocalApp();
      return;
    }
    setAuthMode("login");
    try {
      const data = await api("/api/auth/me");
      await enterApp(data.user);
    } catch {
      $("authScreen").hidden = false;
      document.body.classList.add("auth-pending");
    }
  }
  function money(value) {
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency: "TWD",
      maximumFractionDigits: 0
    }).format(value);
  }
  function currencyMoney(value, currency = "TWD") {
    const noDecimals = currency === "JPY" || currency === "KRW";
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: 0,
      maximumFractionDigits: noDecimals ? 0 : 2
    }).format(Number(value || 0));
  }
  function accountRate(account) {
    if (!account || account.currency === "TWD") return 1;
    const rate = Number(account.exchangeRate || 1);
    return rate > 0 ? rate : 1;
  }
  function accountMoney(value, id) {
    return currencyMoney(value, getAccount(id)?.currency || "TWD");
  }
  function toTwd(value, accountOrId) {
    const account = typeof accountOrId === "string" ? accounts.find((item) => item.id === accountOrId) : accountOrId;
    return Number(value || 0) * accountRate(account);
  }
  function transactionTwdAmount(transaction) {
    if (transaction.type === "receivable") return Number(transaction.amount || 0);
    const accountId = transaction.type === "transfer"
        ? transaction.fromAccount
        : transaction.account;
    return toTwd(transaction.amount, accountId);
  }
  function transactionCurrency(transaction) {
    if (transaction.type === "receivable") return "TWD";
    const accountId = transaction.type === "transfer" ? transaction.fromAccount : transaction.account;
    return accounts.find((item) => item.id === accountId)?.currency || "TWD";
  }
  function transactionMoney(value, transaction) {
    return currencyMoney(value, transactionCurrency(transaction));
  }
  function loadRateCache() {
    try {
      const data = JSON.parse(localStorage.getItem(RATE_CACHE_KEY));
      return data && data.rates ? data : null;
    } catch { return null; }
  }
  function rateStatusText(updatedAt, fallback = false) {
    if (!updatedAt) return fallback ? "目前使用帳戶中已保存的匯率" : "尚未更新";
    const date = new Date(updatedAt);
    const label = Number.isNaN(date.getTime()) ? updatedAt : new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "numeric", day: "numeric" }).format(date);
    return `${fallback ? "連線失敗，沿用 " : "最近更新："}${label}`;
  }
  function applyExchangeRates(rateData) {
    let changed = false;
    accounts = accounts.map((account) => {
      if (account.currency === "TWD") return { ...account, exchangeRate: 1 };
      if (account.rateMode === "manual" || !Number(rateData?.rates?.[account.currency])) return account;
      const nextRate = Number(rateData.rates[account.currency]);
      if (Math.abs(nextRate - Number(account.exchangeRate || 0)) < 0.0000001 && account.rateUpdatedAt === rateData.updatedAt) return account;
      changed = true;
      return { ...account, exchangeRate: nextRate, rateUpdatedAt: rateData.updatedAt };
    });
    if (changed) {
      saveAccounts();
      renderAll();
      if (els.accountDialog.open) renderAccountList();
    }
  }
  async function refreshExchangeRates(force = false) {
    const status = $("rateUpdatedStatus");
    const button = $("refreshRatesButton");
    const cached = loadRateCache();
    if (cached) applyExchangeRates(cached);
    if (!force && cached && Date.now() - Number(cached.fetchedAt || 0) < RATE_CACHE_MS) {
      status.textContent = rateStatusText(cached.updatedAt);
      return;
    }
    if (button) button.disabled = true;
    status.textContent = "正在更新匯率…";
    try {
      const data = await api("/api/exchange-rates");
      const rateData = { ...data, fetchedAt: Date.now() };
      localStorage.setItem(RATE_CACHE_KEY, JSON.stringify(rateData));
      applyExchangeRates(rateData);
      status.textContent = rateStatusText(rateData.updatedAt);
      if (force) notify("匯率已更新");
    } catch {
      status.textContent = rateStatusText(cached?.updatedAt, true);
      if (force) notify("目前無法連線，已沿用最近匯率");
    } finally {
      if (button) button.disabled = false;
    }
  }
  function stockRate(principal, profit) {
    const base = moneyInputValue(principal);
    return base > 0 ? (moneyInputValue(profit) / base) * 100 : 0;
  }
  function moneyInputValue(value) {
    const normalized = String(value ?? "")
      .trim()
      .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 65248))
      .replace(/[，,\s]/g, "")
      .replace(/[．。]/g, ".")
      .replace(/[−－]/g, "-");
    const number = Number(normalized);
    return Number.isFinite(number) ? number : 0;
  }
  function calculatorResult(expression) {
    const compact = expression.replace(/\s/g, "");
    const tokens = compact.match(/\d*\.?\d+|[+−×÷]/g) || [];
    if (!tokens.length || tokens.join("") !== compact || /[+−×÷]$/.test(compact)) return null;
    const values = tokens.map((token) => (/^[+−×÷]$/.test(token) ? token : Number(token)));
    for (let index = 1; index < values.length - 1;) {
      const operator = values[index];
      if (operator === "×" || operator === "÷") {
        if (operator === "÷" && values[index + 1] === 0) return null;
        const result = operator === "×" ? values[index - 1] * values[index + 1] : values[index - 1] / values[index + 1];
        values.splice(index - 1, 3, result);
        index = 1;
      } else index += 2;
    }
    let result = Number(values[0]);
    for (let index = 1; index < values.length; index += 2) result = values[index] === "+" ? result + values[index + 1] : result - values[index + 1];
    return Number.isFinite(result) ? result : null;
  }
  function renderCalculator() {
    $("calculatorDisplay").textContent = calculatorExpression || "0";
  }
  function openCalculator() {
    if (!$("calculatorPanel").hidden) return;
    const currentAmount = String($("amount").value || "").replace(/[,，\s]/g, "");
    calculatorExpression = /^\d*\.?\d+$/.test(currentAmount) ? currentAmount : "";
    calculatorJustEvaluated = false;
    $("calculatorPanel").hidden = false;
    $("calculatorToggle").setAttribute("aria-expanded", "true");
    renderCalculator();
  }
  function closeCalculator() {
    $("calculatorPanel").hidden = true;
    $("calculatorToggle").setAttribute("aria-expanded", "false");
  }
  function formatStockRate(principal, profit) {
    const rate = stockRate(principal, profit);
    return `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`;
  }
  function signedStockProfit() {
    const amount = Math.abs(moneyInputValue($("stockProfit").value));
    return els.form.elements.stockDirection.value === "loss" ? -amount : amount;
  }
  function stockConversionValues() {
    const currency = $("stockCurrency").value || "TWD";
    const exchangeRate = currency === "TWD" ? 1 : moneyInputValue($("stockExchangeRate").value);
    const targetAccount = getAccount($("account").value);
    const targetRate = accountRate(targetAccount);
    const originalPrincipal = moneyInputValue($("stockPrincipal").value);
    const originalProfit = signedStockProfit();
    return {
      currency,
      exchangeRate,
      targetAccount,
      originalPrincipal,
      originalProfit,
      principalTwd: originalPrincipal * exchangeRate,
      profitTwd: originalProfit * exchangeRate,
      accountPrincipal: targetRate > 0 ? originalPrincipal * exchangeRate / targetRate : 0,
      accountProfit: targetRate > 0 ? originalProfit * exchangeRate / targetRate : 0
    };
  }
  function updateStockCurrencyRate(useLatestRate = false) {
    const currency = $("stockCurrency").value || "TWD";
    const isTwd = currency === "TWD";
    const cachedRate = Number(loadRateCache()?.rates?.[currency] || 0);
    if (isTwd) $("stockExchangeRate").value = "1";
    else if (useLatestRate && cachedRate > 0) $("stockExchangeRate").value = cachedRate.toFixed(6);
    $("stockExchangeRate").disabled = isTwd;
    $("stockExchangeRate").required = !isTwd && els.form.elements.type.value === "stock";
    $("stockExchangeRateHint").textContent = `1 ${currency} = ${Number($("stockExchangeRate").value || 0).toLocaleString("zh-TW", { maximumFractionDigits: 6 })} TWD`;
    updateStockRate();
  }
  function updateStockRate() {
    const rate = stockRate($("stockPrincipal").value, signedStockProfit());
    $("stockRate").textContent = `${rate > 0 ? "+" : ""}${rate.toFixed(2)}%`;
    $("stockRate").classList.toggle("loss", rate < 0);
    const converted = stockConversionValues();
    const accountCurrency = converted.targetAccount?.currency || "TWD";
    const signedTwd = `${converted.profitTwd >= 0 ? "+" : "−"}${currencyMoney(Math.abs(converted.profitTwd), "TWD")}`;
    const signedAccount = `${converted.accountProfit >= 0 ? "+" : "−"}${currencyMoney(Math.abs(converted.accountProfit), accountCurrency)}`;
    $("stockConversionPreview").innerHTML = converted.exchangeRate > 0
      ? `換算台幣：本金 ${currencyMoney(converted.principalTwd, "TWD")} · 損益 ${signedTwd}<br>實際入帳（${escapeHtml(converted.targetAccount?.name || "帳戶")}）：本金 ${currencyMoney(converted.accountPrincipal, accountCurrency)} · 損益 ${signedAccount}`
      : "請輸入正確的對台幣匯率";
    $("stockConversionPreview").classList.toggle("loss", converted.originalProfit < 0);
  }
  function escapeHtml(value = "") {
    const div = document.createElement("div");
    div.textContent = value;
    return div.innerHTML;
  }
  function today() {
    return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
  }
  function currentMonth() {
    return today().slice(0, 7);
  }
  function newId(prefix = "") {
    const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return `${prefix}${id}`;
  }
  function typeLabel(type) {
    return { income: "收入", expense: "支出", stock: "股票獲利", advance: "代墊", transfer: "轉帳", receivable: "應收款" }[type] || type;
  }
  function categoryLabel(type) {
    return {
      cash: "現金", bank: "銀行", credit: "信用卡", electronic_payment: "電子支付",
      stored_value: "儲值卡", loan: "貸款", securities: "證券", real_estate: "不動產",
      insurance: "保險", other: "其他分類"
    }[type] || type;
  }
  function isLiabilityAccount(type) {
    return type === "credit" || type === "loan";
  }
  const categoryGroups = {
    expense: [
      { name: "飲食", icon: "餐", items: ["早餐", "午餐", "晚餐", "宵夜", "食材", "零食＆點心", "飲料", "水果", "咖啡"] },
      { name: "住家", icon: "家", items: ["房租", "房貸", "水費", "電費", "瓦斯費", "管理費", "家具", "居家維修"] },
      { name: "電信", icon: "訊", items: ["手機費", "網路費", "訂閱服務"] },
      { name: "交通", icon: "行", items: ["加油", "停車費", "捷運", "公車", "火車", "高鐵", "計程車", "車輛保養"] },
      { name: "學習", icon: "學", items: ["書籍", "課程", "學費", "文具"] },
      { name: "娛樂", icon: "樂", items: ["電影", "遊戲", "旅遊", "聚會", "運動"] },
      { name: "購物", icon: "買", items: ["服飾", "日用品", "3C產品", "網路購物"] },
      { name: "家庭", icon: "親", items: ["孝親費", "育兒", "寵物"] },
      { name: "醫療＆健康", icon: "醫", items: ["醫療", "掛號費", "藥品", "健康檢查", "保健食品", "健身"] },
      { name: "金融＆保險", icon: "金", items: ["保險", "手續費", "貸款利息", "信用卡年費"] },
      { name: "稅金", icon: "稅", items: ["所得稅", "房屋稅", "地價稅", "牌照稅", "其他稅金"] },
      { name: "送禮＆捐贈", icon: "禮", items: ["禮物", "紅包", "捐款"] },
      { name: "其他雜項", icon: "其", items: ["其他支出", "雜費"] }
    ],
    income: [
      { name: "工作收入", icon: "薪", items: ["薪資", "獎金", "加班費", "兼職收入"] },
      { name: "投資收入", icon: "投", items: ["股息", "利息", "投資收益"] },
      { name: "銷售收入", icon: "售", items: ["商品銷售", "二手出售", "服務收入"] },
      { name: "其他收入", icon: "其", items: ["退款", "補助", "禮金", "其他收入"] }
    ],
    advance: [
      { name: "代墊類型", icon: "墊", items: ["餐費代墊", "交通代墊", "購物代墊", "旅遊代墊", "票券代墊", "住宿代墊", "其他代墊"] }
    ],
    receivable: [
      { name: "應收類型", icon: "收", items: ["商品銷售", "服務費", "借款", "租金", "代購款", "分帳", "其他應收款"] }
    ]
  };
  const categoryIconMap = {
    "飲食": "🍽️", "住家": "🏠", "電信": "📱", "交通": "🚌", "學習": "📚", "娛樂": "🎈",
    "購物": "🛍️", "家庭": "👨‍👩‍👧", "醫療＆健康": "🩺", "金融＆保險": "🏦", "稅金": "🧾",
    "送禮＆捐贈": "🎁", "其他雜項": "🪙", "工作收入": "💼", "投資收入": "📈",
    "銷售收入": "🏷️", "其他收入": "✨", "代墊類型": "🤝", "應收類型": "🧾", "自訂": "✦",
    "早餐": "🥪", "午餐": "🍱", "晚餐": "🍲", "宵夜": "🌙", "食材": "🥬", "零食＆點心": "🍪",
    "飲料": "🥤", "水果": "🍎", "咖啡": "☕", "房租": "🔑", "房貸": "🏠", "水費": "💧",
    "電費": "💡", "瓦斯費": "🔥", "手機費": "📱", "網路費": "🌐", "加油": "⛽", "停車費": "🅿️",
    "捷運": "🚇", "公車": "🚌", "火車": "🚆", "高鐵": "🚄", "計程車": "🚕", "書籍": "📖",
    "課程": "🎓", "電影": "🎬", "遊戲": "🎮", "旅遊": "🧳", "運動": "🏃", "服飾": "👕",
    "日用品": "🧴", "3C產品": "💻", "網路購物": "📦", "醫療": "🩺", "掛號費": "🏥", "藥品": "💊",
    "保險": "🛡️", "手續費": "💳", "薪資": "💰", "獎金": "🎉", "股息": "📊", "利息": "🏦",
    "商品銷售": "🏷️", "退款": "↩️", "補助": "🪙", "禮金": "🧧", "股利": "💵", "維修保養": "🔧",
    "代付": "🍽️", "餐費代墊": "🍽️", "交通代墊": "🚌", "購物代墊": "🛍️", "二手物": "💵",
    "股利收入": "🤏🏻", "維修": "🔧", "居家維修": "🔧", "車輛保養": "🔧", "修繕": "🔧"
  };
  function categoryIcon(name, fallback = "記") {
    return categoryIconMap[name] || String(fallback || name || "記").trim().slice(0, 1);
  }
  function transactionCategoryIcon(transaction) {
    if (transaction.type === "transfer") return "🔄";
    if (transaction.type === "stock") return "📈";
    const title = transaction.title || transaction.stockName || "";
    const parent = transaction.mainCategory || categoryGroupsForType(transaction.type).find((group) => group.items.includes(title))?.name;
    const fallback = parent ? categoryGroupsForType(transaction.type).find((group) => group.name === parent)?.icon : "記";
    return categoryIcon(title, categoryIcon(parent || "", fallback));
  }
  const commonTitles = Object.fromEntries(Object.entries(categoryGroups).map(([type, groups]) => [type, groups.flatMap((group) => group.items)]));
  function categoryGroupsForType(type) {
    const groups = (categoryGroups[type] || []).map((group) => ({ ...group, items: [...group.items] }));
    if (customTitles[type]?.length) groups.push({ name: "自訂", icon: "自", items: [...customTitles[type]] });
    for (const custom of customCategories[type] || []) {
      const existing = groups.find((group) => group.name === custom.name);
      if (existing) existing.items = [...new Set([...existing.items, ...custom.items])];
      else groups.push({ name: custom.name, icon: "自", items: [...custom.items] });
    }
    return groups;
  }
  function refreshCommonTitles() {
    const type = els.form.elements.type.value;
    const currentTitle = $("title").value.trim();
    const options = [...new Set(categoryGroupsForType(type).flatMap((group) => group.items))];
    $("commonTitle").innerHTML = `<option value="">選擇常見項目</option>${options.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}`;
    $("commonTitle").value = options.includes(currentTitle) ? currentTitle : "";
    updateCategoryPickerButton(currentTitle);
  }
  function updateCategoryPickerButton(title = $("title").value.trim()) {
    $("categoryPickerButton").querySelector("span").textContent = title ? `已選：${title}` : "選擇主分類、子分類";
  }
  function renderCategoryPicker() {
    const groups = categoryGroupsForType(els.form.elements.type.value);
    if (!groups.some((group) => group.name === selectedMainCategory)) selectedMainCategory = groups[0]?.name || "";
    $("mainCategoryList").innerHTML = groups.map((group) => `<button type="button" class="category-option${group.name === selectedMainCategory ? " active" : ""}" data-main-category="${escapeHtml(group.name)}" aria-pressed="${group.name === selectedMainCategory}"><span class="category-icon" aria-hidden="true">${escapeHtml(categoryIcon(group.name, group.icon))}</span><span class="category-option-label">${escapeHtml(group.name)}</span><span class="category-option-chevron" aria-hidden="true">›</span></button>`).join("");
    const selected = groups.find((group) => group.name === selectedMainCategory);
    const selectedTitle = $("title").value.trim();
    $("subCategoryList").innerHTML = selected?.items.length
      ? selected.items.map((name) => `<button type="button" class="category-option${name === selectedTitle ? " active" : ""}" data-sub-category="${escapeHtml(name)}" aria-pressed="${name === selectedTitle}"><span class="category-icon" aria-hidden="true">${escapeHtml(categoryIcon(name, selected.icon))}</span><span class="category-option-label">${escapeHtml(name)}</span><span class="category-option-check" aria-hidden="true">✓</span></button>`).join("")
      : `<p class="category-empty">尚無子分類，可在下方選擇「子分類」並新增。</p>`;
    $("categoryPickerTitle").closest(".category-picker-header").querySelector(".category-picker-selection").textContent = selectedMainCategory ? `目前瀏覽：${selectedMainCategory}` : "請先選擇主分類";
    updateCategoryAddLabel();
  }
  function updateCategoryAddLabel() {
    $("categoryAddLabel").textContent = $("categoryAddKind").value === "sub" ? `子分類名稱（${selectedMainCategory}）` : "主分類名稱";
  }
  function openCategoryPicker() {
    closeCalculator();
    const savedMainCategory = $("title").dataset.mainCategory;
    if (savedMainCategory) selectedMainCategory = savedMainCategory;
    renderCategoryPicker();
    $("categoryPickerOverlay").hidden = false;
    $("categoryPickerButton").setAttribute("aria-expanded", "true");
    $("mainCategoryList").querySelector(".active")?.focus();
  }
  function closeCategoryPicker() {
    $("categoryPickerOverlay").hidden = true;
    $("categoryPickerButton").setAttribute("aria-expanded", "false");
  }
  function renderCustomTitles() {
    const items = Object.entries(customTitles).flatMap(([type, names]) => names.map((name) => ({ type, name })));
    $("customTitleList").innerHTML = items.length
      ? items.map((item) => `<span class="custom-title-chip"><small>${typeLabel(item.type)}</small>${escapeHtml(item.name)}<button type="button" data-custom-title-type="${item.type}" data-custom-title-name="${escapeHtml(item.name)}" aria-label="刪除${escapeHtml(item.name)}">×</button></span>`).join("")
      : `<span class="custom-title-empty">尚未新增自訂項目</span>`;
  }
  function getAccount(id) {
    return accounts.find((account) => account.id === id) || accounts[0];
  }
  function accountName(id) {
    return getAccount(id)?.name || "未指定帳戶";
  }
  function accountBalance(id) {
    const account = getAccount(id);
    const initialBalance = Number(account?.initialBalance || 0);
    let balance = isLiabilityAccount(account?.type) ? -Math.abs(initialBalance) : initialBalance;
    transactions.forEach((t) => {
      const amount = Number(t.amount || 0);
      if (t.type === "income" && t.account === id) balance += amount;
      if (t.type === "stock" && t.account === id) balance += Number(t.stockPrincipal || 0) + amount;
      if ((t.type === "expense" || t.type === "advance") && t.account === id) balance -= amount;
      if (
        t.type === "advance" &&
        t.recovered &&
        (t.recoveredAccount || t.account) === id
      )
        balance += Number(t.recoveredAmount || (toTwd(amount, t.account) / accountRate(account)));
      if (t.type === "transfer" && t.fromAccount === id) balance -= amount;
      if (t.type === "transfer" && t.toAccount === id) balance += Number(t.toAmount || amount);
      if (t.type === "receivable" && t.received && t.receivedAccount === id) balance += Number(t.receivedAmount || (amount / accountRate(account)));
    });
    return balance;
  }
  function notify(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => els.toast.classList.remove("show"), 2200);
  }
  function dateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
      date.getDate()
    ).padStart(2, "0")}`;
  }
  function parseDate(value) {
    return new Date(`${value}T00:00:00`);
  }
  function weekStart(value) {
    const date = parseDate(value);
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    return date;
  }
  function renderWeekPicker() {
    const weekdays = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];
    const month = (selectedDate || $("monthFilter").value || currentMonth()).slice(0, 7);
    const [year, monthNumber] = month.split("-").map(Number);
    const daysInMonth = new Date(year, monthNumber, 0).getDate();
    const todayKey = today();
    const transactionDates = new Set(transactions.map((transaction) => transaction.date));
    $("weekDays").innerHTML = Array.from({ length: daysInMonth }, (_, index) => {
        const date = new Date(year, monthNumber - 1, index + 1);
        const key = dateKey(date);
        return `<button class="week-day-button${selectedDate === key ? " selected" : ""}${
          todayKey === key ? " today" : ""
        }${transactionDates.has(key) ? " has-transactions" : ""}" type="button" data-date="${key}" aria-label="${key}${transactionDates.has(key) ? "，有交易紀錄" : ""}" aria-pressed="${
          selectedDate === key ? "true" : "false"
        }"><span>${weekdays[date.getDay()]}</span><strong>${date.getDate()}</strong></button>`;
      })
      .join("");
    requestAnimationFrame(() => {
      const focusKey = selectedDate || (todayKey.startsWith(month) ? todayKey : `${month}-01`);
      $("weekDays").querySelector(`[data-date="${focusKey}"]`)?.scrollIntoView({
        behavior: "smooth",
        inline: "center",
        block: "nearest"
      });
    });
    if (selectedDate) {
      $("selectedDateLabel").textContent = new Intl.DateTimeFormat("zh-TW", {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long"
      }).format(parseDate(selectedDate));
    } else {
      const month = $("monthFilter").value || currentMonth();
      $("selectedDateLabel").textContent = `${month.replace("-", " 年 ")} 月全部交易`;
    }
  }
  function chooseDate(value) {
    selectedDate = value;
    weekCursor = value;
    $("monthFilter").value = value.slice(0, 7);
    renderTransactions();
  }
  function moveWeek(amount) {
    const date = parseDate(weekCursor);
    date.setDate(date.getDate() + amount * 7);
    weekCursor = dateKey(date);
    if (selectedDate) {
      selectedDate = weekCursor;
      $("monthFilter").value = selectedDate.slice(0, 7);
      renderTransactions();
    } else {
      renderWeekPicker();
    }
  }

  function accountOptions() {
    return accounts
      .map(
        (account) =>
          `<option value="${escapeHtml(account.id)}">${escapeHtml(account.name)}｜${categoryLabel(account.type)}｜餘額 ${escapeHtml(currencyMoney(accountBalance(account.id), account.currency))}</option>`
      )
      .join("");
  }
  function refreshAccountSelects() {
    ["account", "fromAccount", "toAccount", "recoveredAccount", "receivedAccount"].forEach((id) => {
      const select = $(id);
      const previous = select.value;
      select.innerHTML = accountOptions();
      if (accounts.some((account) => account.id === previous)) select.value = previous;
    });
    syncAccountPickerButtons();
  }
  let accountPickerTarget = null;
  function accountPickerRow(account) {
    return `<span class="account-choice-name">${escapeHtml(account.name)}<small>${escapeHtml(categoryLabel(account.type))} · ${escapeHtml(account.currency)}</small></span><strong class="account-choice-balance">${escapeHtml(currencyMoney(accountBalance(account.id), account.currency))}</strong>`;
  }
  function syncAccountPickerButtons() {
    ["account", "fromAccount", "toAccount", "recoveredAccount", "receivedAccount"].forEach((id) => {
      const select = $(id);
      let button = $(id + "Picker");
      if (!button) {
        button = document.createElement("button"); button.type = "button"; button.id = id + "Picker"; button.className = "account-choice-trigger";
        button.setAttribute("aria-haspopup", "dialog"); button.setAttribute("aria-label", "選擇帳戶");
        select.hidden = true; select.after(button);
        button.addEventListener("click", () => {
          accountPickerTarget = select;
          $("accountChoiceList").innerHTML = accounts.map((account) => `<button type="button" class="account-choice-row${account.id === select.value ? " selected" : ""}" data-choice-account="${escapeHtml(account.id)}" aria-pressed="${account.id === select.value}">${accountPickerRow(account)}</button>`).join("");
          $("accountChoiceDialog").showModal();
        });
      }
      const account = accounts.find((item) => item.id === select.value);
      button.innerHTML = account ? accountPickerRow(account) : "選擇帳戶";
    });
  }
  $("accountChoiceList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-choice-account]");
    if (!button || !accountPickerTarget) return;
    accountPickerTarget.value = button.dataset.choiceAccount;
    accountPickerTarget.dispatchEvent(new Event("change", { bubbles: true }));
    syncAccountPickerButtons();
    $("accountChoiceDialog").close();
  });
  $("closeAccountChoice").addEventListener("click", () => $("accountChoiceDialog").close());
  document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("toggle", () => { if (dialog.open) syncAccountPickerButtons(); }));
  function groupedAccounts() {
    const groups = [];
    accounts.forEach((account) => {
      let group = groups.find((item) => item.type === account.type);
      if (!group) {
        group = { type: account.type, items: [] };
        groups.push(group);
      }
      group.items.push(account);
    });
    return groups;
  }

  function renderAccountOverview() {
    const includedAccounts = accounts.filter((account) => account.includeInNetWorth !== false);
    const balances = includedAccounts.map((account) => toTwd(accountBalance(account.id), account));
    const assets = balances.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
    const liabilities = Math.abs(balances.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
    const netWorth = assets - liabilities;
    $("netWorthTotal").textContent = money(netWorth);
    $("netWorthTotal").className = netWorth < 0 ? "minus" : "plus";
    const excludedCount = accounts.length - includedAccounts.length;
    $("netWorthDetail").textContent = `資產 ${money(assets)} · 負債 ${money(liabilities)}${excludedCount ? ` · 已排除 ${excludedCount} 個帳戶` : ""}`;
    els.accountOverview.innerHTML = groupedAccounts()
      .map((group) => `<section class="account-category-group">
        <div class="account-category-heading"><h3>${escapeHtml(categoryLabel(group.type))}</h3><span>${group.items.length} 個帳戶</span></div>
        <div class="account-overview-grid">${group.items.map((account) => `<article class="account-overview-card">
          <p>${escapeHtml(categoryLabel(account.type))} · ${escapeHtml(account.currency)}</p>
          <h3>${escapeHtml(account.name)}${account.includeInNetWorth === false ? `<span class="net-worth-excluded-badge">不計入總資產</span>` : ""}</h3>
          <strong>${currencyMoney(accountBalance(account.id), account.currency)}</strong>
          <div class="account-overview-card-actions"><button class="text-button" type="button" data-account-action="detail" data-id="${escapeHtml(account.id)}">查看明細</button></div>
        </article>`).join("")}</div>
      </section>`)
      .join("");
  }
  function renderAccountList() {
    const groups = groupedAccounts();
    els.accountList.innerHTML = groups
      .map((group, groupIndex) => `<section class="account-list-group">
        <div class="account-list-group-heading"><div><p>帳戶分類</p><h3>${escapeHtml(categoryLabel(group.type))}</h3></div>${accountReorderMode ? `<div class="order-buttons"><button class="small-button" type="button" data-account-action="category-up" data-type="${escapeHtml(group.type)}" aria-label="將${escapeHtml(categoryLabel(group.type))}分類上移" ${groupIndex === 0 ? "disabled" : ""}>↑ 分類</button><button class="small-button" type="button" data-account-action="category-down" data-type="${escapeHtml(group.type)}" aria-label="將${escapeHtml(categoryLabel(group.type))}分類下移" ${groupIndex === groups.length - 1 ? "disabled" : ""}>↓ 分類</button></div>` : ""}</div>
        <div class="account-list-grid">${group.items.map((account) => `<article class="account-list-item${accountReorderMode ? " reorder-enabled" : ""}" data-account-id="${escapeHtml(account.id)}" data-account-type="${escapeHtml(account.type)}">
          ${accountReorderMode ? `<button class="account-drag-handle" type="button" data-drag-account-id="${escapeHtml(account.id)}" aria-label="按住滑動${escapeHtml(account.name)}；也可用方向鍵排序" aria-pressed="false"><span></span><span></span><span></span></button>` : ""}
          <div class="account-list-item-head">
            <div><p>${categoryLabel(account.type)} · ${escapeHtml(account.currency)}</p><h3>${escapeHtml(account.name)}</h3></div>
            <strong>${currencyMoney(accountBalance(account.id), account.currency)}</strong>
          </div>
          <p>${isLiabilityAccount(account.type) ? "初始負債" : "初始金額"}：${currencyMoney(Math.abs(Number(account.initialBalance || 0)), account.currency)}${account.currency !== "TWD" ? ` · 1 ${escapeHtml(account.currency)} ≈ ${money(account.exchangeRate)}` : ""}</p>
          <p class="net-worth-account-state ${account.includeInNetWorth === false ? "excluded" : "included"}">${account.includeInNetWorth === false ? "不計入總資產" : "已計入總資產"}</p>
          ${accountReorderMode ? `<p class="account-drag-hint">按住右側三條線直接滑動</p>` : `<div class="account-item-actions">
            <button class="small-button" type="button" data-account-action="detail" data-id="${escapeHtml(account.id)}">往來明細</button>
            <button class="small-button" type="button" data-account-action="edit" data-id="${escapeHtml(account.id)}">編輯</button>
            <button class="small-button danger" type="button" data-account-action="delete" data-id="${escapeHtml(account.id)}">刪除</button>
          </div>`}
        </article>`).join("")}</div>
      </section>`)
      .join("");
  }
  function updateAccountCurrencyFields() {
    const currency = $("accountCurrency").value || "TWD";
    const isTwd = currency === "TWD";
    const automatic = $("rateMode").value === "auto";
    $("rateMode").disabled = isTwd;
    $("exchangeRate").disabled = isTwd || automatic;
    $("exchangeRate").required = !isTwd;
    $("exchangeRateField").classList.toggle("is-disabled", isTwd || automatic);
    $("initialBalanceLabel").textContent = `初始金額（${currency}）`;
    const cached = loadRateCache();
    if (isTwd) $("exchangeRate").value = "1";
    else if (automatic && Number(cached?.rates?.[currency])) $("exchangeRate").value = Number(cached.rates[currency]).toFixed(6);
    $("exchangeRateHint").textContent = `1 ${currency} = ${Number($("exchangeRate").value || 1).toLocaleString("zh-TW", { maximumFractionDigits: 6 })} TWD${automatic && !isTwd ? "（每日自動更新）" : ""}`;
  }
  function resetAccountForm() {
    els.accountForm.reset();
    $("accountId").value = "";
    $("accountType").value = "bank";
    $("accountCurrency").value = "TWD";
    $("rateMode").value = "auto";
    $("exchangeRate").value = "1";
    $("initialBalance").value = "0";
    $("includeInNetWorth").checked = true;
    $("accountFormTitle").textContent = "新增帳戶";
    updateAccountCurrencyFields();
  }
  function openAccountManager() {
    setAccountReorderMode(false);
    resetAccountForm();
    renderAccountList();
    const cached = loadRateCache();
    $("rateUpdatedStatus").textContent = rateStatusText(cached?.updatedAt, !cached);
    els.accountDialog.showModal();
  }
  function setAccountReorderMode(enabled) {
    cancelAccountDrag();
    accountReorderMode = Boolean(enabled);
    const button = $("editAccountOrderButton");
    if (button) {
      button.textContent = accountReorderMode ? "完成" : "編輯排序";
      button.setAttribute("aria-pressed", String(accountReorderMode));
      button.classList.toggle("active", accountReorderMode);
    }
    renderAccountList();
  }
  function closeAccountManager() {
    setAccountReorderMode(false);
    els.accountDialog.close();
  }
  function cancelAccountDrag() {
    if (!accountDragState) return;
    accountDragState.card?.classList.remove("dragging");
    accountDragState.handle?.setAttribute("aria-pressed", "false");
    els.accountList.querySelectorAll(".drop-before,.drop-after").forEach((card) => card.classList.remove("drop-before", "drop-after"));
    $("accountDragStatus").hidden = true;
    try {
      if (accountDragState.handle?.hasPointerCapture(accountDragState.pointerId)) accountDragState.handle.releasePointerCapture(accountDragState.pointerId);
    } catch {}
    accountDragState = null;
  }
  function activateAccountDrag() {
    if (!accountDragState || accountDragState.active) return;
    accountDragState.active = true;
    accountDragState.card?.classList.add("dragging");
    accountDragState.handle?.setAttribute("aria-pressed", "true");
    $("accountDragStatus").hidden = false;
    $("accountDragStatus").textContent = `正在移動「${accountDragState.name}」，滑到目標位置後放開`;
    navigator.vibrate?.(25);
  }
  function startAccountDrag(event) {
    const handle = event.target.closest("[data-drag-account-id]");
    if (!handle || !accountReorderMode) return;
    event.preventDefault();
    cancelAccountDrag();
    const card = handle.closest(".account-list-item");
    accountDragState = {
      id: handle.dataset.dragAccountId,
      type: card?.dataset.accountType,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      card,
      handle,
      name: getAccount(handle.dataset.dragAccountId)?.name || "帳戶",
      active: false,
      moved: false,
      targetId: "",
      targetAfter: false
    };
    try { handle.setPointerCapture(event.pointerId); } catch {}
    activateAccountDrag();
  }
  function moveAccountDrag(event) {
    if (!accountDragState || event.pointerId !== accountDragState.pointerId) return;
    event.preventDefault();
    if (!accountDragState.active) return;
    if (Math.hypot(event.clientX - accountDragState.startX, event.clientY - accountDragState.startY) < 5) return;
    const draggedCard = accountDragState.card;
    const targetCard = [...els.accountList.querySelectorAll(".account-list-item")]
      .filter((card) => card !== draggedCard && card.dataset.accountType === accountDragState.type)
      .sort((a, b) => {
        const aRect = a.getBoundingClientRect();
        const bRect = b.getBoundingClientRect();
        return Math.hypot(event.clientX - (aRect.left + aRect.width / 2), event.clientY - (aRect.top + aRect.height / 2))
          - Math.hypot(event.clientX - (bRect.left + bRect.width / 2), event.clientY - (bRect.top + bRect.height / 2));
      })[0];
    if (!targetCard || !draggedCard) return;
    const targetId = targetCard.dataset.accountId;
    const after = event.clientY > targetCard.getBoundingClientRect().top + targetCard.offsetHeight / 2;
    els.accountList.querySelectorAll(".drop-before,.drop-after").forEach((card) => card.classList.remove("drop-before", "drop-after"));
    targetCard.classList.add(after ? "drop-after" : "drop-before");
    accountDragState.moved = true;
    accountDragState.targetId = targetId;
    accountDragState.targetAfter = after;
    $("accountDragStatus").textContent = `放到「${getAccount(targetId)?.name || "目標帳戶"}」${after ? "後面" : "前面"}`;
    const dialogRect = els.accountDialog.getBoundingClientRect();
    if (event.clientY < dialogRect.top + 70) els.accountDialog.scrollBy({ top: -18 });
    if (event.clientY > dialogRect.bottom - 70) els.accountDialog.scrollBy({ top: 18 });
  }
  function endAccountDrag(event) {
    if (!accountDragState || event.pointerId !== accountDragState.pointerId) return;
    const { id, moved, targetId, targetAfter } = accountDragState;
    cancelAccountDrag();
    if (!moved || !targetId) return;
    const fromIndex = accounts.findIndex((account) => account.id === id);
    if (fromIndex < 0) return;
    const [movedAccount] = accounts.splice(fromIndex, 1);
    const targetIndex = accounts.findIndex((account) => account.id === targetId);
    if (targetIndex < 0) {
      accounts.splice(fromIndex, 0, movedAccount);
      return;
    }
    accounts.splice(targetIndex + (targetAfter ? 1 : 0), 0, movedAccount);
    saveAccounts();
    renderAll();
    renderAccountList();
    notify("帳戶順序已更新");
  }
  function editAccount(id) {
    const account = getAccount(id);
    if (!account) return;
    $("accountId").value = account.id;
    $("accountType").value = account.type;
    $("accountName").value = account.name;
    $("initialBalance").value = Number(account.initialBalance || 0);
    $("accountCurrency").value = account.currency || "TWD";
    $("rateMode").value = account.rateMode || "auto";
    $("exchangeRate").value = Number(account.exchangeRate || 1);
    $("includeInNetWorth").checked = account.includeInNetWorth !== false;
    $("accountFormTitle").textContent = "編輯帳戶";
    updateAccountCurrencyFields();
    $("accountName").focus();
  }
  function moveAccountCategory(type, direction) {
    const groups = groupedAccounts();
    const index = groups.findIndex((group) => group.type === type);
    const destination = index + direction;
    if (index < 0 || destination < 0 || destination >= groups.length) return;
    [groups[index], groups[destination]] = [groups[destination], groups[index]];
    accounts = groups.flatMap((group) => group.items);
    saveAccounts();
    renderAll();
    renderAccountList();
    notify("分類順序已更新");
  }
  function moveAccountWithinCategory(id, direction) {
    const groups = groupedAccounts();
    const group = groups.find((item) => item.items.some((account) => account.id === id));
    if (!group) return;
    const index = group.items.findIndex((account) => account.id === id);
    const destination = index + direction;
    if (destination < 0 || destination >= group.items.length) return;
    [group.items[index], group.items[destination]] = [group.items[destination], group.items[index]];
    accounts = groups.flatMap((item) => item.items);
    saveAccounts();
    renderAll();
    renderAccountList();
    notify("帳戶順序已更新");
  }
  function deleteAccount(id) {
    const account = getAccount(id);
    const inUse = transactions.some(
      (t) =>
        t.account === id ||
        t.fromAccount === id ||
        t.toAccount === id ||
        t.recoveredAccount === id ||
        t.receivedAccount === id
    );
    if (inUse) {
      notify("此帳戶已有往來紀錄，無法刪除");
      return;
    }
    if (accounts.length <= 1) {
      notify("至少需要保留一個帳戶");
      return;
    }
    accounts = accounts.filter((item) => item.id !== id);
    saveAccounts();
    renderAll();
    renderAccountList();
    notify(`${account?.name || "帳戶"}已刪除`);
  }
  function accountEntries(id) {
    const account = getAccount(id);
    const entries = [
      {
        date: "",
        createdAt: "",
        label: "初始金額",
        detail: "帳戶建立時設定",
        amount: isLiabilityAccount(account?.type) ? -Math.abs(Number(account?.initialBalance || 0)) : Number(account?.initialBalance || 0)
      }
    ];
    transactions.forEach((t) => {
      const amount = Number(t.amount || 0);
      if (t.type === "income" && t.account === id) {
        entries.push({ id: t.id, date: t.date, createdAt: t.createdAt, label: `收入 · ${t.title}`, detail: t.note, amount });
      }
      if (t.type === "stock" && t.account === id) {
        entries.push({
          id: t.id,
          date: t.date,
          createdAt: t.createdAt,
          label: `股票損益 · ${t.stockName || t.title}`,
          detail: `本金 ${accountMoney(t.stockPrincipal || 0, id)} · 損益 ${amount >= 0 ? "+" : "−"}${accountMoney(Math.abs(amount), id)} · 獲利率 ${formatStockRate(t.stockPrincipal, amount)}`,
          amount: Number(t.stockPrincipal || 0) + amount
        });
      }
      if (t.type === "expense" && t.account === id) {
        entries.push({ id: t.id, date: t.date, createdAt: t.createdAt, label: `支出 · ${t.title}`, detail: t.note, amount: -amount });
      }
      if (t.type === "advance" && t.account === id) {
        entries.push({
          id: t.id,
          date: t.date,
          createdAt: t.createdAt,
          label: `代墊 · ${t.title}`,
          detail: t.person ? `對象：${t.person}` : t.note,
          amount: -amount
        });
      }
      if (
        t.type === "advance" &&
        t.recovered &&
        (t.recoveredAccount || t.account) === id
      ) {
        entries.push({
          id: t.id,
          date: t.recoveredDate,
          createdAt: t.createdAt,
          label: `代墊收回 · ${t.title}`,
          detail: `${t.person ? `對象：${t.person} · ` : ""}原付款帳戶：${accountName(t.account)}`,
          amount: Number(t.recoveredAmount || (toTwd(amount, t.account) / accountRate(account)))
        });
      }
      if (t.type === "receivable" && t.received && t.receivedAccount === id) {
        entries.push({
          id: t.id,
          date: t.receivedDate,
          createdAt: t.createdAt,
          label: `應收款入帳 · ${t.title}`,
          detail: `${t.customer ? `客戶：${t.customer}` : "未填客戶"} · 原交易日：${t.date}`,
          amount: Number(t.receivedAmount || (amount / accountRate(account)))
        });
      }
      if (t.type === "transfer" && t.fromAccount === id) {
        entries.push({
          id: t.id,
          date: t.date,
          createdAt: t.createdAt,
          label: `轉出至 ${accountName(t.toAccount)}`,
          detail: t.note,
          amount: -amount
        });
      }
      if (t.type === "transfer" && t.toAccount === id) {
        entries.push({
          id: t.id,
          date: t.date,
          createdAt: t.createdAt,
          label: `由 ${accountName(t.fromAccount)} 轉入`,
          detail: t.note,
          amount: Number(t.toAmount || amount)
        });
      }
    });
    return entries.sort(
      (a, b) => (b.date || "0000").localeCompare(a.date || "0000") || (b.createdAt || "").localeCompare(a.createdAt || "")
    );
  }
  function openAccountDetail(id) {
    const account = getAccount(id);
    if (!account) return;
    $("accountDetailTitle").textContent = `${account.name}往來明細`;
    $("accountDetailBalance").textContent = currencyMoney(accountBalance(id), account.currency);
    const groups = new Map();
    accountEntries(id).forEach((entry) => {
      const key = entry.date || "初始設定";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    });
    $("accountDetailList").innerHTML =
      [...groups.entries()]
        .map(
          ([date, entries]) => `<section class="detail-day">
            <h3>${escapeHtml(date)}</h3>
            ${entries
              .map(
                (entry) => entry.id ? `<button type="button" class="detail-entry detail-entry-button" data-account-entry-id="${escapeHtml(entry.id)}" aria-label="編輯${escapeHtml(entry.label)}">
                  <div><p>${escapeHtml(entry.label)}</p><small>${escapeHtml(entry.detail || "沒有備註")}</small></div>
                  <strong class="${entry.amount >= 0 ? "plus" : "minus"}">${entry.amount >= 0 ? "+" : "−"}${currencyMoney(Math.abs(entry.amount), account.currency)}</strong>
                </button>` : `<div class="detail-entry">
                  <div><p>${escapeHtml(entry.label)}</p><small>${escapeHtml(entry.detail || "沒有備註")}</small></div>
                  <strong class="${entry.amount >= 0 ? "plus" : "minus"}">${entry.amount >= 0 ? "+" : "−"}${currencyMoney(Math.abs(entry.amount), account.currency)}</strong>
                </div>`
              )
              .join("")}
          </section>`
        )
        .join("") || `<div class="account-detail-empty">尚無往來明細</div>`;
    if (els.accountDialog.open) els.accountDialog.close();
    els.accountDetailDialog.showModal();
  }

  $("accountDetailList").addEventListener("click", (event) => {
    const entry = event.target.closest("[data-account-entry-id]");
    if (!entry) return;
    const transactionId = entry.dataset.accountEntryId;
    els.accountDetailDialog.close();
    openTransactionForm(transactionId);
  });

  function openSummaryDetail(kind) {
    const month = $("monthFilter").value || currentMonth();
    const titles = { income: "本月收入", expense: "本月支出", balance: "本月結餘", advance: "未收回代墊", receivable: "未收應收款", stock: "本月股票損益" };
    const pending = kind === "advance" || kind === "receivable";
    const rows = transactions.filter((t) => {
      if (kind === "advance") return t.type === "advance" && !t.recovered;
      if (kind === "receivable") return t.type === "receivable" && !t.received;
      if (!t.date.startsWith(month)) return false;
      if (kind === "income") return t.type === "income" || t.type === "receivable";
      if (kind === "balance") return ["income", "receivable", "expense", "stock"].includes(t.type);
      return t.type === kind;
    }).sort((a, b) => b.date.localeCompare(a.date));
    const value = (t) => transactionTwdAmount(t) * (kind === "balance" && t.type === "expense" ? -1 : 1);
    $("summaryDetailTitle").textContent = titles[kind] + "明細";
    $("summaryDetailPeriod").textContent = `${pending ? "全部日期・尚未收款" : month} · ${rows.length} 筆`;
    $("summaryDetailTotal").textContent = money(rows.reduce((sum, t) => sum + value(t), 0));
    $("summaryDetailNote").textContent = kind === "balance" ? "結餘＝收入（含應收款）－支出＋股票損益；金額以台幣計算。" : kind === "income" ? "依目前帳本統計，收入包含當月應收款；尚未收款會另外標示。" : "金額以台幣計算；點選一筆可查看及修改完整交易。";
    $("summaryDetailList").innerHTML = rows.length ? rows.map((t) => `<button type="button" class="summary-detail-row" data-detail-id="${escapeHtml(t.id)}"><span><strong>${escapeHtml(t.title || t.stockName || typeLabel(t.type))}</strong><small>${escapeHtml(t.date)} · ${escapeHtml(typeLabel(t.type))} · ${escapeHtml(t.type === "receivable" ? (t.received ? accountName(t.receivedAccount) : "尚未收款") : accountName(t.account))}</small>${t.person || t.customer ? `<small>${escapeHtml(t.person || t.customer)}</small>` : ""}${t.note ? `<small>${escapeHtml(t.note)}</small>` : ""}</span><b class="${value(t) < 0 ? "minus" : ""}">${money(value(t))}</b></button>`).join("") : '<p class="report-empty">這個項目目前沒有交易紀錄。</p>';
    $("summaryDetailDialog").showModal();
  }
  for (const kind of ["income", "expense", "balance", "advance", "receivable", "stock"]) {
    const card = $(kind + "Total").closest(".summary-card");
    card.tabIndex = 0; card.setAttribute("role", "button"); card.setAttribute("aria-haspopup", "dialog");
    card.addEventListener("click", () => openSummaryDetail(kind));
    card.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openSummaryDetail(kind); } });
  }
  $("closeSummaryDetail").addEventListener("click", () => $("summaryDetailDialog").close());
  $("exitSummaryDetail").addEventListener("click", () => $("summaryDetailDialog").close());
  $("summaryDetailList").addEventListener("click", (event) => {
    const subgroup = event.target.closest("[data-report-subcategory]");
    if (subgroup) { openCategoryReportDetail(subgroup.dataset.reportScope, subgroup.dataset.reportParent, subgroup.dataset.reportSubcategory); return; }
    const back = event.target.closest("[data-report-back]");
    if (back) { openCategoryReportDetail(back.dataset.reportScope, back.dataset.reportBack); return; }
    const button = event.target.closest("[data-detail-id]");
    if (button) { $("summaryDetailDialog").close(); openTransactionForm(button.dataset.detailId); }
  });
  function renderTransactions() {
    renderWeekPicker();
    const month = $("monthFilter").value || currentMonth();
    const monthRows = transactions.filter((t) => t.date.startsWith(month));
    const sum = (type) =>
      monthRows.filter((t) => t.type === type).reduce((total, t) => total + transactionTwdAmount(t), 0);
    const income = sum("income") + sum("receivable");
    const expense = sum("expense");
    const stock = sum("stock");
    const openAdvances = transactions.filter((t) => t.type === "advance" && !t.recovered);
    const openReceivables = transactions.filter((t) => t.type === "receivable" && !t.received);

    $("incomeTotal").textContent = money(income);
    $("expenseTotal").textContent = money(expense);
    $("balanceTotal").textContent = money(income - expense + stock);
    $("advanceTotal").textContent = money(openAdvances.reduce((total, t) => total + transactionTwdAmount(t), 0));
    $("receivableTotal").textContent = money(openReceivables.reduce((total, t) => total + transactionTwdAmount(t), 0));
    $("stockTotal").textContent = money(stock);
    $("stockTotal").classList.toggle("loss", stock < 0);
    $("incomeCount").textContent = `${monthRows.filter((t) => t.type === "income" || t.type === "receivable").length} 筆收入`;
    $("expenseCount").textContent = `${monthRows.filter((t) => t.type === "expense").length} 筆支出`;
    $("advanceCount").textContent = `${openAdvances.length} 筆待收回`;
    $("receivableCount").textContent = `${openReceivables.length} 筆待收款`;
    $("stockCount").textContent = `${monthRows.filter((t) => t.type === "stock").length} 筆股票紀錄`;

    const query = $("searchInput").value.trim().toLowerCase();
    const type = $("typeFilter").value;
    const rows = transactions
      .filter((t) => {
        const accountText = t.type === "transfer"
          ? `${accountName(t.fromAccount)} ${accountName(t.toAccount)}`
          : t.type === "receivable"
            ? (t.received ? accountName(t.receivedAccount) : "應收款")
            : accountName(t.account);
        const searchable = `${t.title} ${t.person || ""} ${t.customer || ""} ${t.note || ""} ${accountText}`.toLowerCase();
        return (
          (!query || searchable.includes(query)) &&
          (type === "all" || t.type === type) &&
          t.date.startsWith(month) &&
          (!selectedDate || t.date === selectedDate)
        );
      })
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || "").localeCompare(a.createdAt || ""));

    els.empty.hidden = rows.length > 0;
    els.list.hidden = rows.length === 0;
    els.list.innerHTML = rows
      .map((t) => {
        const d = new Date(`${t.date}T00:00:00`);
        const stockLoss = t.type === "stock" && Number(t.amount) < 0;
        const sign = t.type === "income" || t.type === "receivable" || (t.type === "stock" && !stockLoss) ? "+" : t.type === "transfer" ? "⇄ " : "−";
        const recovery =
          t.type === "advance"
            ? t.recovered
              ? `<span class="tag recovered">已收回 ${escapeHtml(t.recoveredDate)} → ${escapeHtml(accountName(t.recoveredAccount || t.account))}</span><button class="recover-button undo-recovery-button" data-action="undo-recover" data-id="${t.id}">取消收回</button>`
              : `<button class="recover-button" data-action="recover" data-id="${t.id}">標記已收回</button>`
            : t.type === "receivable"
              ? t.received
                ? `<span class="tag recovered">已收款 ${escapeHtml(t.receivedDate)} → ${escapeHtml(accountName(t.receivedAccount))}</span><button class="recover-button undo-recovery-button" data-action="undo-receive" data-id="${t.id}">取消收款</button>`
                : `<button class="recover-button" data-action="receive" data-id="${t.id}">標記已收款</button>`
              : "";
        const title = t.type === "transfer" ? "帳戶轉帳" : t.title;
        const accountTag =
          t.type === "transfer"
            ? `<span class="tag transfer-route">${escapeHtml(accountName(t.fromAccount))} → ${escapeHtml(accountName(t.toAccount))}</span>`
            : t.type === "receivable"
              ? `<span class="tag">${t.received ? escapeHtml(accountName(t.receivedAccount)) : "尚未入帳"}</span>`
            : `<span class="tag">${escapeHtml(accountName(t.account))}</span>`;
        const detail =
          t.type === "transfer"
            ? (t.note ? escapeHtml(t.note) : "")
            : t.type === "receivable"
              ? `客戶：${escapeHtml(t.customer || "未填寫")} · 預計收款：${escapeHtml(t.dueDate || "未設定")}${t.note ? ` · ${escapeHtml(t.note)}` : ""}`
            : t.type === "stock"
              ? `${t.stockCurrency && t.stockCurrency !== transactionCurrency(t) ? `原幣：本金 ${currencyMoney(t.stockOriginalPrincipal || 0, t.stockCurrency)} · 損益 ${Number(t.stockOriginalProfit || 0) >= 0 ? "+" : "−"}${currencyMoney(Math.abs(Number(t.stockOriginalProfit || 0)), t.stockCurrency)} · 匯率 ${Number(t.stockExchangeRate || 0).toLocaleString("zh-TW", { maximumFractionDigits: 6 })} · ` : ""}換算本金：${transactionMoney(t.stockPrincipal || 0, t)} · 獲利率：${Number(t.profitRate ?? stockRate(t.stockPrincipal, t.amount)).toFixed(2)}% · 實際入帳：${transactionMoney(Number(t.stockPrincipal || 0) + Number(t.amount || 0), t)}${t.note ? ` · ${escapeHtml(t.note)}` : ""}`
            : escapeHtml(t.note) || "沒有備註";
        return `<article class="transaction-item">
          <div class="date-tile"><span class="date-tile-icon" aria-hidden="true">▦</span><strong>${String(d.getDate()).padStart(2, "0")}</strong><small>${d.getMonth() + 1} 月</small></div>
          <span class="transaction-category-icon type-${escapeHtml(t.type)}" aria-hidden="true">${escapeHtml(transactionCategoryIcon(t))}</span>
          <div class="transaction-main"><h3 class="record-heading${t.type === "transfer" ? " transfer-heading" : ""}"><span class="transaction-title">${escapeHtml(title)}</span><span class="tag ${t.type}">${typeLabel(t.type)}</span>${accountTag}${t.type === "advance" && t.person ? `<span class="tag">對象：${escapeHtml(t.person)}</span>` : ""}</h3>${detail ? `<p>${detail}</p>` : ""}${recovery}</div>
          <div class="amount ${t.type}${stockLoss ? " loss" : ""}">${sign}${t.type === "transfer" ? accountMoney(t.amount, t.fromAccount) : transactionMoney(t.type === "stock" ? Math.abs(Number(t.amount)) : t.amount, t)}</div>
          <div class="item-actions"><button class="icon-button" data-action="edit" data-id="${t.id}" aria-label="編輯">✎</button><button class="icon-button" data-action="delete" data-id="${t.id}" aria-label="刪除">×</button></div>
        </article>`;
      })
      .join("");
  }
  function totalsForRows(rows) {
    const income = rows
      .filter((t) => t.type === "income" || t.type === "receivable")
      .reduce((sum, t) => sum + transactionTwdAmount(t), 0);
    const expense = rows
      .filter((t) => t.type === "expense")
      .reduce((sum, t) => sum + transactionTwdAmount(t), 0);
    const stock = rows
      .filter((t) => t.type === "stock")
      .reduce((sum, t) => sum + transactionTwdAmount(t), 0);
    return { income, expense, stock, balance: income - expense + stock };
  }
  function chartRows(items, labelFormatter = (item) => item.label) {
    const max = Math.max(1, ...items.flatMap((item) => [item.income, item.expense, Math.abs(item.stock || 0)]));
    return items
      .map(
        (item) => `<div class="month-chart-row">
          <span>${escapeHtml(labelFormatter(item))}</span>
          <div class="month-bars">
            <div class="chart-bar-line"><div class="chart-track"><span class="chart-fill income" style="width:${(item.income / max) * 100}%"></span></div><span class="chart-value">${money(item.income)}</span></div>
            <div class="chart-bar-line"><div class="chart-track"><span class="chart-fill expense" style="width:${(item.expense / max) * 100}%"></span></div><span class="chart-value">${money(item.expense)}</span></div>
            <div class="chart-bar-line"><div class="chart-track"><span class="chart-fill stock${item.stock < 0 ? " loss" : ""}" style="width:${(Math.abs(item.stock || 0) / max) * 100}%"></span></div><span class="chart-value ${item.stock < 0 ? "minus" : "stock-value"}">${money(item.stock || 0)}</span></div>
          </div>
        </div>`
      )
      .join("");
  }
  function breakdownRows(items, emptyText) {
    const sorted = items.filter((item) => item.amount > 0).sort((a, b) => b.amount - a.amount);
    const max = Math.max(1, ...sorted.map((item) => item.amount));
    return sorted.length
      ? sorted
          .map(
            (item) => `<div class="breakdown-row"><div class="breakdown-head"><span>${escapeHtml(item.name)}</span><strong>${money(item.amount)}</strong></div><div class="breakdown-track"><span class="breakdown-fill" style="width:${(item.amount / max) * 100}%"></span></div></div>`
          )
          .join("")
      : `<div class="report-empty">${emptyText}</div>`;
  }
  function categoryBreakdownRows(items, emptyText) {
    const sorted = items.filter((item) => item.amount > 0).sort((a, b) => b.amount - a.amount);
    const total = sorted.reduce((sum, item) => sum + item.amount, 0);
    return sorted.length
      ? sorted.map((item) => `<div class="breakdown-row"><div class="breakdown-head"><span>${escapeHtml(item.name)}</span><strong>${money(item.amount)} <small>${Math.round((item.amount / total) * 100)}%</small></strong></div><div class="breakdown-track"><span class="breakdown-fill" style="width:${(item.amount / total) * 100}%"></span></div></div>`).join("")
      : `<div class="report-empty">${emptyText}</div>`;
  }
  function renderCalendarDay() {
    const rows = transactions
      .filter((t) => t.date === calendarSelectedDate)
      .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    const totals = totalsForRows(rows);
    $("calendarDayTitle").textContent = new Intl.DateTimeFormat("zh-TW", {
      month: "long",
      day: "numeric",
      weekday: "long"
    }).format(parseDate(calendarSelectedDate));
    $("calendarDayNet").textContent = `${totals.balance >= 0 ? "+" : "−"}${money(Math.abs(totals.balance))}`;
    $("calendarDayNet").className = totals.balance >= 0 ? "plus" : "minus";
    $("calendarDayList").innerHTML = rows.length
      ? rows
          .map((t) => {
            const isIncome = t.type === "income" || t.type === "receivable" || (t.type === "stock" && Number(t.amount) >= 0);
            const neutral = t.type === "transfer";
            const sign = neutral ? "⇄" : isIncome ? "+" : "−";
            const account = t.type === "transfer"
              ? `${accountName(t.fromAccount)} → ${accountName(t.toAccount)}`
              : t.type === "receivable" && !t.received
                ? "尚未入帳"
                : accountName(t.receivedAccount || t.account);
            return `<div class="calendar-entry"><div><strong>${escapeHtml(t.type === "transfer" ? "帳戶轉帳" : t.title)}</strong><small>${typeLabel(t.type)} · ${escapeHtml(account)}${t.type === "stock" ? ` · ${formatStockRate(t.stockPrincipal, t.amount)}` : ""}</small></div><b class="${neutral ? "neutral" : isIncome ? "plus" : "minus"}">${sign}${t.type === "transfer" ? `${accountMoney(t.amount, t.fromAccount)} → ${accountMoney(t.toAmount || t.amount, t.toAccount)}` : transactionMoney(t.type === "stock" ? Math.abs(Number(t.amount)) : t.amount, t)}</b></div>`;
          })
          .join("")
      : `<div class="report-empty">這一天還沒有交易</div>`;
  }
  function renderCalendar() {
    const month = $("calendarMonth").value || currentMonth();
    if (!calendarSelectedDate.startsWith(month)) calendarSelectedDate = `${month}-01`;
    const [year, monthNumber] = month.split("-").map(Number);
    const firstDay = new Date(year, monthNumber - 1, 1).getDay();
    const days = new Date(year, monthNumber, 0).getDate();
    const cells = Array.from({ length: firstDay }, () => `<div class="calendar-cell blank"></div>`);
    for (let day = 1; day <= days; day += 1) {
      const key = `${month}-${String(day).padStart(2, "0")}`;
      const totals = totalsForRows(transactions.filter((t) => t.date === key));
      cells.push(`<button type="button" class="calendar-cell${calendarSelectedDate === key ? " selected" : ""}${today() === key ? " today" : ""}" data-calendar-date="${key}"><span>${day}</span>${totals.income ? `<small class="plus">+${money(totals.income)}</small>` : ""}${totals.expense ? `<small class="minus">−${money(totals.expense)}</small>` : ""}</button>`);
    }
    $("calendarGrid").innerHTML = cells.join("");
    renderCalendarDay();
  }
  function monthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  }
  function comparisonDelta(current, previous, reverse = false) {
    if (!previous) {
      if (!current) return { text: "0%", detail: "與上月持平", tone: "same" };
      return { text: "—%", detail: "上月為 0，無法計算", tone: "same" };
    }
    const percentage = Math.round(((current - previous) / Math.abs(previous)) * 100);
    if (!percentage) return { text: "0%", detail: "與上月持平", tone: "same" };
    const improved = reverse ? percentage < 0 : percentage > 0;
    return { text: `${percentage > 0 ? "+" : "−"}${Math.abs(percentage)}%`, detail: `較上月${percentage > 0 ? "增加" : "減少"}`, tone: improved ? "better" : "worse" };
  }
  function renderSixMonthTrend(items) {
    const canvas = $("sixMonthTrendCanvas");
    const wrapper = $("sixMonthTrend");
    const tooltip = $("trendTooltip");
    const labels = $("trendMonthLabels");
    const width = Math.max(wrapper.clientWidth, 280);
    const height = width < 480 ? 220 : 260;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    context.scale(ratio, ratio);
    const padding = { top: 18, right: 13, bottom: 12, left: width < 480 ? 37 : 48 };
    const graphWidth = width - padding.left - padding.right;
    const graphHeight = height - padding.top - padding.bottom;
    const axisMax = Math.max(1, ...items.flatMap((item) => [item.income, item.expense, item.advance, item.stock]));
    const axisMin = Math.min(0, ...items.map((item) => item.stock));
    const axisRange = axisMax - axisMin || 1;
    const xAt = (index) => padding.left + (graphWidth * index) / (items.length - 1);
    const yAt = (value) => padding.top + ((axisMax - value) / axisRange) * graphHeight;
    context.font = `${width < 480 ? 9 : 10}px sans-serif`;
    context.fillStyle = "#718078";
    context.strokeStyle = "#e6e3dc";
    context.lineWidth = 1;
    for (let step = 0; step <= 4; step += 1) {
      const y = padding.top + (graphHeight * step) / 4;
      const value = axisMax - (axisRange * step) / 4;
      context.beginPath(); context.moveTo(padding.left, y); context.lineTo(width - padding.right, y); context.stroke();
      context.fillText(value >= 10000 ? `${Math.round(value / 1000)}k` : Math.round(value).toLocaleString("zh-TW"), 2, y + 3);
    }
    if (axisMin < 0) {
      context.beginPath(); context.strokeStyle = "#9ba9a3"; context.lineWidth = 1.5; context.moveTo(padding.left, yAt(0)); context.lineTo(width - padding.right, yAt(0)); context.stroke();
    }
    const series = [
      { key: "income", color: "#2d7565" },
      { key: "expense", color: "#b85349" },
      { key: "advance", color: "#b77a2a" },
      { key: "stock", color: "#416f9e" }
    ];
    series.forEach(({ key, color }) => {
      context.strokeStyle = color; context.fillStyle = color; context.lineWidth = 2.5; context.lineJoin = "round"; context.lineCap = "round";
      context.beginPath();
      items.forEach((item, index) => { const x = xAt(index); const y = yAt(item[key]); index ? context.lineTo(x, y) : context.moveTo(x, y); });
      context.stroke();
      items.forEach((item, index) => { context.beginPath(); context.arc(xAt(index), yAt(item[key]), 3.5, 0, Math.PI * 2); context.fill(); context.strokeStyle = "#fffdf8"; context.lineWidth = 1.5; context.stroke(); });
    });
    labels.innerHTML = items.map((item) => `<span>${item.label}</span>`).join("");
    $("trendAccessibleData").innerHTML = items.map((item) => `<p>${item.label}：收入 ${money(item.income)}，支出 ${money(item.expense)}，代墊 ${money(item.advance)}，股票損益 ${money(item.stock)}</p>`).join("");
    const showPoint = (event) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const index = Math.max(0, Math.min(items.length - 1, Math.round(((x - padding.left) / graphWidth) * (items.length - 1))));
      const item = items[index];
      tooltip.innerHTML = `<strong>${item.label}</strong><span>收入 ${money(item.income)}</span><span>支出 ${money(item.expense)}</span><span>代墊 ${money(item.advance)}</span><span class="${item.stock < 0 ? "minus" : "plus"}">股票損益 ${money(item.stock)}</span>`;
      tooltip.hidden = false;
      const desiredLeft = xAt(index) - tooltip.offsetWidth / 2;
      tooltip.style.left = `${Math.max(4, Math.min(width - tooltip.offsetWidth - 4, desiredLeft))}px`;
      tooltip.style.top = "6px";
    };
    canvas.onpointermove = showPoint;
    canvas.onpointerdown = showPoint;
    canvas.onpointerleave = () => { tooltip.hidden = true; };
  }
  const categoryReportMode = { monthly: "expense", yearly: "expense" };
  const categoryReportColors = ["#ee7d4b", "#accc42", "#6dd2d7", "#ffb195", "#52b99e", "#de6977", "#7a82c0", "#d4a746", "#579bbb", "#94775f"];
  function reportCategory(t) {
    if (t.mainCategory) return t.mainCategory;
    const matches = categoryGroupsForType(t.type).filter((group) => group.items.includes(t.title));
    return matches.length === 1 ? matches[0].name : "未分類";
  }
  function categoryReportRows(scope) {
    const period = scope === "monthly" ? ($("monthlyReportMonth").value || currentMonth()) : ($("yearFilter").value || today().slice(0, 4));
    const types = categoryReportMode[scope] === "expense" ? ["expense"] : ["income", "receivable"];
    return { period, rows: transactions.filter((t) => t.date.startsWith(period) && types.includes(t.type)) };
  }
  function openCategoryReportDetail(scope, category, subcategory = null) {
    const { period, rows } = categoryReportRows(scope);
    const selected = rows.filter((t) => reportCategory(t) === category && (subcategory === null || (t.title || "未命名") === subcategory)).sort((a, b) => b.date.localeCompare(a.date));
    $("summaryDetailTitle").textContent = subcategory === null ? category + "子分類" : subcategory + "明細";
    $("summaryDetailPeriod").textContent = `${period} · ${selected.length} 筆`;
    $("summaryDetailTotal").textContent = money(selected.reduce((sum, t) => sum + transactionTwdAmount(t), 0));
    $("summaryDetailNote").textContent = subcategory === null ? "金額以台幣計算，點選子分類查看交易明細。" : `${category} ／ ${subcategory} · 點選交易可查看或修改。`;
    $("summaryDetailList").innerHTML = selected.map((t) => `<button type="button" class="summary-detail-row" data-detail-id="${escapeHtml(t.id)}"><span><strong>${escapeHtml(t.title)}</strong><small>${escapeHtml(t.date)} · ${escapeHtml(t.type === "receivable" ? (t.received ? accountName(t.receivedAccount) : "尚未收款") : accountName(t.account))}</small><small>${escapeHtml(t.note || "")}</small></span><b>${money(transactionTwdAmount(t))}</b></button>`).join("") || '<p>尚無交易紀錄</p>';
    if (subcategory === null) {
      const total = selected.reduce((sum, t) => sum + transactionTwdAmount(t), 0);
      const groups = new Map();
      selected.forEach((t) => {
        const name = t.title || "未命名";
        const group = groups.get(name) || { amount: 0, count: 0 };
        group.amount += transactionTwdAmount(t); group.count += 1; groups.set(name, group);
      });
      $("summaryDetailList").innerHTML = [...groups].sort((a,b) => b[1].amount-a[1].amount).map(([name, group]) => `<button type="button" class="summary-detail-row" data-report-subcategory="${escapeHtml(name)}" data-report-parent="${escapeHtml(category)}" data-report-scope="${scope}"><span><strong>${escapeHtml(categoryIcon(name))} ${escapeHtml(name)}</strong><small>${group.count} 筆 · ${total ? (group.amount / total * 100).toFixed(1) : "0"}%</small></span><b>${money(group.amount)} ›</b></button>`).join("") || '<p>尚無子分類紀錄</p>';
    } else {
      $("summaryDetailList").insertAdjacentHTML("afterbegin", `<button type="button" class="secondary-button report-detail-back" data-report-back="${escapeHtml(category)}" data-report-scope="${scope}">返回${escapeHtml(category)}子分類</button>`);
    }
    if (!$("summaryDetailDialog").open) $("summaryDetailDialog").showModal();
  }
  function renderCategoryReport(scope) {
    let panel = $(scope + "CategoryReport");
    if (!panel) {
      panel = document.createElement("article"); panel.id = scope + "CategoryReport"; panel.className = "report-panel category-report";
      document.querySelector(`#${scope}View .analysis-metrics`).after(panel);
      panel.addEventListener("click", (event) => {
        const mode = event.target.closest("[data-report-mode]");
        if (mode) { categoryReportMode[scope] = mode.dataset.reportMode; renderCategoryReport(scope); }
        const category = event.target.closest("[data-report-category]");
        if (category) openCategoryReportDetail(scope, category.dataset.reportCategory);
      });
    }
    const { period, rows } = categoryReportRows(scope);
    const totals = new Map();
    rows.forEach((t) => { const name = reportCategory(t); totals.set(name, (totals.get(name) || 0) + transactionTwdAmount(t)); });
    const groups = [...totals].map(([name, amount]) => ({ name, amount })).sort((a,b) => b.amount-a.amount);
    const total = groups.reduce((sum,g) => sum+g.amount,0);
    let offset = 0;
    const stops = groups.map((g,i) => { const start = offset; offset += total > 0 ? g.amount/total*100 : 0; return `${categoryReportColors[i%categoryReportColors.length]} ${start}% ${offset}%`; });
    const mode = categoryReportMode[scope];
    panel.innerHTML = `<h3>分類報表</h3><div class="category-report-tabs" aria-label="分類報表收支切換"><button type="button" data-report-mode="expense" aria-pressed="${mode === "expense"}">支出</button><button type="button" data-report-mode="income" aria-pressed="${mode === "income"}">收入</button></div><p class="category-report-period">${escapeHtml(period)}${mode === "income" ? " · 含應收款" : ""}</p><div class="category-donut" role="img" aria-label="${mode === "expense" ? "支出" : "收入"}分類占比，總計 ${money(total)}，各分類詳見下方" style="background:${total > 0 ? `conic-gradient(${stops.join(",")})` : "#e7e8e5"}"><div><span>總${mode === "expense" ? "支出" : "收入"}</span><strong>${money(total)}</strong></div></div><div class="category-report-list">${groups.length ? groups.map((g,i) => `<button type="button" data-report-category="${escapeHtml(g.name)}" class="category-report-row"><span class="category-color" style="background:${categoryReportColors[i%categoryReportColors.length]}"></span><span class="category-report-name">${escapeHtml(g.name)}<small>${total ? (g.amount/total*100).toFixed(1) : "0.0"}%</small></span><strong>${mode === "expense" ? "−" : "+"}${money(g.amount)}</strong><span aria-hidden="true">›</span></button>`).join("") : '<p class="report-empty">這個期間尚無紀錄</p>'}</div>`;
  }
  function renderMonthlyAnalysis() {
    renderCategoryReport("monthly");
    const month = $("monthlyReportMonth").value || currentMonth();
    const rows = transactions.filter((t) => t.date.startsWith(month));
    const totals = totalsForRows(rows);
    $("monthlyIncome").textContent = money(totals.income);
    $("monthlyExpense").textContent = money(totals.expense);
    $("monthlyStock").textContent = money(totals.stock);
    $("monthlyStock").className = totals.stock < 0 ? "minus" : totals.stock > 0 ? "plus" : "";
    $("monthlyBalance").textContent = money(totals.balance);
    $("monthlySavings").textContent = totals.income ? `${Math.round((totals.balance / totals.income) * 100)}%` : "—";
    $("monthlySavings").className = totals.income && totals.balance / totals.income < 0 ? "minus" : "";
    const [reportYear, reportMonth] = month.split("-").map(Number);
    const previousMonth = monthKey(new Date(reportYear, reportMonth - 2, 1));
    const previousTotals = totalsForRows(transactions.filter((t) => t.date.startsWith(previousMonth)));
    $("comparisonLabel").textContent = `與 ${Number(previousMonth.slice(5))} 月比較`;
    const comparisonItems = [
      { label: "收入", current: totals.income, previous: previousTotals.income, reverse: false },
      { label: "支出", current: totals.expense, previous: previousTotals.expense, reverse: true },
      { label: "股票損益", current: totals.stock, previous: previousTotals.stock, reverse: false },
      { label: "結餘", current: totals.balance, previous: previousTotals.balance, reverse: false }
    ];
    $("monthlyComparison").innerHTML = comparisonItems.map((item) => {
      const change = comparisonDelta(item.current, item.previous, item.reverse);
      return `<div class="comparison-item"><div><span>${item.label}</span><small>上月 ${money(item.previous)}</small></div><strong>${money(item.current)}</strong><b class="comparison-rate ${change.tone}"><em>${change.text}</em><small>${change.detail}</small></b></div>`;
    }).join("");

    const usageRate = totals.income ? Math.round((totals.expense / totals.income) * 100) : null;
    $("monthlyUsageRate").textContent = usageRate === null ? "—" : `${usageRate}%`;
    $("monthlyUsageBar").style.width = `${Math.min(usageRate || 0, 100)}%`;
    $("monthlyUsageBar").className = usageRate !== null && usageRate > 100 ? "over" : usageRate !== null && usageRate > 80 ? "warning" : "";
    $("monthlyUsageText").textContent = usageRate === null
      ? "本月尚未記錄收入，暫時無法計算使用率。"
      : usageRate <= 50 ? "支出控制良好，仍保留一半以上收入。"
        : usageRate <= 80 ? "支出尚在可控範圍，建議繼續保留緊急預備金。"
          : usageRate <= 100 ? "支出已接近收入，建議檢查非必要開銷。"
            : "支出已超過收入，建議優先降低支出或補足收入。";

    const openAdvances = rows.filter((t) => t.type === "advance" && !t.recovered).reduce((sum, t) => sum + transactionTwdAmount(t), 0);
    const openReceivables = rows.filter((t) => t.type === "receivable" && !t.received).reduce((sum, t) => sum + transactionTwdAmount(t), 0);
    const expenseByAccount = accounts.map((account) => ({ name: account.name, amount: rows.filter((t) => t.type === "expense" && t.account === account.id).reduce((sum, t) => sum + transactionTwdAmount(t), 0) }));
    const topExpense = expenseByAccount.reduce((best, item) => item.amount > best.amount ? item : best, { name: "", amount: 0 });
    const advice = [];
    if (!rows.length) advice.push("先記下這個月的收入與支出，累積資料後就能得到更準確的分析。");
    else if (!totals.income) advice.push("本月尚未記錄收入，建議先補登收入，才能掌握支出使用率。");
    else if (totals.balance < 0) advice.push(`本月支出比收入多 ${money(Math.abs(totals.balance))}，建議先減少非必要支出。`);
    else if (totals.balance / totals.income >= 0.2) advice.push(`本月儲蓄率達 ${Math.round((totals.balance / totals.income) * 100)}%，財務緩衝維持得不錯。`);
    else advice.push("本月仍有結餘，但儲蓄率低於 20%，可嘗試先保留固定比例再安排支出。");
    if (openAdvances) advice.push(`本月尚有 ${money(openAdvances)} 代墊未收回，記得向對方確認還款時間。`);
    if (openReceivables) advice.push(`本月尚有 ${money(openReceivables)} 應收款未收，建議安排追蹤日期。`);
    if (totals.stock < 0) advice.push(`本月股票虧損 ${money(Math.abs(totals.stock))}，建議檢視部位風險與投入比例。`);
    else if (totals.stock > 0) advice.push(`本月股票獲利 ${money(totals.stock)}，已計入本月結餘。`);
    if (topExpense.amount) advice.push(`本月支出最多的帳戶是「${topExpense.name}」，合計 ${money(topExpense.amount)}，可優先檢視其明細。`);
    if (advice.length < 2) advice.push("維持固定記帳習慣，月底比較實際支出與原先預期，會更容易找到可調整的項目。");
    $("financialAdvice").innerHTML = advice.slice(0, 3).map((text, index) => `<div class="advice-item"><span>${index + 1}</span><p>${escapeHtml(text)}</p></div>`).join("");

    const sixMonths = Array.from({ length: 6 }, (_, index) => {
      const key = monthKey(new Date(reportYear, reportMonth - 1 - (5 - index), 1));
      const monthRows = transactions.filter((t) => t.date.startsWith(key));
      return {
        label: `${Number(key.slice(5))}月`,
        ...totalsForRows(monthRows),
        advance: monthRows.filter((t) => t.type === "advance").reduce((sum, t) => sum + transactionTwdAmount(t), 0)
      };
    });
    renderSixMonthTrend(sixMonths);
    const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
    const daily = Array.from({ length: days }, (_, index) => {
      const key = `${month}-${String(index + 1).padStart(2, "0")}`;
      return { label: `${index + 1}日`, ...totalsForRows(rows.filter((t) => t.date === key)) };
    }).filter((item) => item.income || item.expense || item.stock);
    $("dailyChart").innerHTML = daily.length ? chartRows(daily) : `<div class="report-empty">這個月尚無收支資料</div>`;
    const categoryTotals = (types) => Object.values(rows.filter((t) => types.includes(t.type)).reduce((groups, t) => {
      const name = t.title?.trim() || "未分類";
      groups[name] ||= { name, amount: 0 };
      groups[name].amount += transactionTwdAmount(t);
      return groups;
    }, {}));
    $("monthlyIncomeCategories").innerHTML = categoryBreakdownRows(categoryTotals(["income", "receivable"]), "這個月尚無收入分類資料");
    $("monthlyExpenseCategories").innerHTML = categoryBreakdownRows(categoryTotals(["expense"]), "這個月尚無支出分類資料");
    $("monthlyExpenseBreakdown").innerHTML = breakdownRows(
      accounts.map((account) => ({ name: `${account.name}（${account.currency}）`, amount: rows.filter((t) => t.type === "expense" && t.account === account.id).reduce((sum, t) => sum + transactionTwdAmount(t), 0) })),
      "這個月尚無支出資料"
    );
    $("monthlyIncomeBreakdown").innerHTML = breakdownRows([
      { name: "已入帳收入", amount: rows.filter((t) => t.type === "income").reduce((sum, t) => sum + transactionTwdAmount(t), 0) },
      { name: "應收款收入", amount: rows.filter((t) => t.type === "receivable").reduce((sum, t) => sum + transactionTwdAmount(t), 0) }
    ], "這個月尚無收入資料");
  }
  function refreshYearOptions() {
    const years = [...new Set([today().slice(0, 4), ...transactions.map((t) => t.date.slice(0, 4))])].sort((a, b) => b.localeCompare(a));
    const previous = $("yearFilter").value;
    $("yearFilter").innerHTML = years.map((year) => `<option value="${year}">${year} 年</option>`).join("");
    if (years.includes(previous)) $("yearFilter").value = previous;
  }
  function renderYearlyTrend(items) {
    const canvas = $("yearlyTrendCanvas");
    const wrapper = $("yearlyTrend");
    const tooltip = $("yearlyTrendTooltip");
    const labels = $("yearlyTrendLabels");
    const width = Math.max(wrapper.clientWidth, 620);
    const height = 270;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    context.scale(ratio, ratio);
    const padding = { top: 18, right: 14, bottom: 12, left: 48 };
    const graphWidth = width - padding.left - padding.right;
    const graphHeight = height - padding.top - padding.bottom;
    const axisMax = Math.max(1, ...items.flatMap((item) => [item.income, item.expense, item.stock]));
    const axisMin = Math.min(0, ...items.map((item) => item.stock));
    const axisRange = axisMax - axisMin || 1;
    const xAt = (index) => padding.left + (graphWidth * index) / (items.length - 1);
    const yAt = (value) => padding.top + ((axisMax - value) / axisRange) * graphHeight;
    context.font = "10px sans-serif";
    context.fillStyle = "#718078";
    context.strokeStyle = "#e6e3dc";
    context.lineWidth = 1;
    for (let step = 0; step <= 4; step += 1) {
      const y = padding.top + (graphHeight * step) / 4;
      const value = axisMax - (axisRange * step) / 4;
      context.beginPath();
      context.moveTo(padding.left, y);
      context.lineTo(width - padding.right, y);
      context.stroke();
      context.fillText(value >= 10000 ? `${Math.round(value / 1000)}k` : Math.round(value).toLocaleString("zh-TW"), 2, y + 3);
    }
    if (axisMin < 0) {
      context.beginPath(); context.strokeStyle = "#9ba9a3"; context.lineWidth = 1.5; context.moveTo(padding.left, yAt(0)); context.lineTo(width - padding.right, yAt(0)); context.stroke();
    }
    [
      { key: "income", color: "#2d7565" },
      { key: "expense", color: "#b85349" },
      { key: "stock", color: "#416f9e" }
    ].forEach(({ key, color }) => {
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = 2.5;
      context.lineJoin = "round";
      context.lineCap = "round";
      context.beginPath();
      items.forEach((item, index) => {
        const x = xAt(index);
        const y = yAt(item[key]);
        index ? context.lineTo(x, y) : context.moveTo(x, y);
      });
      context.stroke();
      items.forEach((item, index) => {
        context.beginPath();
        context.arc(xAt(index), yAt(item[key]), 3.5, 0, Math.PI * 2);
        context.fill();
        context.strokeStyle = "#fffdf8";
        context.lineWidth = 1.5;
        context.stroke();
      });
    });
    labels.innerHTML = items.map((item, index) => `<span style="left:${xAt(index)}px">${item.label}</span>`).join("");
    $("yearlyMonthCards").innerHTML = items.map((item, index) => `<button type="button" class="yearly-month-card" data-yearly-month-index="${index}"><strong>${item.label}</strong><span class="plus">收入 ${money(item.income)}</span><span class="minus">支出 ${money(item.expense)}</span><span class="${item.stock < 0 ? "minus" : "stock-value"}">股票 ${money(item.stock)}</span><small class="${item.balance < 0 ? "minus" : "plus"}">結餘 ${money(item.balance)}</small></button>`).join("");
    $("yearlyTrendAccessibleData").innerHTML = items.map((item) => `<p>${item.label}：收入 ${money(item.income)}，支出 ${money(item.expense)}，股票損益 ${money(item.stock)}</p>`).join("");
    const showPoint = (event) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const index = Math.max(0, Math.min(items.length - 1, Math.round(((x - padding.left) / graphWidth) * (items.length - 1))));
      const item = items[index];
      tooltip.innerHTML = `<strong>${item.label}</strong><span>收入 ${money(item.income)}</span><span>支出 ${money(item.expense)}</span><span class="${item.stock < 0 ? "minus" : "plus"}">股票損益 ${money(item.stock)}</span><span>結餘 ${money(item.balance)}</span>`;
      tooltip.hidden = false;
      const desiredLeft = xAt(index) - tooltip.offsetWidth / 2;
      tooltip.style.left = `${Math.max(4, Math.min(width - tooltip.offsetWidth - 4, desiredLeft))}px`;
      tooltip.style.top = "6px";
    };
    canvas.onpointermove = showPoint;
    canvas.onpointerdown = showPoint;
    canvas.onpointerleave = () => { tooltip.hidden = true; };
  }
  function renderYearlyAnalysis() {
    renderCategoryReport("yearly");
    const year = $("yearFilter").value || today().slice(0, 4);
    const rows = transactions.filter((t) => t.date.startsWith(year));
    const totals = totalsForRows(rows);
    $("yearlyIncome").textContent = money(totals.income);
    $("yearlyExpense").textContent = money(totals.expense);
    $("yearlyStock").textContent = money(totals.stock);
    $("yearlyStock").className = totals.stock < 0 ? "minus" : totals.stock > 0 ? "plus" : "";
    $("yearlyBalance").textContent = money(totals.balance);
    const savingsRate = totals.income ? (totals.balance / totals.income) * 100 : null;
    $("yearlySavingsRate").textContent = savingsRate === null ? "—" : `${Math.round(savingsRate)}%`;
    $("yearlySavingsRate").className = savingsRate !== null && savingsRate < 0 ? "minus" : savingsRate !== null && savingsRate >= 20 ? "plus" : "";
    const monthly = Array.from({ length: 12 }, (_, index) => {
      const key = `${year}-${String(index + 1).padStart(2, "0")}`;
      return { label: `${index + 1}月`, ...totalsForRows(rows.filter((t) => t.date.startsWith(key))) };
    });
    renderYearlyTrend(monthly);
    const highestExpense = monthly.reduce((best, item) => (item.expense > best.expense ? item : best), monthly[0]);
    const highestIncome = monthly.reduce((best, item) => (item.income > best.income ? item : best), monthly[0]);
    const averageExpense = Math.round(totals.expense / 12);
    $("yearlyInsights").innerHTML = `<div class="insight-item"><span>最高支出月份</span><strong>${highestExpense.label} · ${money(highestExpense.expense)}</strong></div><div class="insight-item"><span>最高收入月份</span><strong>${highestIncome.label} · ${money(highestIncome.income)}</strong></div><div class="insight-item"><span>平均月支出</span><strong>${money(averageExpense)}</strong></div><div class="insight-item"><span>年度儲蓄率</span><strong class="${savingsRate !== null && savingsRate < 0 ? "minus" : savingsRate !== null && savingsRate >= 20 ? "plus" : ""}">${savingsRate === null ? "—" : `${Math.round(savingsRate)}%`}</strong></div>`;

    const advice = [];
    if (!rows.length) {
      advice.push("今年尚未有記帳資料，先持續記錄收入與支出，就能建立完整的年度趨勢。");
    } else if (!totals.income) {
      advice.push("今年尚未記錄收入，建議補登收入資料，才能正確計算年度儲蓄率。");
    } else if (savingsRate < 0) {
      advice.push(`今年支出與損益已超過收入 ${money(Math.abs(totals.balance))}，建議先檢視固定支出與較大的非必要開銷。`);
    } else if (savingsRate < 10) {
      advice.push(`年度儲蓄率約 ${Math.round(savingsRate)}%，可嘗試每月先保留收入的 10%～20% 再安排支出。`);
    } else if (savingsRate < 20) {
      advice.push(`年度儲蓄率約 ${Math.round(savingsRate)}%，已有穩定結餘，可逐步朝 20% 的儲蓄目標前進。`);
    } else {
      advice.push(`年度儲蓄率達 ${Math.round(savingsRate)}%，整體財務緩衝良好，建議持續維持固定儲蓄習慣。`);
    }
    if (highestExpense.expense > averageExpense * 1.4 && highestExpense.expense > 0) {
      advice.push(`${highestExpense.label}支出明顯高於每月平均，建議回頭檢查該月是否有一次性或可減少的費用。`);
    } else if (totals.expense > 0) {
      advice.push(`全年平均每月支出為 ${money(averageExpense)}，可將此金額作為明年的月預算參考。`);
    }
    if (totals.stock < 0) advice.push(`全年股票淨虧損 ${money(Math.abs(totals.stock))}，建議重新檢視風險承受度與資產配置。`);
    else if (totals.stock > 0) advice.push(`全年股票淨獲利 ${money(totals.stock)}，已納入年度結餘與儲蓄率。`);
    const firstHalfExpense = monthly.slice(0, 6).reduce((sum, item) => sum + item.expense, 0);
    const secondHalfExpense = monthly.slice(6).reduce((sum, item) => sum + item.expense, 0);
    if (firstHalfExpense && secondHalfExpense > firstHalfExpense * 1.1) {
      advice.push("下半年支出比上半年增加超過 10%，建議確認是否出現新的固定支出。");
    } else if (firstHalfExpense && secondHalfExpense < firstHalfExpense * 0.9) {
      advice.push("下半年支出比上半年減少超過 10%，支出控制有明顯改善。");
    } else if (rows.length) {
      advice.push("上下半年支出大致穩定，可繼續追蹤高支出月份並預留一次性費用。");
    }
    $("yearlyAdvice").innerHTML = advice.slice(0, 3).map((text, index) => `<div class="advice-item"><span>${index + 1}</span><p>${escapeHtml(text)}</p></div>`).join("");
  }
  function switchView(view) {
    document.querySelectorAll(".app-view").forEach((section) => {
      const active = section.dataset.view === view;
      section.hidden = !active;
      section.classList.toggle("active", active);
    });
    document.querySelectorAll(".bottom-nav-button").forEach((button) => {
      const active = button.dataset.viewTarget === view;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    if (view === "calendar") renderCalendar();
    if (view === "monthly") renderMonthlyAnalysis();
    if (view === "yearly") renderYearlyAnalysis();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function renderAll() {
    refreshAccountSelects();
    renderAccountOverview();
    renderTransactions();
    refreshYearOptions();
    renderCalendar();
    renderMonthlyAnalysis();
    renderYearlyAnalysis();
    renderCustomTitles();
  }
  function renderInitialApp() {
    refreshAccountSelects();
    renderAccountOverview();
    renderTransactions();
    renderCustomTitles();
    const renderBackgroundViews = () => {
      refreshYearOptions();
      renderCalendar();
      renderMonthlyAnalysis();
      renderYearlyAnalysis();
    };
    if ("requestIdleCallback" in window) window.requestIdleCallback(renderBackgroundViews, { timeout: 800 });
    else setTimeout(renderBackgroundViews, 0);
  }

  function openTransactionForm(id) {
    els.form.reset();
    delete $("title").dataset.mainCategory;
    delete $("title").dataset.categoryTitle;
    delete $("title").dataset.categoryType;
    renderTemplates();
    closeCategoryPicker();
    selectedMainCategory = "";
    calculatorExpression = "";
    calculatorJustEvaluated = false;
    closeCalculator();
    renderCalculator();
    refreshAccountSelects();
    $("transactionId").value = "";
    $("date").value = today();
    $("dueDate").value = today();
    $("account").value = accounts[0]?.id || "";
    $("fromAccount").value = accounts[0]?.id || "";
    $("toAccount").value = accounts[1]?.id || accounts[0]?.id || "";
    $("toAmount").value = "";
    $("stockCurrency").value = "TWD";
    $("stockExchangeRate").value = "1";
    els.form.elements.stockDirection.value = "profit";
    $("stockRate").textContent = "0.00%";
    $("stockRate").classList.remove("loss");
    $("dialogTitle").textContent = "新增交易";
    $("saveAndContinueButton").hidden = false;
    if (id) {
      const t = transactions.find((row) => row.id === id);
      if (!t) return;
      $("transactionId").value = t.id;
      $("title").value = t.type === "transfer" || t.type === "stock" ? "" : t.title;
      $("amount").value = t.amount;
      $("date").value = t.date;
      $("account").value = t.account || accounts[0]?.id || "";
      $("fromAccount").value = t.fromAccount || accounts[0]?.id || "";
      $("toAccount").value = t.toAccount || accounts[1]?.id || accounts[0]?.id || "";
      $("toAmount").value = t.toAmount || t.amount || "";
      $("person").value = t.person || "";
      $("customer").value = t.customer || "";
      $("dueDate").value = t.dueDate || "";
      $("stockName").value = t.stockName || (t.type === "stock" ? t.title : "");
      const legacyStockCurrency = getAccount(t.account)?.currency || "TWD";
      $("stockCurrency").value = t.stockCurrency || legacyStockCurrency;
      $("stockExchangeRate").value = t.stockExchangeRate || (legacyStockCurrency === "TWD" ? 1 : accountRate(getAccount(t.account)));
      $("stockPrincipal").value = t.stockOriginalPrincipal || t.stockPrincipal || "";
      $("stockProfit").value = t.type === "stock" ? Math.abs(Number(t.stockOriginalProfit || t.amount || 0)) : "";
      if (t.type === "stock") els.form.elements.stockDirection.value = Number(t.amount) < 0 ? "loss" : "profit";
      $("note").value = t.note || "";
      els.form.elements.type.value = t.type;
      $("dialogTitle").textContent = "編輯交易";
      $("saveAndContinueButton").hidden = true;
    }
    toggleTransactionFields();
    updateStockCurrencyRate(false);
    if (!id && els.form.elements.type.value === "transfer") updateTransferAmount();
    updateStockRate();
    els.dialog.showModal();
    setTimeout(
      () => (els.form.elements.type.value === "transfer" ? $("amount") : els.form.elements.type.value === "stock" ? $("stockName") : $("title")).focus(),
      50
    );
  }
  function closeTransactionForm() {
    closeCalculator();
    closeCategoryPicker();
    els.dialog.close();
  }
  function toggleTransactionFields() {
    const type = els.form.elements.type.value;
    closeCategoryPicker();
    selectedMainCategory = "";
    const isAdvance = type === "advance";
    const isTransfer = type === "transfer";
    const isReceivable = type === "receivable";
    const isStock = type === "stock";
    $("personField").hidden = !isAdvance;
    $("person").required = isAdvance;
    $("titleField").hidden = isTransfer || isStock;
    $("title").required = !isTransfer && !isStock;
    $("amountField").hidden = isStock;
    $("amount").required = !isStock;
    $("accountField").hidden = isTransfer || isReceivable;
    $("account").required = !isTransfer && !isReceivable;
    $("transferFields").hidden = !isTransfer;
    $("fromAccount").required = isTransfer;
    $("toAccount").required = isTransfer;
    $("toAmount").required = isTransfer;
    $("receivableFields").hidden = !isReceivable;
    $("customer").required = isReceivable;
    $("dueDate").required = isReceivable;
    $("stockFields").hidden = !isStock;
    if (isStock) closeCalculator();
    $("accountFieldLabel").textContent = isStock ? "本金＋損益入帳帳戶" : "帳戶";
    $("stockName").required = isStock;
    $("stockPrincipal").required = isStock;
    $("stockProfit").required = isStock;
    $("stockExchangeRate").required = isStock && $("stockCurrency").value !== "TWD";
    updateStockRate();
    refreshCommonTitles();
    updateTransactionCurrencyLabels();
  }
  function updateTransactionCurrencyLabels() {
    syncAccountPickerButtons();
    const type = els.form.elements.type.value;
    const currency = type === "receivable" ? "TWD" : type === "transfer" ? (getAccount($("fromAccount").value)?.currency || "TWD") : (getAccount($("account").value)?.currency || "TWD");
    const toCurrency = getAccount($("toAccount").value)?.currency || "TWD";
    $("amountLabel").textContent = type === "transfer" ? `轉出金額（${currency}）` : `金額（${currency}）`;
    const stockCurrency = $("stockCurrency").value || "TWD";
    $("stockPrincipalLabel").textContent = `投入本金（${stockCurrency}）`;
    $("stockProfitLabel").textContent = `獲利／虧損金額（${stockCurrency}）`;
    $("toAmountLabel").textContent = `轉入金額（${toCurrency}）`;
  }
  function updateTransferAmount() {
    if (els.form.elements.type.value !== "transfer") return;
    const from = getAccount($("fromAccount").value);
    const to = getAccount($("toAccount").value);
    const amount = moneyInputValue($("amount").value);
    if (!from || !to || amount <= 0) return;
    const converted = amount * accountRate(from) / accountRate(to);
    $("toAmount").value = converted.toFixed(to.currency === "JPY" || to.currency === "KRW" ? 0 : 2);
  }

  els.accountForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = $("accountId").value;
    const oldAccount = id ? accounts.find((item) => item.id === id) : null;
    const currency = $("accountCurrency").value;
    const rateMode = currency === "TWD" ? "auto" : $("rateMode").value;
    const exchangeRate = currency === "TWD" ? 1 : Number($("exchangeRate").value || 0);
    if (exchangeRate <= 0) {
      notify("請輸入正確的換算匯率");
      return;
    }
    const account = {
      id: id || newId("acct-"),
      type: $("accountType").value,
      name: $("accountName").value.trim(),
      initialBalance: Number($("initialBalance").value || 0),
      currency,
      exchangeRate,
      rateMode,
      includeInNetWorth: $("includeInNetWorth").checked,
      rateUpdatedAt: rateMode === "auto" ? (loadRateCache()?.updatedAt || oldAccount?.rateUpdatedAt || "") : new Date().toISOString()
    };
    if (id) accounts = accounts.map((item) => (item.id === id ? account : item));
    else accounts.push(account);
    saveAccounts();
    renderAll();
    renderAccountList();
    resetAccountForm();
    notify(id ? "帳戶已更新" : "帳戶已新增");
  });
  els.accountList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-account-action]");
    if (!button) return;
    const { accountAction, id, type } = button.dataset;
    if (accountAction === "detail") openAccountDetail(id);
    if (accountAction === "edit") editAccount(id);
    if (accountAction === "delete") deleteAccount(id);
    if (accountAction === "category-up") moveAccountCategory(type, -1);
    if (accountAction === "category-down") moveAccountCategory(type, 1);
    if (accountAction === "account-up") moveAccountWithinCategory(id, -1);
    if (accountAction === "account-down") moveAccountWithinCategory(id, 1);
  });
  els.accountOverview.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-account-action]");
    if (!button) return;
    if (button.dataset.accountAction === "detail") openAccountDetail(button.dataset.id);
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = $("transactionId").value;
    const type = els.form.elements.type.value;
    const continueAdding = !id && event.submitter?.value === "continue";
    if (type === "transfer" && accounts.length < 2) {
      notify("請先建立至少兩個帳戶");
      return;
    }
    if (type === "transfer" && $("fromAccount").value === $("toAccount").value) {
      notify("轉出與轉入帳戶不能相同");
      return;
    }
    if (type === "stock" && moneyInputValue($("stockPrincipal").value) <= 0) {
      notify("股票本金必須大於 0");
      return;
    }
    if (type === "stock" && stockConversionValues().exchangeRate <= 0) {
      notify("請輸入正確的股票換算匯率");
      $("stockExchangeRate").focus();
      return;
    }
    const enteredAmount = moneyInputValue($("amount").value);
    const enteredToAmount = moneyInputValue($("toAmount").value);
    if (type !== "stock" && enteredAmount <= 0) {
      notify("請輸入大於 0 的金額");
      $("amount").focus();
      return;
    }
    if (type === "transfer" && enteredToAmount <= 0) {
      notify("請輸入大於 0 的轉入金額");
      $("toAmount").focus();
      return;
    }
    const old = id ? transactions.find((t) => t.id === id) : null;
    const convertedStock = type === "stock" ? stockConversionValues() : null;
    const item = {
      id: id || newId(),
      type,
      title: type === "transfer" ? "帳戶轉帳" : type === "stock" ? $("stockName").value.trim() : $("title").value.trim(),
      mainCategory: $("title").dataset.categoryTitle === $("title").value && $("title").dataset.categoryType === type ? $("title").dataset.mainCategory : (old?.type === type && old?.title === $("title").value.trim() ? old.mainCategory || "" : ""),
      amount: type === "stock" ? convertedStock.accountProfit : enteredAmount,
      date: $("date").value,
      account: type === "receivable" ? "" : $("account").value,
      fromAccount: type === "transfer" ? $("fromAccount").value : "",
      toAccount: type === "transfer" ? $("toAccount").value : "",
      toAmount: type === "transfer" ? enteredToAmount : 0,
      person: type === "advance" ? $("person").value.trim() : "",
      customer: type === "receivable" ? $("customer").value.trim() : "",
      dueDate: type === "receivable" ? $("dueDate").value : "",
      stockName: type === "stock" ? $("stockName").value.trim() : "",
      stockPrincipal: type === "stock" ? convertedStock.accountPrincipal : 0,
      profitRate: type === "stock" ? stockRate($("stockPrincipal").value, signedStockProfit()) : 0,
      stockCurrency: type === "stock" ? convertedStock.currency : "",
      stockExchangeRate: type === "stock" ? convertedStock.exchangeRate : 0,
      stockOriginalPrincipal: type === "stock" ? convertedStock.originalPrincipal : 0,
      stockOriginalProfit: type === "stock" ? convertedStock.originalProfit : 0,
      note: $("note").value.trim(),
      createdAt: old?.createdAt || new Date().toISOString()
    };
    if (old?.recovered && type === "advance") {
      Object.assign(item, {
        recovered: true,
        recoveredDate: old.recoveredDate,
        recoveredAccount: old.recoveredAccount || old.account,
        recoveredAmount: Number(old.recoveredAmount || (toTwd(old.amount, old.account) / accountRate(getAccount(old.recoveredAccount || old.account))))
      });
    }
    if (old?.received && type === "receivable") {
      Object.assign(item, {
        received: true,
        receivedDate: old.receivedDate,
        receivedAccount: old.receivedAccount,
        receivedAmount: Number(old.receivedAmount || (Number(old.amount || 0) / accountRate(getAccount(old.receivedAccount))))
      });
    }
    if (id) {
      transactions = transactions.map((t) => (t.id === id ? item : t));
      notify("交易已更新");
    } else {
      transactions.push(item);
      notify(type === "transfer" ? "轉帳已新增" : type === "stock" ? "股票損益已新增" : "交易已新增");
    }
    saveTransactions();
    if (continueAdding) {
      renderAll();
      $("transactionId").value = "";
      $("title").value = "";
      $("commonTitle").value = "";
      updateCategoryPickerButton("");
      $("amount").value = "";
      $("toAmount").value = "";
      $("person").value = "";
      $("customer").value = "";
      $("stockName").value = "";
      $("stockPrincipal").value = "";
      $("stockProfit").value = "";
      els.form.elements.stockDirection.value = "profit";
      $("note").value = "";
      if (type === "receivable") $("dueDate").value = $("date").value;
      $("dialogTitle").textContent = "繼續新增交易";
      toggleTransactionFields();
      notify("已儲存，可以繼續新增下一筆");
      setTimeout(
        () => (type === "transfer" ? $("amount") : type === "stock" ? $("stockName") : $("title")).focus(),
        50
      );
    } else {
      closeTransactionForm();
      renderAll();
    }
  });

  els.list.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === "edit") openTransactionForm(id);
    if (action === "delete") {
      pendingDeleteId = id;
      els.confirm.showModal();
    }
    if (action === "recover") {
      refreshAccountSelects();
      $("recoveryId").value = id;
      $("recoveredDate").value = today();
      $("recoveredAccount").value =
        accounts.find((account) => account.type === "cash")?.id || accounts[0]?.id || "";
      els.recovery.showModal();
    }
    if (action === "receive") {
      refreshAccountSelects();
      $("receivableId").value = id;
      $("receivedDate").value = today();
      $("receivedAccount").value =
        accounts.find((account) => account.type === "cash")?.id || accounts[0]?.id || "";
      els.receivable.showModal();
    }
    if (action === "undo-recover") {
      if (!window.confirm("確定要取消這筆代墊的已收回狀態嗎？收回帳戶的金額也會同步還原。")) return;
      transactions = transactions.map((t) => t.id === id
        ? { ...t, recovered: false, recoveredDate: "", recoveredAccount: "", recoveredAmount: 0 }
        : t);
      saveTransactions();
      renderAll();
      notify("已恢復為代墊未收回");
    }
    if (action === "undo-receive") {
      if (!window.confirm("確定要取消這筆應收款的已收款狀態嗎？收款帳戶的金額也會同步還原。")) return;
      transactions = transactions.map((t) => t.id === id
        ? { ...t, received: false, receivedDate: "", receivedAccount: "", receivedAmount: 0 }
        : t);
      saveTransactions();
      renderAll();
      notify("已恢復為應收款未收款");
    }
  });
  els.confirm.addEventListener("close", () => {
    if (els.confirm.returnValue === "confirm" && pendingDeleteId) {
      transactions = transactions.filter((t) => t.id !== pendingDeleteId);
      saveTransactions();
      renderAll();
      notify("交易已刪除");
    }
    pendingDeleteId = null;
  });
  els.recoveryForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = $("recoveryId").value;
    const date = $("recoveredDate").value;
    const recoveredAccount = $("recoveredAccount").value;
    if (!id || !date || !recoveredAccount) return;
    transactions = transactions.map((t) =>
      t.id === id
        ? { ...t, recovered: true, recoveredDate: date, recoveredAccount, recoveredAmount: toTwd(t.amount, t.account) / accountRate(getAccount(recoveredAccount)) }
        : t
    );
    saveTransactions();
    els.recovery.close();
    renderAll();
    notify("已標記為收回");
  });
  els.receivableForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const id = $("receivableId").value;
    const receivedDate = $("receivedDate").value;
    const receivedAccount = $("receivedAccount").value;
    if (!id || !receivedDate || !receivedAccount) return;
    transactions = transactions.map((t) =>
      t.id === id ? { ...t, received: true, receivedDate, receivedAccount, receivedAmount: Number(t.amount || 0) / accountRate(getAccount(receivedAccount)) } : t
    );
    saveTransactions();
    els.receivable.close();
    renderAll();
    notify("應收款已入帳");
  });

  $("accountButton").addEventListener("click", openAccountManager);
  $("manageAccountsButton").addEventListener("click", openAccountManager);
  $("closeAccountDialog").addEventListener("click", closeAccountManager);
  $("exitAccountManagerButton").addEventListener("click", closeAccountManager);
  $("editAccountOrderButton").addEventListener("click", () => setAccountReorderMode(!accountReorderMode));
  els.accountList.addEventListener("pointerdown", startAccountDrag);
  window.addEventListener("pointermove", moveAccountDrag, { passive: false });
  window.addEventListener("pointerup", endAccountDrag);
  window.addEventListener("pointercancel", endAccountDrag);
  els.accountList.addEventListener("keydown", (event) => {
    const handle = event.target.closest("[data-drag-account-id]");
    if (!handle || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    moveAccountWithinCategory(handle.dataset.dragAccountId, event.key === "ArrowUp" ? -1 : 1);
    requestAnimationFrame(() => els.accountList.querySelector(`[data-drag-account-id="${handle.dataset.dragAccountId}"]`)?.focus());
  });
  $("closeAccountDetail").addEventListener("click", () => els.accountDetailDialog.close());
  $("resetAccountForm").addEventListener("click", resetAccountForm);
  $("refreshRatesButton").addEventListener("click", () => refreshExchangeRates(true));
  $("accountCurrency").addEventListener("change", updateAccountCurrencyFields);
  $("rateMode").addEventListener("change", updateAccountCurrencyFields);
  $("exchangeRate").addEventListener("input", updateAccountCurrencyFields);
  $("cancelRecovery").addEventListener("click", () => els.recovery.close());
  $("cancelReceivable").addEventListener("click", () => els.receivable.close());
  document
    .querySelectorAll('input[name="type"]')
    .forEach((el) => el.addEventListener("change", toggleTransactionFields));
  $("categoryPickerButton").addEventListener("click", openCategoryPicker);
  $("categoryAddKind").addEventListener("change", updateCategoryAddLabel);
  $("categoryAddForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("categoryAddName").value.trim();
    const type = els.form.elements.type.value;
    const isMain = $("categoryAddKind").value === "main";
    const parent = selectedMainCategory;
    const groups = categoryGroupsForType(type);
    const status = $("categoryAddStatus");
    if (!name) { status.textContent = "請輸入分類名稱"; return; }
    if (isMain ? groups.some((group) => group.name === name) : groups.find((group) => group.name === parent)?.items.includes(name)) { status.textContent = "這個分類名稱已經存在"; return; }
    if (!isMain && !parent) { status.textContent = "請先選擇左側的主分類"; return; }
    const next = normalizeCategories(customCategories);
    let target = next[type].find((group) => group.name === (isMain ? name : parent));
    if (!target) {
      if (next[type].length >= 100) { status.textContent = "自訂主分類已達 100 個上限"; return; }
      target = { name: isMain ? name : parent, items: [] }; next[type].push(target);
    }
    if (!isMain) {
      if (target.items.length >= 100) { status.textContent = "此主分類的自訂子分類已達 100 個上限"; return; }
      target.items.push(name);
    }
    $("categoryAddButton").disabled = true;
    try {
      if (LOCAL_MODE) localStorage.setItem(CATEGORY_KEY, JSON.stringify(next));
      else await api("/api/categories", { method: "PUT", body: JSON.stringify({ categories: next }) });
      customCategories = next;
      selectedMainCategory = isMain ? name : parent;
      $("categoryAddName").value = "";
      if (isMain) $("categoryAddKind").value = "sub";
      refreshCommonTitles(); renderCategoryPicker();
      status.textContent = isMain ? `已新增「${name}」，可以接著新增子分類。` : `已新增「${parent}／${name}」。`;
    } catch (error) { status.textContent = error.message || "儲存失敗，請重試"; }
    finally { $("categoryAddButton").disabled = false; }
  });
  $("saveTemplateButton").addEventListener("click", async () => {
    const name = $("templateName").value.trim();
    if (!name) { notify("請先輸入範本名稱"); $("templateName").focus(); return; }
    if (transactionTemplates.length >= 100) { notify("最多可保存 100 個範本"); return; }
    if (transactionTemplates.some((item) => item.name === name)) { notify("已有同名範本，請使用另一個名稱"); return; }
    const type = els.form.elements.type.value;
    if (type !== "transfer" && !(type === "stock" ? $("stockName").value.trim() : $("title").value.trim())) { notify("請先填寫項目或股票名稱"); return; }
    const item = { id: crypto.randomUUID(), name, type, direction: els.form.elements.stockDirection.value, fields: Object.fromEntries(templateFields.map((id) => [id, $(id).value])) };
    $("saveTemplateButton").disabled = true;
    try { await persistTemplates([...transactionTemplates, item]); $("templateName").value = ""; notify("範本已儲存"); }
    catch (error) { notify(error.message || "範本儲存失敗，請重試"); }
    finally { $("saveTemplateButton").disabled = false; }
  });
  $("templateList").addEventListener("click", async (event) => {
    const use = event.target.closest("[data-template-use]");
    const remove = event.target.closest("[data-template-delete]");
    if (use) {
      const item = transactionTemplates.find((entry) => entry.id === use.dataset.templateUse);
      if (!item) return;
      if ($("transactionId").value && !window.confirm("套用範本會取代目前編輯內容，確定繼續？")) return;
      els.form.elements.type.value = item.type;
      templateFields.forEach((id) => { $(id).value = item.fields[id] || ""; });
      els.form.elements.stockDirection.value = item.direction || "profit";
      $("date").value = today(); $("dueDate").value = today();
      toggleTransactionFields();
      $("templatePanel").open = false;
      closeCalculator();
      notify("已套用範本，請確認帳戶、金額與日期後儲存");
    }
    if (remove && window.confirm("確定刪除這個範本？已記帳的交易不受影響。")) {
      remove.disabled = true;
      try { await persistTemplates(transactionTemplates.filter((item) => item.id !== remove.dataset.templateDelete)); notify("範本已刪除"); }
      catch (error) { remove.disabled = false; notify(error.message || "刪除失敗，請重試"); }
    }
  });
  $("closeCategoryPicker").addEventListener("click", closeCategoryPicker);
  $("mainCategoryList").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-main-category]");
    if (!button) return;
    selectedMainCategory = button.dataset.mainCategory;
    renderCategoryPicker();
  });
  $("subCategoryList").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-sub-category]");
    if (!button) return;
    $("title").value = button.dataset.subCategory;
    $("title").dataset.mainCategory = selectedMainCategory;
    $("title").dataset.categoryTitle = button.dataset.subCategory;
    $("title").dataset.categoryType = els.form.elements.type.value;
    $("commonTitle").value = button.dataset.subCategory;
    updateCategoryPickerButton(button.dataset.subCategory);
    closeCategoryPicker();
    $("title").focus();
  });
  $("categoryPickerOverlay").addEventListener("click", (event) => {
    if (event.target === $("categoryPickerOverlay")) closeCategoryPicker();
  });
  els.dialog.addEventListener("cancel", (event) => {
    if (!$("categoryPickerOverlay").hidden) {
      event.preventDefault();
      closeCategoryPicker();
    }
  });
  $("title").addEventListener("input", () => updateCategoryPickerButton());
  $("commonTitle").addEventListener("change", () => {
    if ($("commonTitle").value) {
      $("title").value = $("commonTitle").value;
      $("title").focus();
    }
  });
  $("customTitleForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const type = $("customTitleType").value;
    const name = $("customTitleName").value.trim();
    if (!name || !customTitles[type]) return;
    const allNames = [...(commonTitles[type] || []), ...customTitles[type]];
    if (allNames.some((item) => item.toLocaleLowerCase("zh-TW") === name.toLocaleLowerCase("zh-TW"))) {
      notify("這個項目名稱已經存在");
      return;
    }
    customTitles[type] = [...customTitles[type], name];
    saveCustomTitles();
    $("customTitleName").value = "";
    renderCustomTitles();
    refreshCommonTitles();
    notify("自訂項目已新增");
  });
  $("customTitleList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-custom-title-type]");
    if (!button) return;
    const type = button.dataset.customTitleType;
    customTitles[type] = (customTitles[type] || []).filter((name) => name !== button.dataset.customTitleName);
    saveCustomTitles();
    renderCustomTitles();
    refreshCommonTitles();
    notify("自訂項目已刪除");
  });
  ["stockPrincipal", "stockProfit", "stockExchangeRate"].forEach((id) => $(id).addEventListener("input", updateStockRate));
  $("stockCurrency").addEventListener("change", () => {
    updateStockCurrencyRate(true);
    updateTransactionCurrencyLabels();
  });
  ["amount", "fromAccount", "toAccount"].forEach((id) => $(id).addEventListener(id === "amount" ? "input" : "change", () => { updateTransactionCurrencyLabels(); updateTransferAmount(); }));
  $("calculatorToggle").addEventListener("click", () => {
    const opening = $("calculatorPanel").hidden;
    if (opening) openCalculator();
    else closeCalculator();
  });
  $("amount").addEventListener("focus", openCalculator);
  $("calculatorKeys").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-calc]");
    if (!button) return;
    const action = button.dataset.calc;
    if (action === "clear") calculatorExpression = "";
    else if (action === "backspace") calculatorExpression = calculatorExpression.slice(0, -1);
    else if (action === "operator") {
      if (!calculatorExpression) return;
      calculatorJustEvaluated = false;
      calculatorExpression = /[+−×÷]$/.test(calculatorExpression)
        ? `${calculatorExpression.slice(0, -1)}${button.value}`
        : `${calculatorExpression}${button.value}`;
    } else if (action === "decimal") {
      if (calculatorJustEvaluated) calculatorExpression = "";
      calculatorJustEvaluated = false;
      const currentNumber = calculatorExpression.split(/[+−×÷]/).pop();
      if (!currentNumber.includes(".")) calculatorExpression += currentNumber ? "." : "0.";
    } else if (action === "digit") {
      if (calculatorJustEvaluated) calculatorExpression = "";
      calculatorJustEvaluated = false;
      calculatorExpression += button.value;
    }
    else if (action === "equals") {
      const result = calculatorResult(calculatorExpression);
      if (result === null) {
        notify("算式不正確，請重新輸入");
        return;
      }
      calculatorExpression = String(Math.round((result + Number.EPSILON) * 1000000) / 1000000);
      calculatorJustEvaluated = true;
      $("amount").value = calculatorExpression;
      $("amount").dispatchEvent(new Event("input", { bubbles: true }));
      closeCalculator();
    }
    if (action === "clear" || action === "backspace") calculatorJustEvaluated = false;
    renderCalculator();
  });
  $("account").addEventListener("change", () => { updateTransactionCurrencyLabels(); updateStockRate(); });
  document.querySelectorAll('input[name="stockDirection"]').forEach((el) => el.addEventListener("change", updateStockRate));
  $("loginModeButton").addEventListener("click", () => setAuthMode("login"));
  $("registerModeButton").addEventListener("click", () => setAuthMode("register"));
  $("passwordToggle").addEventListener("click", () => {
    const passwordInput = $("authPassword");
    const willShowPassword = passwordInput.type === "password";
    passwordInput.type = willShowPassword ? "text" : "password";
    $("passwordToggle").setAttribute("aria-label", willShowPassword ? "隱藏密碼" : "顯示密碼");
    $("passwordToggle").setAttribute("aria-pressed", String(willShowPassword));
    passwordInput.focus({ preventScroll: true });
  });
  $("authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const mode = $("authForm").dataset.mode || "login";
    const email = $("authEmail").value.trim();
    const password = $("authPassword").value;
    $("authSubmit").disabled = true;
    $("authSubmit").textContent = mode === "register" ? "正在建立帳號…" : "正在登入…";
    $("authError").hidden = true;
    try {
      const data = await api(`/api/auth/${mode === "register" ? "register" : "login"}`, { method: "POST", body: JSON.stringify({ email, password }) });
      await enterApp(data.user);
    } catch (error) {
      showAuthError(error.message || "無法登入，請稍後再試");
    } finally {
      $("authSubmit").disabled = false;
      $("authSubmit").textContent = mode === "register" ? "註冊並開始使用" : "登入";
    }
  });
  $("logoutButton").addEventListener("click", async () => {
    $("logoutButton").disabled = true;
    await syncCloudData();
    try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } catch {}
    window.location.reload();
  });
  $("changePasswordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const currentPassword = $("currentPassword").value;
    const newPassword = $("newPassword").value;
    const confirmPassword = $("confirmNewPassword").value;
    const errorElement = $("changePasswordError");
    const button = $("changePasswordButton");
    errorElement.hidden = true;
    if (newPassword.length < 8 || newPassword.length > 128) {
      errorElement.textContent = "新密碼需為 8～128 個字元";
      errorElement.hidden = false;
      return;
    }
    if (newPassword !== confirmPassword) {
      errorElement.textContent = "兩次輸入的新密碼不一致";
      errorElement.hidden = false;
      return;
    }
    if (currentPassword === newPassword) {
      errorElement.textContent = "新密碼不能和目前密碼相同";
      errorElement.hidden = false;
      return;
    }
    button.disabled = true;
    button.textContent = "正在更新…";
    try {
      await api("/api/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) });
      $("changePasswordForm").reset();
      notify("密碼已更新");
    } catch (error) {
      errorElement.textContent = error.message || "密碼更新失敗，請稍後再試";
      errorElement.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = "更新密碼";
    }
  });
  $("importLocalButton").addEventListener("click", async () => {
    accounts = normalizeAccounts(legacyAccounts.length ? legacyAccounts : defaultAccounts());
    transactions = legacyTransactions;
    localStorage.setItem(`daily-ledger-import-choice-${currentUser.id}`, "imported");
    renderAll();
    renderImportSetting();
    await syncCloudData(true);
  });
Warning: truncated output (original token count: 33177)
Total output lines: 2299

  $("legacyImportOpenButton").hidden = true;
      $("importSettingLabel").textContent = "資料保存位置";
      $("importSettingTitle").textContent = "目前這台裝置";
      $("importStatusText").textContent = "帳戶與交易只保存在這個瀏覽器。清除網站資料或更換裝置後，資料不會自動同步。";
      $("importLocalButton").hidden = true;
      return;
    }
    $("legacyImportOpenButton").hidden = false;
    const importChoice = localStorage.getItem(`daily-ledger-import-choice-${currentUser.id}`);
    const hasLegacyData = legacyDataIsMeaningful();
    if (importChoice === "imported") {
      $("importStatusText").textContent = "這台裝置的舊資料已匯入目前帳號。";
      $("importLocalButton").hidden = true;
      return;
    }
    if (hasLegacyData && transactions.length === 0) {
      $("importStatusText").textContent = `找到 ${legacyTransactions.length} 筆舊交易，可由你決定是否匯入目前帳號。`;
      $("importLocalButton").hidden = false;
      return;
    }
    if (hasLegacyData) {
      $("importStatusText").textContent = "目前帳號已有記帳資料，為避免覆蓋，舊資料匯入已停用。";
      $("importLocalButton").hidden = true;
      return;
    }
    $("importStatusText").textContent = "這台裝置目前沒有可匯入的舊記帳資料。";
    $("importLocalButton").hidden = true;
  }
  function configureModeUI() {
    if (!LOCAL_MODE) return;
    document.title = "日常帳本｜免登入裝置版";
    $("modeBadge").textContent = "免登入版・僅存此裝置";
    $("modeBadge").classList.add("local");
    $("accountSettingLabel").textContent = "使用方式";
    $("settingsEmail").textContent = "不需要登入帳號";
    $("settingsAccountNote").textContent = "開啟這個連結即可使用，不會同步到其他裝置。";
    $("logoutButton").hidden = true;
    $("passwordSettingsCard").hidden = true;
    $("currentModeName").textContent = "免登入裝置版";
    $("currentModeNote").textContent = "資料只保存在目前瀏覽器。";
    $("alternateModeLink").href = "ledger-v71.html";
    $("alternateModeLink").textContent = "開啟帳號登入版";
    $("privacyList").innerHTML = "<li>免登入版不會將帳本內容傳送到雲端帳號。</li><li>帳戶與交易資料保存在目前瀏覽器的 localStorage。</li><li>清除瀏覽器網站資料，可能會一併刪除帳本內容。</li><li>更換手機、電腦或瀏覽器時，資料不會自動同步。</li>";
  }
  function enterLocalApp() {
    try { customCategories = normalizeCategories(JSON.parse(localStorage.getItem(CATEGORY_KEY) || "{}")); } catch { customCategories = normalizeCategories({}); }
    try { const stored = JSON.parse(localStorage.getItem(TEMPLATE_KEY) || "[]"); transactionTemplates = Array.isArray(stored) ? stored : []; } catch { transactionTemplates = []; }
    currentUser = { id: "local-device", email: "" };
    accounts = normalizeAccounts(legacyAccounts.length ? legacyAccounts : defaultAccounts());
    transactions = legacyTransactions;
    customTitles = loadCustomTitles();
    configureModeUI();
    $("authScreen").hidden = true;
    document.body.classList.remove("auth-pending");
    renderInitialApp();
    switchView("home");
    renderImportSetting();
    refreshExchangeRates();
  }
  async function enterApp(user) {
    const data = await api("/api/data");
    currentUser = user;
    accounts = normalizeAccounts(Array.isArray(data.accounts) && data.accounts.length ? data.accounts : defaultAccounts());
    transactions = Array.isArray(data.transactions) ? data.transactions : [];
    customTitles = normalizeCustomTitles(data.customTitles || {});
    customCategories = normalizeCategories(data.customTitles?.__categories);
    transactionTemplates = Array.isArray(data.customTitles?.__templates) ? data.customTitles.__templates : [];
    $("settingsEmail").textContent = user.email;
    $("authScreen").hidden = true;
    document.body.classList.remove("auth-pending");
    renderInitialApp();
    switchView("home");
    renderImportSetting();
    refreshExchangeRates();
  }
  async function initializeAuth() {
    if (LOCAL_MODE) {
      enterLocalApp();
      return;
    }
    setAuthMode("login");
    try {
      const data = await api("/api/auth/me");
      await enterApp(data.user);
    } catch {
      $("authScreen").hidden = false;
      document.body.classList.add("auth-pending");
    }
  }
  function money(value) {
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency: "TWD",
      maximumFractionDigits: 0
    }).format(value);
  }
  function currencyMoney(value, currency = "TWD") {
    const noDecimals = currency === "JPY" || currency === "KRW";
    return new Intl.NumberFormat("zh-TW", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: 0,
      maximumFractionDigits: noDecimals ? 0 : 2
    }).format(Number(value || 0));
  }
  function accountRate(account) {
    if (!account || account.currency === "TWD") return 1;
    const rate = Number(account.exchangeRate || 1);
    return rate > 0 ? rate : 1;
  }
  function accountMoney(value, id) {
    return currencyMoney(value, getAccount(id)?.currency || "TWD");
  }
  function toTwd(value, accountOrId) {
    const account = typeof accountOrId === "string" ? accounts.find((item) => item.id === accountOrId) : accountOrId;
    return Number(value || 0) * accountRate(account);
  }
  function transactionTwdAmount(transaction) {
    if (transaction.type === "receivable") return Number(transaction.amount || 0);
    const accountId = transaction.type === "transfer"
        ? transaction.fromAccount
        : transaction.account;
    return toTwd(transaction.amount, accountId);
  }
  function transactionCurrency(transaction) {
    if (transaction.type === "receivable") return "TWD";
    const accountId = transaction.type === "transfer" ? transaction.fromAccount : transaction.account;
    return accounts.find((item) => item.id === accountId)?.currency || "TWD";
  }
  function transactionMoney(value, transaction) {
    return currencyMoney(value, transactionCurrency(transaction));
  }
  function loadRateCache() {
    try {
      const data = JSON.parse(localStorage.getItem(RATE_CACHE_KEY));
      return data && data.rates ? data : null;
    } catch { return null; }
  }
  function rateStatusText(updatedAt, fallback = false) {
    if (!updatedAt) return fallback ? "目前使用帳戶中已保存的匯率" : "尚未更新";
    const date = new Date(updatedAt);
    const label = Number.isNaN(date.getTime()) ? updatedAt : new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "numeric", day: "numeric" }).format(date);
    return `${fallback ? "連線失敗，沿用 " : "最近更新："}${label}`;
  }
  function applyExchangeRates(rateData) {
    let changed = false;
    accounts = accounts.map((account) => {
      if (account.currency === "TWD") return { ...account, exchangeRate: 1 };
      if (account.rateMode === "manual" || !Number(rateData?.rates?.[account.currency])) return account;
      const nextRate = Number(rateData.rates[account.currency]);
      if (Math.abs(nextRate - Number(account.exchangeRate || 0)) < 0.0000001 && account.rateUpdatedAt === rateData.updatedAt) return account;
      changed = true;
      return { ...account, exchangeRate: nextRate, rateUpdatedAt: rateData.updatedAt };
    });
    if (changed) {
      saveAccounts();
      renderAll();
      if (els.accountDialog.open) renderAccountList();
    }
  }
  async function refreshExchangeRates(force = false) {
    const status = $("rateUpdatedStatus");
    const button = $("refreshRatesButton");
    const cached = loadRateCache();
    if (cached) applyExchangeRates(cached);
    if (!force && cached && Date.now() - Number(cached.fetchedAt || 0) < RATE_CACHE_MS) {
      status.textContent = rateStatusText(cached.updatedAt);
      return;
    }
    if (button) button.disabled = true;
    status.textContent = "正在更新匯率…";
    try {
      const data = await api("/api/exchange-rates");
      const rateData = { ...data, fetchedAt: Date.now() };
      localStorage.setItem(RATE_CACHE_KEY, JSON.stringify(rateData));
      applyExchangeRates(rateData);
      status.textContent = rateStatusText(rateData.updatedAt);
      if (force) notify("匯率已更新");
    } catch {
      status.textContent = rateStatusText(cached?.updatedAt, true);
      if (force) notify("目前無法連線，已沿用最近匯率");
    } finally {
      if (button) button.disabled = false;
    }
  }
  function stockRate(principal, profit) {
    const base = moneyInputValue(principal);
    return base > 0 ? (moneyInputValue(profit) / base) * 100 : 0;
  }
  function moneyInputValue(value) {
    const normalized = String(value ?? "")
      .trim()
      .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 65248))
      .replace(/[，,\s]/g, "")
      .replace(/[．。]/g, ".")
      .replace(/[−－]/g, "-");
    const number = Number(normalized);
    return Number.isFinite(number) ? number : 0;
  }
  function calculatorResult(expression) {
    const compact = expression.replace(/\s/g, "");
    const tokens = compact.match(/\d*\.?\d+|[+−×÷]/g) || [];
    if (!tokens.length || tokens.join("") !== compact || /[+−×÷]$/.test(compact)) return null;
    const values = tokens.map((token) => (/^[+−×÷]$/.test(token) ? token : Number(token)));
    for (let index = 1; index < values.length - 1;) {
      const operator = values[index];
      if (operator === "×" || operator === "÷") {
        if (operator === "÷" && values[index + 1] === 0) return null;
        const result = operator === "×" ? values[index - 1] * values[index + 1] : values[index - 1] / values[index + 1];
        values.splice(index - 1, 3, result);
        index = 1;
      } else index += 2;
    }
    let result = Number(values[0]);
    for (let…28177 tokens truncated…ner("click", (event) => {
    const button = event.target.closest("[data-custom-title-type]");
    if (!button) return;
    const type = button.dataset.customTitleType;
    customTitles[type] = (customTitles[type] || []).filter((name) => name !== button.dataset.customTitleName);
    saveCustomTitles();
    renderCustomTitles();
    refreshCommonTitles();
    notify("自訂項目已刪除");
  });
  ["stockPrincipal", "stockProfit", "stockExchangeRate"].forEach((id) => $(id).addEventListener("input", updateStockRate));
  $("stockCurrency").addEventListener("change", () => {
    updateStockCurrencyRate(true);
    updateTransactionCurrencyLabels();
  });
  ["amount", "fromAccount", "toAccount"].forEach((id) => $(id).addEventListener(id === "amount" ? "input" : "change", () => { updateTransactionCurrencyLabels(); updateTransferAmount(); }));
  $("calculatorToggle").addEventListener("click", () => {
    const opening = $("calculatorPanel").hidden;
    if (opening) openCalculator();
    else closeCalculator();
  });
  $("amount").addEventListener("focus", openCalculator);
  $("calculatorKeys").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-calc]");
    if (!button) return;
    const action = button.dataset.calc;
    if (action === "clear") calculatorExpression = "";
    else if (action === "backspace") calculatorExpression = calculatorExpression.slice(0, -1);
    else if (action === "operator") {
      if (!calculatorExpression) return;
      calculatorJustEvaluated = false;
      calculatorExpression = /[+−×÷]$/.test(calculatorExpression)
        ? `${calculatorExpression.slice(0, -1)}${button.value}`
        : `${calculatorExpression}${button.value}`;
    } else if (action === "decimal") {
      if (calculatorJustEvaluated) calculatorExpression = "";
      calculatorJustEvaluated = false;
      const currentNumber = calculatorExpression.split(/[+−×÷]/).pop();
      if (!currentNumber.includes(".")) calculatorExpression += currentNumber ? "." : "0.";
    } else if (action === "digit") {
      if (calculatorJustEvaluated) calculatorExpression = "";
      calculatorJustEvaluated = false;
      calculatorExpression += button.value;
    }
    else if (action === "equals") {
      const result = calculatorResult(calculatorExpression);
      if (result === null) {
        notify("算式不正確，請重新輸入");
        return;
      }
      calculatorExpression = String(Math.round((result + Number.EPSILON) * 1000000) / 1000000);
      calculatorJustEvaluated = true;
      $("amount").value = calculatorExpression;
      $("amount").dispatchEvent(new Event("input", { bubbles: true }));
      closeCalculator();
    }
    if (action === "clear" || action === "backspace") calculatorJustEvaluated = false;
    renderCalculator();
  });
  $("account").addEventListener("change", () => { updateTransactionCurrencyLabels(); updateStockRate(); });
  document.querySelectorAll('input[name="stockDirection"]').forEach((el) => el.addEventListener("change", updateStockRate));
  $("loginModeButton").addEventListener("click", () => setAuthMode("login"));
  $("registerModeButton").addEventListener("click", () => setAuthMode("register"));
  $("passwordToggle").addEventListener("click", () => {
    const passwordInput = $("authPassword");
    const willShowPassword = passwordInput.type === "password";
    passwordInput.type = willShowPassword ? "text" : "password";
    $("passwordToggle").setAttribute("aria-label", willShowPassword ? "隱藏密碼" : "顯示密碼");
    $("passwordToggle").setAttribute("aria-pressed", String(willShowPassword));
    passwordInput.focus({ preventScroll: true });
  });
  $("authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const mode = $("authForm").dataset.mode || "login";
    const email = $("authEmail").value.trim();
    const password = $("authPassword").value;
    $("authSubmit").disabled = true;
    $("authSubmit").textContent = mode === "register" ? "正在建立帳號…" : "正在登入…";
    $("authError").hidden = true;
    try {
      const data = await api(`/api/auth/${mode === "register" ? "register" : "login"}`, { method: "POST", body: JSON.stringify({ email, password }) });
      await enterApp(data.user);
    } catch (error) {
      showAuthError(error.message || "無法登入，請稍後再試");
    } finally {
      $("authSubmit").disabled = false;
      $("authSubmit").textContent = mode === "register" ? "註冊並開始使用" : "登入";
    }
  });
  $("logoutButton").addEventListener("click", async () => {
    $("logoutButton").disabled = true;
    await syncCloudData();
    try { await api("/api/auth/logout", { method: "POST", body: "{}" }); } catch {}
    window.location.reload();
  });
  $("changePasswordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const currentPassword = $("currentPassword").value;
    const newPassword = $("newPassword").value;
    const confirmPassword = $("confirmNewPassword").value;
    const errorElement = $("changePasswordError");
    const button = $("changePasswordButton");
    errorElement.hidden = true;
    if (newPassword.length < 8 || newPassword.length > 128) {
      errorElement.textContent = "新密碼需為 8～128 個字元";
      errorElement.hidden = false;
      return;
    }
    if (newPassword !== confirmPassword) {
      errorElement.textContent = "兩次輸入的新密碼不一致";
      errorElement.hidden = false;
      return;
    }
    if (currentPassword === newPassword) {
      errorElement.textContent = "新密碼不能和目前密碼相同";
      errorElement.hidden = false;
      return;
    }
    button.disabled = true;
    button.textContent = "正在更新…";
    try {
      await api("/api/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword, newPassword }) });
      $("changePasswordForm").reset();
      notify("密碼已更新");
    } catch (error) {
      errorElement.textContent = error.message || "密碼更新失敗，請稍後再試";
      errorElement.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = "更新密碼";
    }
  });
  $("importLocalButton").addEventListener("click", async () => {
    accounts = normalizeAccounts(legacyAccounts.length ? legacyAccounts : defaultAccounts());
    transactions = legacyTransactions;
    localStorage.setItem(`daily-ledger-import-choice-${currentUser.id}`, "imported");
    renderAll();
    renderImportSetting();
    await syncCloudData(true);
  });
  $("legacyImportOpenButton").addEventListener("click", () => {
    $("legacyImportStatus").hidden = true;
    $("legacyImportStatus").classList.remove("error");
    $("legacyImportDialog").showModal();
  });
  ["closeLegacyImport", "cancelLegacyImport"].forEach((id) =>
    $(id).addEventListener("click", () => $("legacyImportDialog").close())
  );
  $("legacyImportForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const status = $("legacyImportStatus");
    const button = $("legacyImportSubmit");
    status.hidden = true;
    status.classList.remove("error");
    let backup;
    try {
      backup = JSON.parse($("legacyImportJson").value);
      if (!backup || !Array.isArray(backup.accounts) || !Array.isArray(backup.transactions) || !backup.customTitles || typeof backup.customTitles !== "object" || Array.isArray(backup.customTitles)) {
        throw new Error("資料格式不符，請使用舊帳本的完整資料內容。");
      }
      if (!backup.accounts.length || backup.accounts.length > 200 || backup.transactions.length > 20000) {
        throw new Error("帳戶或交易筆數不正確，請確認貼上的是完整資料。");
      }
    } catch (error) {
      status.textContent = error instanceof SyntaxError ? "資料格式無法辨識，請確認內容完整後再貼上。" : error.message;
      status.classList.add("error");
      status.hidden = false;
      return;
    }
    const defaultAccountNames = { cash: "現金", bank: "銀行", post: "郵局", credit: "信用卡" };
    const hasCurrentData = transactions.length > 0 || accounts.some((account) => !defaultAccountNames[account.id] || account.name !== defaultAccountNames[account.id] || Number(account.initialBalance || 0) !== 0);
    if (hasCurrentData && !window.confirm("目前帳號已有資料。匯入會以舊帳本的帳戶、交易、分類與範本完整取代目前內容，確定繼續嗎？")) return;
    const incomingAccounts = normalizeAccounts(backup.accounts);
    const incomingTransactions = backup.transactions;
    const incomingCustomTitles = normalizeCustomTitles(backup.customTitles);
    const incomingCategories = normalizeCategories(backup.customTitles.__categories);
    const incomingTemplates = Array.isArray(backup.customTitles.__templates) ? backup.customTitles.__templates : [];
    button.disabled = true;
    button.textContent = "正在搬移…";
    try {
      await api("/api/categories", { method: "PUT", body: JSON.stringify({ categories: incomingCategories }) });
      await api("/api/templates", { method: "PUT", body: JSON.stringify({ templates: incomingTemplates }) });
      await api("/api/data", { method: "PUT", body: JSON.stringify({ accounts: incomingAccounts, transactions: incomingTransactions, customTitles: incomingCustomTitles }) });
      await enterApp(currentUser);
      $("legacyImportJson").value = "";
      $("legacyImportDialog").close();
      notify(`搬移完成：${incomingAccounts.length} 個帳戶、${incomingTransactions.length} 筆交易`);
    } catch (error) {
      status.textContent = error.message || "搬移失敗，請確認連線後再試。";
      status.classList.add("error");
      status.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = "匯入舊帳本";
    }
  });
  $("addButton").addEventListener("click", () => openTransactionForm());
  $("quickAddButton").addEventListener("click", () => openTransactionForm());
  $("emptyAddButton").addEventListener("click", () => openTransactionForm());
  $("closeDialog").addEventListener("click", closeTransactionForm);
  $("cancelDialog").addEventListener("click", closeTransactionForm);
  ["searchInput", "typeFilter"].forEach((id) =>
    $(id).addEventListener(id === "searchInput" ? "input" : "change", renderTransactions)
  );
  $("monthFilter").addEventListener("change", () => {
    const month = $("monthFilter").value || currentMonth();
    selectedDate = null;
    weekCursor = `${month}-01`;
    renderTransactions();
  });
  $("weekDays").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-date]");
    if (button) chooseDate(button.dataset.date);
  });
  $("previousWeek").addEventListener("click", () => moveWeek(-1));
  $("nextWeek").addEventListener("click", () => moveWeek(1));
  $("showWholeMonth").addEventListener("click", () => {
    selectedDate = null;
    renderTransactions();
  });
  $("calendarMonth").addEventListener("change", () => {
    calendarSelectedDate = `${$("calendarMonth").value || currentMonth()}-01`;
    renderCalendar();
  });
  $("calendarGrid").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-calendar-date]");
    if (!button) return;
    calendarSelectedDate = button.dataset.calendarDate;
    renderCalendar();
  });
  $("monthlyReportMonth").addEventListener("change", renderMonthlyAnalysis);
  $("yearFilter").addEventListener("change", renderYearlyAnalysis);
  $("yearlyMonthCards").addEventListener("click", (event) => {
    const card = event.target.closest("[data-yearly-month-index]");
    if (!card) return;
    const scroller = $("yearlyTrendScroll");
    const index = Number(card.dataset.yearlyMonthIndex);
    const pointLeft = 48 + ((scroller.scrollWidth - 62) * index) / 11;
    const left = Math.max(0, Math.min(scroller.scrollWidth - scroller.clientWidth, pointLeft - scroller.clientWidth / 2));
    scroller.scrollTo({ left, behavior: "smooth" });
  });
  let trendResizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(trendResizeTimer);
    trendResizeTimer = setTimeout(() => {
      if (!$("monthlyView").hidden) renderMonthlyAnalysis();
      if (!$("yearlyView").hidden) renderYearlyAnalysis();
    }, 120);
  });
  document.querySelectorAll(".bottom-nav-button").forEach((button) =>
    button.addEventListener("click", () => switchView(button.dataset.viewTarget))
  );
  document.querySelectorAll("[data-go-view]").forEach((button) =>
    button.addEventListener("click", () => switchView(button.dataset.goView))
  );
  els.dialog.addEventListener("click", (event) => {
    if (event.target === els.dialog) closeTransactionForm();
  });

  $("monthFilter").value = currentMonth();
  $("calendarMonth").value = currentMonth();
  $("monthlyReportMonth").value = currentMonth();
  initializeAuth();
})();
