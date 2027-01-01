/**
 * SyncPenny 雲端發票同步（Google Apps Script，綁定在 SyncPenny 帳本試算表）
 *
 * 完整設定步驟見 repo 根目錄 README.md「雲端發票完整設定步驟」。
 * 金鑰放在「專案設定 → 指令碼屬性」：
 *   INVOICE_MCP_KEY  = 發票存摺 App 產生的 inv_ 開頭金鑰
 *   TRIGGER_TOKEN    = 同步密鑰（只能觸發 sync 與 status 查詢，存裝置自動使用；
 *                      首次啟用時以手建的初始同步密鑰授權寫入管理密鑰，之後即被置換）
 *   ADMIN_TOKEN      = 管理密鑰（換發票金鑰/換同步密鑰/換管理密鑰用，不存裝置、使用者保管）
 *   SPREADSHEET_ID   = 獨立專案（非綁定試算表）時必填，帳本試算表 ID
 *
 * 前端進入服務時 POST { token, action: 'sync' } 觸發：
 *   撈觸發日往前 100 天發票 → 寫入 CloudInvoices 分頁（分類固定載具匯入）
 *   → 依發票號碼去重、保留既有入帳狀態
 *   → 保留邏輯：本年度全留；前一/前前年度已入帳清除、未入帳保留；更早無條件清除。
 */

var MCP_URL = 'https://mdata-mcp.invos.com.tw/invoice/mcp';
var SHEET_NAME = 'CloudInvoices';
var CATEGORY_ID = 'CAT-EXP-8DXL-64';
var CATEGORY_NAME = '載具匯入';
var HEADERS = ['發票號碼','日期','時間','期別','分類ID','分類','金額','幣別','賣方統編','店家','賣方分類','品項','中獎狀態','中獎金額','入帳狀態','入帳交易ID','實體帳戶','虛擬帳戶','備註','抓取時間'];

