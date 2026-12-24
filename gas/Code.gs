/**
 * TeaMIX Register と共有スプレッドシートをつなぐ。手順は docs/sheet-setup.md。
 * シートに付属させず、単独の非公開プロジェクトとして使う（付属させると、シートの編集者がキーを見られるため）。
 */
var SALES_HEAD = ['会計ID', 'イベント', '日時', '合計', '預かり', '釣り銭', '状態', '取消日時', '内容', '受信日時', 'データ（編集しない）'];
var LINES_HEAD = ['会計ID', 'イベント', '日時', '商品', '種類', '単価', '数量', '小計', 'セット内訳（1組）', '状態'];
var EVENTS_HEAD = ['イベントID（自動）', 'イベント名', '開催日'];
var ITEMS_HEAD = ['商品ID（自動）', 'イベント名', '商品名', '種類', '価格', '搬入数', '単品販売', 'セット内容（例：本A×1、本B×1）', '表紙のファイル名'];
var SALES_STATUS = 7;
var SALES_DATA = 11;
var LINES_STATUS = 10;
var ACTIVE = '有効';
var CANCELED = '取消済み';
var KINDS = { single: '単品', sharedSet: 'セット（在庫共有）', independentSet: 'セット（袋詰め済み）' };
var ROLES = { '会計': 'register', '閲覧': 'viewer' };

// ---- 準備（エディタから実行する） ----

/** 何度実行しても、記録済みの売上と発行済みのキーは変わらない。 */
function setup() {
  var book = openBook();
  DriveApp.getFolderById(idFrom(COVER_FOLDER_URL, '表紙フォルダ')).getName();
  book.setSpreadsheetTimeZone('Asia/Tokyo');
  protect(prepareSheet(book, '会計', SALES_HEAD));
  protect(prepareSheet(book, '明細', LINES_HEAD));
  var events = prepareSheet(book, 'イベント', EVENTS_HEAD);
  if (events.getLastRow() === 1) events.getRange(2, 1, 1, 3).setValues([['', 'C109', '2026/12/29']]);
  var items = prepareSheet(book, '頒布物', ITEMS_HEAD);
  items.getRange('D2:D200').setDataValidation(choices([KINDS.single, KINDS.sharedSet, KINDS.independentSet]));
  items.getRange('G2:G200').setDataValidation(choices(['する', 'しない']));

  if (!book.getSheetByName('集計')) {
    var summary = book.insertSheet('集計');
    summary.getRange('A1').setValue('イベント別売上（取消を除く）');
    summary.getRange('A2').setFormula('=IFERROR(QUERY(\'会計\'!A:J,"select B, count(A), sum(D) where G=\'有効\' group by B label B \'イベント\', count(A) \'会計数\', sum(D) \'売上\'",1),"まだ売上がありません")');
    summary.getRange('E1').setValue('商品別（取消を除く）');
    summary.getRange('E2').setFormula('=IFERROR(QUERY(\'明細\'!A:J,"select B, D, sum(G), sum(H) where J=\'有効\' group by B, D label B \'イベント\', D \'商品\', sum(G) \'数量\', sum(H) \'売上\'",1),"まだ売上がありません")');
    protect(summary);
  }
  updateMembers();
}

/** MEMBERSに合わせてキーを発行、停止し、実行ログに表示する。 */
function updateMembers() {
  var before = readMembers();
  var after = {};
  MEMBERS.forEach(function (member) {
    if (!member.name || !ROLES[member.role]) throw new Error('MEMBERSの名前と役割（会計か閲覧）を確認してください');
    if (after[member.name]) throw new Error('MEMBERSに同じ名前があります：' + member.name);
    var key = before[member.name] ? before[member.name].key : (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    after[member.name] = { role: ROLES[member.role], key: key };
  });
  PropertiesService.getScriptProperties().setProperty('MEMBERS', JSON.stringify(after));
  if (!/\/exec$/.test(WEB_APP_URL)) {
    console.log('準備ができました。デプロイした後、Settings.gsのWEB_APP_URLにURLを貼り、もう一度実行すると接続コードが表示されます。');
    return;
  }
  console.log('接続コード（本人にだけ、1人ずつ渡してください）\n' + MEMBERS.map(function (member) {
    return member.name + '（' + member.role + '）\n' + WEB_APP_URL + '#' + after[member.name].key;
  }).join('\n'));
}

function readMembers() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('MEMBERS') || '{}');
}

function idFrom(url, label) {
  var match = /\/(?:d|folders)\/([\w-]+)/.exec(url);
  if (!match) throw new Error('Settings.gsの' + label + 'のURLを確認してください');
  return match[1];
}

