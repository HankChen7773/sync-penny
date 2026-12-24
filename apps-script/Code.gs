/**
 * SyncPenny 雲端發票同步（Google Apps Script，綁定在 SyncPenny 帳本試算表）
 *
 * 設定步驟見同資料夾 README.md。金鑰放在「專案設定 → 指令碼屬性」：
 *   INVOICE_MCP_KEY  = 發票存摺 App 產生的 inv_ 開頭金鑰
 *   TRIGGER_TOKEN    = 自訂觸發密鑰（與 SyncPenny 設定頁填的一致）
 *
 * 前端進入服務時 POST { token, action: 'sync' } 觸發：
 *   撈本年度全部期別發票 → 寫入 CloudInvoices 分頁（分類固定載具匯入）
 *   → 依發票號碼去重、保留既有入帳狀態 → 清理非本年度紀錄。
 */

var MCP_URL = 'https://mdata-mcp.invos.com.tw/invoice/mcp';
var SHEET_NAME = 'CloudInvoices';
var CATEGORY_ID = 'CAT-EXP-8DXL-64';
var CATEGORY_NAME = '載具匯入';
var HEADERS = ['發票號碼','日期','時間','期別','分類ID','分類','金額','幣別','賣方統編','店家','賣方分類','品項','中獎狀態','中獎金額','入帳狀態','入帳交易ID','實體帳戶','虛擬帳戶','備註','抓取時間'];

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) {}
  var props = PropertiesService.getScriptProperties();
  if (!body.token || body.token !== props.getProperty('TRIGGER_TOKEN')) {
    return jsonOut({ ok: false, error: 'unauthorized' });
  }
  try {
    if (body.action === 'setKey') {
      if (!body.key || String(body.key).indexOf('inv_') !== 0) {
        return jsonOut({ ok: false, error: '金鑰格式不正確（應為 inv_ 開頭）' });
      }
      props.setProperty('INVOICE_MCP_KEY', String(body.key).trim());
      return jsonOut({ ok: true, message: '金鑰已更新' });
    }
    if (body.action === 'debug') {
      return jsonOut({ ok: true, debug: debugSync() });
    }
    var result = syncCloudInvoices();
    return jsonOut({ ok: true, added: result.added, total: result.total, removed: result.removed });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** 手動執行測試用：在 Apps Script 編輯器選 syncCloudInvoices 按執行 */
function syncCloudInvoices() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('INVOICE_MCP_KEY');
  if (!key) throw new Error('尚未設定 INVOICE_MCP_KEY（專案設定 → 指令碼屬性）');

  var now = new Date();
  var year = now.getFullYear();
  var rocYear = year - 1911;
  var currentPeriodMonth = Math.ceil((now.getMonth() + 1) / 2) * 2;

  var session = mcpInitialize(key);
  var fetched = [];
  for (var m = 2; m <= currentPeriodMonth; m += 2) {
    var period = String(rocYear) + ('0' + m).slice(-2);
    var page = 1;
    var totalPages = 1;
    do {
      var data = mcpCallTool(key, session, 'list_invoices', { period: period, page: page });
      var invoices = extractInvoices(data);
      for (var i = 0; i < invoices.length; i++) {
        fetched.push(normalizeInvoice(invoices[i], period));
      }
      totalPages = extractTotalPages(data);
      page++;
    } while (page <= totalPages);
  }

  var sheet = getOrCreateSheet();
  var existing = readExisting(sheet);
  var byNumber = {};
  existing.forEach(function (row) { byNumber[row[0]] = row; });

  var fetchedAt = Utilities.formatDate(now, 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss");
  var added = 0;
  fetched.forEach(function (inv) {
    if (!inv.invoiceNumber) return;
    if (byNumber[inv.invoiceNumber]) {
      // 已存在：保留入帳狀態/帳戶/備註，只更新抓取時間與中獎資訊
      var row = byNumber[inv.invoiceNumber];
      row[12] = inv.prizeStatus;
      row[13] = inv.prizeAmount;
      if (row[14] !== '已入帳') row[18] = buildNote(inv);
      row[19] = fetchedAt;
    } else {
      byNumber[inv.invoiceNumber] = [
        inv.invoiceNumber, inv.date, inv.time, inv.period, CATEGORY_ID, CATEGORY_NAME,
        inv.amount, inv.currency, inv.sellerTaxId, inv.sellerName, inv.sellerCategory,
        inv.items, inv.prizeStatus, inv.prizeAmount, '未入帳', '', '', '',
        buildNote(inv), fetchedAt,
      ];
      added++;
    }
  });

  // 只保留本年度紀錄（日期年份 = 今年），其餘清理
  var rows = Object.keys(byNumber).map(function (k) { return byNumber[k]; });
  var kept = rows.filter(function (row) {
    return String(row[1]).slice(0, 4) === String(year);
  });
  var removed = rows.length - kept.length;
  kept.sort(function (a, b) { return String(b[1]).localeCompare(String(a[1])); });

  sheet.clearContents();
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  if (kept.length > 0) {
    sheet.getRange(2, 1, kept.length, HEADERS.length).setValues(kept);
  }
  return { added: added, total: kept.length, removed: removed };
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
      // 日期欄若被 Sheets 轉成 Date 物件，還原為 yyyy-MM-dd
      if (row[1] instanceof Date) {
        row[1] = Utilities.formatDate(row[1], 'Asia/Taipei', 'yyyy-MM-dd');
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
  if (!data) return [];
  if (Array.isArray(data)) return data;
  var candidates = ['invoices', 'items', 'list', 'data', 'records', 'results'];
  for (var i = 0; i < candidates.length; i++) {
    if (Array.isArray(data[candidates[i]])) return data[candidates[i]];
  }
  return [];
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


/** 除錯：在 Apps Script 編輯器選 debugSync 按執行，看執行紀錄輸出 */
function debugSync() {
  var key = PropertiesService.getScriptProperties().getProperty('INVOICE_MCP_KEY');
  if (!key) throw new Error('尚未設定 INVOICE_MCP_KEY');
  var now = new Date();
  var rocYear = now.getFullYear() - 1911;
  var period = String(rocYear) + ('0' + Math.ceil((now.getMonth() + 1) / 2) * 2).slice(-2);
  var session = mcpInitialize(key);
  var data = mcpCallTool(key, session, 'list_invoices', { period: period, page: 1 });
  var invoices = extractInvoices(data);
  var info = {
    period: period,
    topLevelKeys: data && typeof data === 'object' ? Object.keys(data) : typeof data,
    invoiceCount: invoices.length,
    firstInvoiceKeys: invoices.length ? Object.keys(invoices[0]) : [],
    firstInvoiceSample: invoices.length ? JSON.stringify(invoices[0]).slice(0, 800) : '',
    paging: data && data.paging ? data.paging : null,
  };
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}