function doGet() {
  // 瀏覽器直接開 Web App URL 會走 GET；本腳本只接受 SyncPenny 的 POST 觸發，
  // 回一句說明避免「找不到 doGet」誤判為部署失敗。
  return ContentService.createTextOutput(
    'SyncPenny 雲端發票同步腳本運作中。請回到 SyncPenny 按同步，不要直接開啟此網址。'
  );
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) {}
  var props = PropertiesService.getScriptProperties();
  var action = String(body.action || '');
  // action 白名單：未知動作直接拒絕，不預設執行同步
  if (['sync', 'status', 'setKey', 'setSyncToken', 'setAdminToken'].indexOf(action) === -1) {
    return jsonOut({ ok: false, error: 'unknown action' });
  }

  // 認證在取 lock 之前完成，失敗不佔鎖；status 只查狀態，完全不取 lock。
  // 失敗計數依權限分級，且正確密鑰永遠放行：鎖定只拖慢錯誤猜測，
  // 不硬拒合法請求，避免知道 URL 的人用錯誤密鑰阻斷屋主同步。
  var authTier = action === 'sync' || action === 'status' ? 'low' : 'high';
  var adminToken = props.getProperty('ADMIN_TOKEN');
  var authorized;
  if (action === 'status') {
    // 同步密鑰或管理密鑰授權，只回傳設定狀態布林值，不回傳任何密鑰內容
    authorized =
      tokenMatches(body.token, props.getProperty('TRIGGER_TOKEN')) ||
      tokenMatches(body.adminToken, adminToken);
  } else if (action === 'sync') {
    authorized = tokenMatches(body.token, props.getProperty('TRIGGER_TOKEN'));
  } else {
    // 高權限動作一律要管理密鑰；ADMIN_TOKEN 未設定時（首次啟用）以舊同步密鑰授權設定
    authorized = adminToken
      ? tokenMatches(body.adminToken, adminToken)
      : action === 'setAdminToken' && tokenMatches(body.token, props.getProperty('TRIGGER_TOKEN'));
  }
  if (!authorized) {
    recordAuthFailure(authTier);
    // 超過該級門檻後錯誤嘗試加延遲拖慢猜測（不佔 lock）；正確密鑰不受影響
    if (authLockedOut(authTier)) {
      Utilities.sleep(authTier === 'high' ? 5000 : 2000);
    }
    // 統一錯誤訊息，不洩漏管理密鑰是否已設定
    return jsonOut({ ok: false, error: 'unauthorized' });
  }
  clearAuthFailures(authTier);

  if (action === 'status') {
    return jsonOut({
      ok: true,
      adminSet: Boolean(adminToken),
      keySet: Boolean(props.getProperty('INVOICE_MCP_KEY')),
    });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    return jsonOut({ ok: false, error: '同步進行中，請稍後再試' });
  }
  try {
    if (action === 'sync') {
      var result = syncCloudInvoices();
      return jsonOut({
        ok: true,
        added: result.added,
        total: result.total,
        removed: result.removed,
        truncated: result.truncated,
      });
    }
    if (action === 'setAdminToken' || action === 'setSyncToken') {
      // 先 trim 再檢查長度，避免空白灌水繞過
      var newToken = String(body.newToken || '').trim();
      if (newToken.length < 24) {
        return jsonOut({ ok: false, error: '密鑰長度不足' });
      }
      props.setProperty(action === 'setAdminToken' ? 'ADMIN_TOKEN' : 'TRIGGER_TOKEN', newToken);
      return jsonOut({ ok: true, message: '密鑰已更新' });
    }
    // setKey：先 trim 再檢查格式
    var newKey = String(body.key || '').trim();
    if (newKey.indexOf('inv_') !== 0) {
      return jsonOut({ ok: false, error: '金鑰格式不正確（應為 inv_ 開頭）' });
    }
    props.setProperty('INVOICE_MCP_KEY', newKey);
    return jsonOut({ ok: true, message: '金鑰已更新' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

/** 密鑰純比對（不計數、不延遲；計數由 doPost 統一處理，一次請求只計一次） */
function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  return String(provided) === String(expected);
}

/*
 * 認證失敗計數依權限分級：高權限（setKey/setSyncToken/setAdminToken）
 * 10 分鐘窗口失敗達 10 次後，錯誤嘗試延遲 5 秒；低權限（sync/status）
 * 門檻 30 次、延遲 2 秒。正確密鑰永遠放行（先驗證、後計數），
 * 攻擊者無法靠錯誤請求硬鎖屋主；成功只清同級計數。
 * 窗口以首次失敗時間起算、不延長，存 CacheService。
 */
var AUTH_FAIL_WINDOW_SEC = 600;
var AUTH_FAIL_LIMITS = { high: 10, low: 30 };

function readAuthFailures(tier) {
  var raw = CacheService.getScriptCache().get('auth_fails_' + tier);
  if (!raw) return null;
  try {
    var parsed = JSON.parse(raw);
    if (Date.now() - parsed.t >= AUTH_FAIL_WINDOW_SEC * 1000) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

function authLockedOut(tier) {
  var fails = readAuthFailures(tier);
  return Boolean(fails && fails.n >= AUTH_FAIL_LIMITS[tier]);
}

function recordAuthFailure(tier) {
  var fails = readAuthFailures(tier) || { n: 0, t: Date.now() };
  fails.n += 1;
  var remainingSec = AUTH_FAIL_WINDOW_SEC - Math.floor((Date.now() - fails.t) / 1000);
  if (remainingSec > 0) {
    CacheService.getScriptCache().put('auth_fails_' + tier, JSON.stringify(fails), remainingSec);
  }
}

function clearAuthFailures(tier) {
  CacheService.getScriptCache().remove('auth_fails_' + tier);
}

/** 文字欄位防公式注入：= + - @ 開頭加前置單引號，Sheets 視為純文字 */
function safeText(value) {
  var text = String(value == null ? '' : value);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** 手動執行測試用：在 Apps Script 編輯器選 syncCloudInvoices 按執行 */
function syncCloudInvoices() {
  var startMs = Date.now();
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('INVOICE_MCP_KEY');
  if (!key) throw new Error('尚未設定 INVOICE_MCP_KEY（專案設定 → 指令碼屬性）');

  var now = new Date();
  var year = Number(Utilities.formatDate(now, 'Asia/Taipei', 'yyyy'));
  // 撈取區間：觸發日往前 100 天
  var cutoff = new Date(now.getTime() - 100 * 24 * 60 * 60 * 1000);
  var cutoffStr = Utilities.formatDate(cutoff, 'Asia/Taipei', 'yyyy-MM-dd');

  // 涵蓋窗口的期別（雙月一期，期別碼 = 民國年 + 偶數月）
  var periods = [];
  var cursor = new Date(cutoff.getFullYear(), cutoff.getMonth(), 1);
  while (cursor <= now) {
    var periodMonth = Math.ceil((cursor.getMonth() + 1) / 2) * 2;
    var period = String(cursor.getFullYear() - 1911) + ('0' + periodMonth).slice(-2);
    if (periods.indexOf(period) === -1) periods.push(period);
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 2, 1);
  }

  var session = mcpInitialize(key);
  var fetched = [];
  var truncated = false;
  for (var p = 0; p < periods.length; p++) {
    var page = 1;
    var totalPages = 1;
    do {
      // 時間預算：超過 3.5 分鐘停止繼續撈（留餘裕給寫入），用已撈到的部分完成寫入並標記不完整
      if (Date.now() - startMs > 210000) { truncated = true; break; }
      var data = mcpCallTool(key, session, 'list_invoices', { period: periods[p], page: page });
      var invoices = extractInvoices(data);
      for (var i = 0; i < invoices.length; i++) {
        var inv = normalizeInvoice(invoices[i], periods[p]);
        if (inv.date && inv.date >= cutoffStr) fetched.push(inv);
      }
      var rawTotalPages = extractTotalPages(data);
      if (rawTotalPages > 50) truncated = true;
      totalPages = Math.min(rawTotalPages, 50);
      page++;
    } while (page <= totalPages);
  }

  var sheet = getOrCreateSheet();
  var existing = readExisting(sheet);
  var byNumber = {};
  existing.forEach(function (row) { byNumber[row[0]] = row; });

  var fetchedAt = Utilities.formatDate(now, 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  var added = 0;
  fetched.forEach(function (inv) {
    if (!inv.invoiceNumber) return;
    if (byNumber[inv.invoiceNumber]) {
      var row = byNumber[inv.invoiceNumber];
      row[12] = safeText(inv.prizeStatus);
      row[13] = inv.prizeAmount;
      if (row[14] !== '已入帳') row[18] = safeText(buildNote(inv));
      row[19] = fetchedAt;
    } else {
      byNumber[inv.invoiceNumber] = [
        safeText(inv.invoiceNumber), safeText(inv.date), safeText(inv.time), safeText(inv.period),
        CATEGORY_ID, CATEGORY_NAME,
        inv.amount, safeText(inv.currency), safeText(inv.sellerTaxId), safeText(inv.sellerName),
        safeText(inv.sellerCategory), safeText(inv.items), safeText(inv.prizeStatus), inv.prizeAmount,
        '未入帳', '', '', '', safeText(buildNote(inv)), fetchedAt,
      ];
      added++;
    }
  });

  // 跨年復活防護：前一年度已入帳列被保留邏輯清掉後，下次同步會被重新撈回成未入帳。
  // 寫入前先對照交易表 relatedId，已入帳者直接標已入帳，保留邏輯再清掉，不會顯示未入帳。
  var postedNumbers = readPostedInvoiceNumbers(sheet);
  Object.keys(byNumber).forEach(function (k) {
    if (postedNumbers[k]) {
      byNumber[k][14] = '已入帳';
      if (!byNumber[k][15]) byNumber[k][15] = postedNumbers[k];
    }
  });

  // 保留邏輯：本年度全留；前一/前前年度已入帳清除、未入帳保留；更早無條件清除
  var rows = Object.keys(byNumber).map(function (k) { return byNumber[k]; });
  var kept = rows.filter(function (row) {
    var rowYear = Number(String(row[1]).slice(0, 4));
    if (!rowYear) return false;
    if (rowYear >= year) return true;
    if (rowYear >= year - 2) return row[14] !== '已入帳';
    return false;
  });
  var removed = rows.length - kept.length;
  kept.sort(function (a, b) { return String(b[1]).localeCompare(String(a[1])); });

  // 既有列重寫前文字欄位一律 safeText：setValues 會重新解析字串，
  // 上次被單引號擋下的 = 開頭內容讀回時引號已不在值裡，不重擋第二次就變公式
  kept.forEach(function (row) {
    for (var c = 0; c < HEADERS.length; c++) {
      if (c !== 6 && c !== 13) row[c] = safeText(row[c]); // 6=金額、13=中獎金額為數值欄
    }
  });

  // 先寫新資料、最後清尾段：中斷不會只剩表頭
  var allRows = [HEADERS].concat(kept);
  // 文字欄位設純文字格式，避免 = 開頭變公式、統編前導零遺失、時間被轉時間值
  [[1, 6], [8, 6], [15, 6]].forEach(function (span) {
    sheet.getRange(1, span[0], allRows.length, span[1]).setNumberFormat('@');
  });
  sheet.getRange(1, 1, allRows.length, HEADERS.length).setValues(allRows);
  var lastRow = sheet.getLastRow();
  if (lastRow > allRows.length) {
    sheet.getRange(allRows.length + 1, 1, lastRow - allRows.length, HEADERS.length)
      .clearContent();
  }
  return { added: added, total: kept.length, removed: removed, truncated: truncated };
}

function formatQty(qty) {
  var n = Number(qty);
  if (!isFinite(n)) return String(qty);
  return String(Math.round(n * 10000) / 10000);
}

function buildNote(inv) {
  var parts = [];
  if (inv.items) parts.push(inv.items);
  if (inv.sellerName) parts.push(inv.sellerName);
  return parts.join('。');
}

function getOrCreateSheet() {
  // 綁定試算表時用 active；獨立專案（script.google.com 建立）則讀指令碼屬性 SPREADSHEET_ID
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!id) throw new Error('獨立專案需在指令碼屬性設定 SPREADSHEET_ID（帳本試算表 ID）');
    ss = SpreadsheetApp.openById(id);
  }
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  return sheet;
}

function readExisting(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, HEADERS.length).getValues()
    .filter(function (row) { return row[0]; })
    .map(function (row) {
      // 日期/時間欄若被 Sheets 轉成 Date 物件，還原為文字格式，避免重寫時格式漂移
      if (row[1] instanceof Date) {
        row[1] = Utilities.formatDate(row[1], 'Asia/Taipei', 'yyyy-MM-dd');
      }
      if (row[2] instanceof Date) {
        row[2] = Utilities.formatDate(row[2], 'Asia/Taipei', 'HH:mm:ss');
      }
      if (row[19] instanceof Date) {
        row[19] = Utilities.formatDate(row[19], 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
      }
      return row;
    });
}

/* ---------- MCP JSON-RPC（streamable HTTP） ---------- */

function mcpPost(key, sessionId, payload) {
  var headers = {
    'Authorization': 'Bearer ' + key,
    'Accept': 'application/json, text/event-stream',
    'MCP-Protocol-Version': '2025-03-26',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  var res = UrlFetchApp.fetch(MCP_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  if (code === 401) throw new Error('發票金鑰無效或已到期，請到發票存摺 App 重新建立金鑰');
  if (code >= 400) throw new Error('MCP 呼叫失敗（HTTP ' + code + '）');
  var respHeaders = res.getAllHeaders();
  var newSession = respHeaders['Mcp-Session-Id'] || respHeaders['mcp-session-id'] || sessionId;
  return { body: parseMcpBody(res.getContentText()), sessionId: newSession };
}

function parseMcpBody(text) {
  if (!text) return null;
  var trimmed = text.trim();
  if (trimmed.charAt(0) === '{') {
    try { return JSON.parse(trimmed); } catch (e) { /* fallthrough */ }
  }
  // SSE 格式：取最後一個 data: 行
  var lines = trimmed.split(/\r?\n/);
  var last = null;
  lines.forEach(function (line) {
    if (line.indexOf('data:') === 0) {
      try { last = JSON.parse(line.slice(5).trim()); } catch (e) {}
    }
  });
  return last;
}

function mcpInitialize(key) {
  var init = mcpPost(key, null, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'SyncPenny', version: '1.0' },
    },
  });
  mcpPost(key, init.sessionId, { jsonrpc: '2.0', method: 'notifications/initialized' });
  return init.sessionId;
}

function mcpCallTool(key, sessionId, name, args) {
  var res = mcpPost(key, sessionId, {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: name, arguments: args },
  });
  var body = res.body;
  if (!body) throw new Error('MCP 回傳為空');
  if (body.error) throw new Error('MCP 錯誤：' + JSON.stringify(body.error));
  var result = body.result || {};
  if (result.isError) {
    throw new Error('MCP 工具錯誤：' + JSON.stringify(result.content || result));
  }
  if (result.structuredContent) return result.structuredContent;
  if (result.content && result.content.length) {
    for (var i = 0; i < result.content.length; i++) {
      var part = result.content[i];
      if (part.type === 'text' && part.text) {
        try { return JSON.parse(part.text); } catch (e) { return part.text; }
      }
    }
  }
  return result;
}

/* ---------- 回傳欄位正規化（容錯多種命名） ---------- */

function pick(obj, names) {
  for (var i = 0; i < names.length; i++) {
    if (obj && obj[names[i]] !== undefined && obj[names[i]] !== null && obj[names[i]] !== '') {
      return obj[names[i]];
    }
  }
  return '';
}

function extractInvoices(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    var candidates = ['invoices', 'items', 'list', 'data', 'records', 'results'];
    for (var i = 0; i < candidates.length; i++) {
      if (Array.isArray(data[candidates[i]])) return data[candidates[i]];
    }
    // 有分頁/總數等已知欄位但無清單欄位：視為合法 0 筆
    if (data.paging || data.total_pages !== undefined || data.total !== undefined || data.count !== undefined) {
      return [];
    }
  }
  // 結構認不出（MCP 改格式、回純文字等）：拋錯而非回空陣列，
  // 避免「同步成功 0 筆」假象下保留清理照跑、舊列被清
  throw new Error('MCP 回傳格式無法辨識，已中止同步（未寫入、未清理）');
}