function openBook() {
  return SpreadsheetApp.openById(idFrom(SHEET_URL, 'スプレッドシート'));
}

function prepareSheet(book, name, head) {
  var sheet = book.getSheetByName(name) || book.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function choices(values) {
  return SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build();
}

/** 所有者とこのスクリプトだけが書けるようにする。 */
function protect(sheet) {
  if (sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length > 0) return;
  var protection = sheet.protect().setDescription('TeaMIX Registerが記録するため編集しない');
  protection.removeEditors(protection.getEditors());
  if (protection.canDomainEdit()) protection.setDomainEdit(false);
}

// ---- アプリからの受付 ----

/** 操作 → 使える役割。ここにない操作は受け付けない。 */
var ACTIONS = {
  hello: { roles: ['register', 'viewer'], run: function () { return {}; } },
  catalog: { roles: ['register', 'viewer'], locked: true, run: readCatalog },
  cover: { roles: ['register', 'viewer'], run: readCover },
  pull: { roles: ['register', 'viewer'], run: function () { return { sales: readSales() }; } },
  sync: { roles: ['register'], locked: true, run: function (request) { return { results: saveSales(request.sales) }; } },
  start: { roles: ['register'], locked: true, run: startDuty },
  end: { roles: ['register'], locked: true, run: endDuty },
};

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var request = JSON.parse(e.postData.contents);
    var member = findMember(request.key);
    if (!member) return reply({ ok: false, error: 'key' });
    var action = Object.prototype.hasOwnProperty.call(ACTIONS, request.action) ? ACTIONS[request.action] : null;
    if (!action) return reply({ ok: false, error: 'format' });
    if (action.roles.indexOf(member.role) < 0) return reply({ ok: false, error: 'role' });
    if (action.locked && !lock.tryLock(15000)) return reply({ ok: false, error: 'busy' });
    var data = action.run(request, member);
    data.member = { name: member.name, role: member.role };
    data.info = readInfo();
    if (action.locked) SpreadsheetApp.flush();
    return reply({ ok: true, data: data });
  } catch (error) {
    return reply({ ok: false, error: 'server', detail: String(error && error.message || error) });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function reply(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

function findMember(key) {
  if (typeof key !== 'string' || !key) return null;
  var members = readMembers();
  var name = Object.keys(members).filter(function (n) { return members[n].key === key; })[0];
  return name === undefined ? null : { name: name, role: members[name].role };
}

// ---- 会計担当 ----

/** { holder: { name, device, since, duty } | null, lastSyncAt: string | null, book: string }。bookは共有シートを見分けるID。 */
function readInfo() {
  var properties = PropertiesService.getScriptProperties();
  return { holder: JSON.parse(properties.getProperty('HOLDER') || 'null'), lastSyncAt: properties.getProperty('LAST_SYNC') || null, book: idFrom(SHEET_URL, 'スプレッドシート') };
}

function startDuty(request, member) {
  if (!request.device) throw new Error('端末の情報がありません');
  var holder = readInfo().holder;
  if (holder && holder.device !== request.device && !request.force) return { held: true };
  // 売上を読めることを確かめてから担当にする
  var sales = readSales();
  // 同じ端末がすでに担当なら、そのまま続ける
  if (!holder || holder.device !== request.device) {
    var next = { name: member.name, device: request.device, since: new Date().toISOString(), duty: request.duty };
    PropertiesService.getScriptProperties().setProperty('HOLDER', JSON.stringify(next));
  }
  return { held: false, sales: sales };
}

/** dutyは担当を始めるたびに変わる印。別の画面や、遅れて届いた操作で外さないために照合する。 */
function endDuty(request) {
  var holder = readInfo().holder;
  if (holder && holder.device === request.device && holder.duty === request.duty) PropertiesService.getScriptProperties().deleteProperty('HOLDER');
  return {};
}

// ---- 売上 ----

function readSales() {
  var sheet = sheetOf('会計');
  var count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  var sales = [];
  sheet.getRange(2, 1, count, SALES_DATA).getValues().forEach(function (row, index) {
    if (row[0] || row[SALES_DATA - 1]) sales.push(parseSale(row[SALES_DATA - 1], index + 2));
  });
  return sales;
}

function parseSale(json, row) {
  var sale = null;
  try { sale = JSON.parse(json); } catch (e) { /* 下でまとめて知らせる */ }
  if (!isSale(sale)) throw new Error('「会計」' + row + '行目のデータが壊れています');
  return sale;
}

function saveSales(sales) {
  if (!Array.isArray(sales) || !sales.every(function (item) { return item && isSale(item.sale); })) throw new Error('会計の形式が違います');
  var ids = {};
  sales.forEach(function (item) {
    if (ids['s:' + item.sale.id]) throw new Error('同じ会計が重複しています');
    ids['s:' + item.sale.id] = true;
  });
  var saleSheet = sheetOf('会計');
  var lineSheet = sheetOf('明細');
  var saleRows = rowsById(saleSheet, SALES_STATUS, SALES_DATA);
  var lineRows = rowsById(lineSheet, LINES_STATUS);
  var newSales = [];
  var newLines = [];
  var results = sales.map(function (item) {
    var sale = item.sale;
    var known = saleRows[sale.id];
    var saved = known && parseSale(known[0].data, known[0].row);
    if (saved && contentOf(saved) !== contentOf(sale)) return { id: sale.id, canceled: !!saved.canceledAt, conflict: true };
    // 一度取り消した会計は、遅れて届いた古い送信で戻さない
    var canceledAt = (saved && saved.canceledAt) || sale.canceledAt;
    var canceled = !!canceledAt;
    var status = canceled ? CANCELED : ACTIVE;
    if (!lineRows[sale.id]) newLines = newLines.concat(toLines(sale, item.event, status));
    else if (canceled) markCanceled(lineSheet, lineRows[sale.id], LINES_STATUS);
    if (!known) newSales.push(toSale(sale, item.event, status));
    else if (sale.canceledAt && !(known[0].status === CANCELED && saved.canceledAt)) {
      // 状態からデータまでを1回で書き、一部だけ取消になるのを防ぐ
      var row = toSale(sale, item.event, status).slice(SALES_STATUS - 1);
      saleSheet.getRange(known[0].row, SALES_STATUS, 1, row.length).setValues([row]);
    }
    return { id: sale.id, canceled: canceled, canceledAt: canceledAt };
  });

  // 明細を先に書く。途中で止まっても、会計がなければ端末が送り直す
  append(lineSheet, newLines);
  append(saleSheet, newSales);
  PropertiesService.getScriptProperties().setProperty('LAST_SYNC', new Date().toISOString());
  return results;
}

/** アプリのisSaleと同じ検査。1件でも壊れた会計が入ると、全員が売上を読めなくなるため。 */
function isSale(sale) {
  function count(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n && n >= 0 && n <= 9007199254740991; }
  function str(s) { return typeof s === 'string'; }
  function date(s) { return str(s) && !isNaN(Date.parse(s)); }
  if (!sale || !str(sale.id) || !sale.id || !str(sale.eventId) || !date(sale.at)) return false;
  if (sale.canceledAt !== undefined && !date(sale.canceledAt)) return false;
  if (!count(sale.total) || !count(sale.received) || !count(sale.change) || !Array.isArray(sale.lines) || sale.lines.length === 0) return false;
  var valid = sale.lines.every(function (line) {
    return line && str(line.productId) && str(line.name) && str(line.kind) && Object.prototype.hasOwnProperty.call(KINDS, line.kind)
      && count(line.unitPrice) && count(line.qty) && line.qty > 0
      && Array.isArray(line.components) && line.components.every(function (part) {
        return part && str(part.productId) && str(part.name) && count(part.qty) && part.qty > 0;
      });
  });
  return valid && sale.change === sale.received - sale.total
    && sale.total === sale.lines.reduce(function (sum, line) { return sum + line.unitPrice * line.qty; }, 0);
}

/** 取消以外の内容。項目の並び順には左右されない。 */
function contentOf(sale) {
  return JSON.stringify([sale.eventId, sale.at, sale.total, sale.received, sale.change, sale.lines.map(function (line) {
    return [line.productId, line.name, line.kind, line.unitPrice, line.qty, line.components.map(function (part) { return [part.productId, part.name, part.qty]; })];
  })]);
}

/** 会計ID → [{ row, status, data }]。並べ替えられていても行を見つけられる。 */
function rowsById(sheet, statusColumn, dataColumn) {
  var found = {};
  var count = sheet.getLastRow() - 1;
  if (count < 1) return found;
  sheet.getRange(2, 1, count, dataColumn || statusColumn).getValues().forEach(function (values, index) {
    var id = values[0];
    if (!id) return;
    (found[id] = found[id] || []).push({ row: index + 2, status: values[statusColumn - 1], data: dataColumn && values[dataColumn - 1] });
  });
  return found;
}

function markCanceled(sheet, rows, statusColumn) {
  rows.forEach(function (item) {
    if (item.status !== CANCELED) sheet.getRange(item.row, statusColumn).setValues([[CANCELED]]);
  });
}

function toSale(sale, event, status) {
  var summary = sale.lines.map(function (line) { return line.name + '×' + line.qty; }).join('、');
  return [text(sale.id), text(event), time(sale.at), sale.total, sale.received, sale.change, status, time(sale.canceledAt), text(summary), time(new Date()), JSON.stringify(sale)];
}

function toLines(sale, event, status) {
  return sale.lines.map(function (line) {
    var parts = line.components.map(function (part) { return part.name + '×' + part.qty; }).join('、');
    return [text(sale.id), text(event), time(sale.at), text(line.name), KINDS[line.kind] || text(line.kind), line.unitPrice, line.qty, line.unitPrice * line.qty, text(parts), status];
  });
}

// ---- 頒布物 ----

/** 値の検査はアプリ側で行う。ここでは空のIDだけを埋めて返す。 */
function readCatalog() {
  var events = tableRows(sheetOf('イベント'), EVENTS_HEAD.length, 1);
  var items = tableRows(sheetOf('頒布物'), ITEMS_HEAD.length, 2);
  fillIds(sheetOf('イベント'), events, 1);
  fillIds(sheetOf('頒布物'), items, 2);
  var covers = [];
  var files = DriveApp.getFolderById(idFrom(COVER_FOLDER_URL, '表紙フォルダ')).getFiles();
  while (files.hasNext()) {
    var file = files.next();
    if (/^image\//.test(file.getMimeType())) covers.push({ id: file.getId(), name: file.getName(), updated: file.getLastUpdated().toISOString() });
  }
  return {
    events: events.map(function (r) { return { row: r.row, id: r.cells[0], name: r.cells[1], date: r.cells[2] }; }),
    items: items.map(function (r) {
      var c = r.cells;
      return { row: r.row, id: c[0], event: c[1], name: c[2], kind: c[3], price: c[4], broughtIn: c[5], sellable: c[6], parts: c[7], cover: c[8] };
    }),
    covers: covers,
  };
}

/** 名前の列が空の行を除いて、文字列として読む。 */
function tableRows(sheet, width, nameIndex) {
  var count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  return sheet.getRange(2, 1, count, width).getValues().map(function (values, index) {
    return { row: index + 2, cells: values.map(cell) };
  }).filter(function (item) { return item.cells[nameIndex] !== ''; });
}

function cell(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') return Utilities.formatDate(value, 'Asia/Tokyo', 'yyyy-MM-dd');
  return String(value == null ? '' : value).trim();
}

/** 同じ名前の行には同じIDを付ける。 */
function fillIds(sheet, rows, nameIndex) {
  var known = {};
  rows.forEach(function (item) {
    if (item.cells[0] && !known['n:' + item.cells[nameIndex]]) known['n:' + item.cells[nameIndex]] = item.cells[0];
  });
  rows.forEach(function (item) {
    if (item.cells[0]) return;
    var name = 'n:' + item.cells[nameIndex];
    known[name] = known[name] || 'p-' + Utilities.getUuid();
    item.cells[0] = known[name];
    sheet.getRange(item.row, 1).setValues([[item.cells[0]]]);
  });
}

/** 「表紙」フォルダの中の画像だけを返す。 */
function readCover(request) {
  var files = DriveApp.getFolderById(idFrom(COVER_FOLDER_URL, '表紙フォルダ')).getFiles();
  while (files.hasNext()) {
    var file = files.next();
    if (file.getId() !== request.id) continue;
    if (!/^image\//.test(file.getMimeType())) break;
    if (file.getSize() > 15 * 1024 * 1024) throw new Error('画像が大きすぎます（15MBまで）');
    return { type: file.getMimeType(), base64: Utilities.base64Encode(file.getBlob().getBytes()) };
  }
  throw new Error('表紙の画像が見つかりません');
}

// ---- 共通 ----

function sheetOf(name) {
  var sheet = openBook().getSheetByName(name);
  if (!sheet) throw new Error('「' + name + '」シートがありません。setupを実行してください');
  return sheet;
}

function append(sheet, rows) {
  if (rows.length > 0) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function time(value) {
  return value ? Utilities.formatDate(new Date(value), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss') : '';
}

/** 数式として解釈される文字で始まるときは、文字として書く。 */
function text(value) {
  var s = String(value == null ? '' : value);
  return /^[=+\-@']/.test(s) ? "'" + s : s;
}