function extractTotalPages(data) {
  if (data && data.paging && data.paging.total_pages) return Number(data.paging.total_pages) || 1;
  if (data && data.total_pages) return Number(data.total_pages) || 1;
  return 1;
}

function normalizeInvoice(raw, period) {
  var seller = raw.seller || raw.store || {};
  if (typeof seller === 'string') seller = { name: seller };
  var issued = String(pick(raw, ['invoice_datetime', 'issued_at', 'issue_time', 'invoice_time', 'datetime', 'date', 'inv_date', '開立時間']) || '');
  var date = issued.slice(0, 10).replace(/\//g, '-');
  var time = issued.length > 11 ? issued.slice(11, 19) : '';
  var itemsRaw = raw.items || raw.details || raw.products || [];
  var itemsText = '';
  if (Array.isArray(itemsRaw)) {
    itemsText = itemsRaw.map(function (it) {
      if (typeof it === 'string') return it;
      var name = pick(it, ['name', 'item_name', 'description', 'title', '品名']);
      var qty = pick(it, ['quantity', 'qty', 'count', 'amount_quantity', '數量']);
      var subtotal = pick(it, ['subtotal', 'amount', 'total', 'price', '小計']);
      var s = String(name || '');
      if (qty) s += ' x' + formatQty(qty);
      if (subtotal) s += ' $' + subtotal;
      return s;
    }).filter(Boolean).join('、');
  }
  var prize = raw.prize || raw.winning || {};
  return {
    invoiceNumber: String(pick(raw, ['invoice_number', 'number', 'inv_num', 'invoice_no', '發票號碼']) || ''),
    date: date,
    time: time,
    period: period,
    amount: Number(pick(raw, ['price', 'local_price', 'amount', 'total_amount', 'total', '金額'])) || 0,
    currency: String(pick(raw, ['currency', '幣別']) || 'TWD'),
    sellerTaxId: String(pick(seller, ['tax_id', 'ban', 'business_number', 'seller_tax_id', '統編']) || pick(raw, ['seller_tax_id', 'seller_ban']) || ''),
    sellerName: String(pick(seller, ['name', 'store_name', 'seller_name', 'title', '店名']) || pick(raw, ['seller_name', 'store_name', '店家']) || ''),
    sellerCategory: String(pick(seller, ['category', 'category_name', '分類']) || pick(raw, ['seller_category']) || ''),
    items: itemsText,
    prizeStatus: String(pick(raw, ['winning_status', 'prize_status', '中獎狀態']) || pick(prize, ['status', 'result']) || ''),
    prizeAmount: Number(pick(raw, ['winning_amount', 'prize_amount', '中獎金額']) || pick(prize, ['amount', 'prize_amount'])) || 0,
  };
}




/** 讀交易表已入帳發票號碼 -> 交易ID（relatedId 欄 J、交易ID 欄 A） */
function readPostedInvoiceNumbers(invoiceSheet) {
  var result = {};
  var ss = invoiceSheet.getParent();
  var txSheet = ss.getSheetByName('Transactions');
  if (!txSheet || txSheet.getLastRow() < 2) return result;
  var values = txSheet.getRange(2, 1, txSheet.getLastRow() - 1, 10).getValues();
  values.forEach(function (row) {
    var relatedId = String(row[9] || '').trim();
    if (relatedId) result[relatedId] = String(row[0] || '');
  });
  return result;
}
