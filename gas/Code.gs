/**
 * TeaMIX Register の売上を、このスプレッドシートに記録する。
 * 最初に setup を1回実行してから「ウェブアプリ」としてデプロイする。手順は docs/sheet-setup.md。
 * 秘密キーはこのファイルに書かない。
 *
 * @OnlyCurrentDoc
 */
var SALES_HEAD = ['会計ID', 'イベント', '日時', '合計', '預かり', '釣り銭', '状態', '取消日時', '内容', '受信日時'];
var LINES_HEAD = ['会計ID', 'イベント', '日時', '商品', '種類', '単価', '数量', '小計', 'セット内訳（1組）', '状態'];
var SALES_STATUS = 7;
var LINES_STATUS = 10;
var ACTIVE = '有効';
var CANCELED = '取消済み';
var KINDS = { single: '単品', sharedSet: 'セット（在庫共有）', independentSet: 'セット（袋詰め済み）' };

/** 何度実行しても、記録済みの売上と秘密キーは変わらない。 */
function setup() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  book.setSpreadsheetTimeZone('Asia/Tokyo');
  prepareSheet(book, '会計', SALES_HEAD);
  prepareSheet(book, '明細', LINES_HEAD);

  if (!book.getSheetByName('集計')) {
    var summary = book.insertSheet('集計');
    summary.getRange('A1').setValue('イベント別売上（取消を除く）');
    summary.getRange('A2').setFormula('=IFERROR(QUERY(\'会計\'!A:J,"select B, count(A), sum(D) where G=\'有効\' group by B label B \'イベント\', count(A) \'会計数\', sum(D) \'売上\'",1),"まだ売上がありません")');
    summary.getRange('E1').setValue('商品別（取消を除く）');
    summary.getRange('E2').setFormula('=IFERROR(QUERY(\'明細\'!A:J,"select B, D, sum(G), sum(H) where J=\'有効\' group by B, D label B \'イベント\', D \'商品\', sum(G) \'数量\', sum(H) \'売上\'",1),"まだ売上がありません")');
  }

  var properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty('KEY')) properties.setProperty('KEY', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  var connect = book.getSheetByName('接続設定') || book.insertSheet('接続設定');
  connect.getRange('A1:B3').setValues([
    ['秘密キー', properties.getProperty('KEY')],
    ['ウェブアプリのURL', connect.getRange('B2').getValue() || '（デプロイ後に表示されるURLをここへ貼る）'],
    ['注意', 'このシートは誰とも共有しないでください'],
  ]);
}

function prepareSheet(book, name, head) {
  var sheet = book.getSheetByName(name) || book.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
}

/** キーが漏れたときに実行する。以前のキーは使えなくなる。 */
function resetKey() {
  PropertiesService.getScriptProperties().deleteProperty('KEY');
  setup();
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var request = JSON.parse(e.postData.contents);
    var key = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!key || request.key !== key) return reply({ ok: false, error: 'key' });
    if (request.ping) return reply({ ok: true, results: [] });
    if (!Array.isArray(request.sales)) return reply({ ok: false, error: 'format' });
    if (!lock.tryLock(15000)) return reply({ ok: false, error: 'busy' });
    var results = saveSales(request.sales);
    SpreadsheetApp.flush();
    return reply({ ok: true, results: results });
  } catch (error) {
    return reply({ ok: false, error: 'server', detail: String(error) });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function reply(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

function saveSales(sales) {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var saleSheet = book.getSheetByName('会計');
  var lineSheet = book.getSheetByName('明細');
  if (!saleSheet || !lineSheet) throw new Error('「会計」または「明細」シートがありません');

  var saleRows = rowsById(saleSheet, SALES_STATUS);
  var lineRows = rowsById(lineSheet, LINES_STATUS);
  var newSales = [];
  var newLines = [];
  var results = sales.map(function (sale) {
    var known = saleRows[sale.id];
    // 一度取り消した会計は、遅れて届いた古い送信で戻さない
    var canceled = !!sale.canceledAt || (!!known && known[0].status === CANCELED);
    var status = canceled ? CANCELED : ACTIVE;
    if (!lineRows[sale.id]) newLines = newLines.concat(toLines(sale, status));
    else if (canceled) markCanceled(lineSheet, lineRows[sale.id], LINES_STATUS);
    if (!known) newSales.push(toSale(sale, status));
    else if (canceled && known[0].status !== CANCELED) {
      markCanceled(saleSheet, known, SALES_STATUS);
      saleSheet.getRange(known[0].row, SALES_STATUS + 1).setValues([[time(sale.canceledAt)]]);
    }
    return { id: sale.id, canceled: canceled };
  });

  // 明細を先に書く。途中で止まっても、会計がなければ端末が送り直す
  append(lineSheet, newLines);
  append(saleSheet, newSales);
  return results;
}

/** 会計ID → [{ row, status }]。並べ替えられていても行を見つけられる。 */
function rowsById(sheet, statusColumn) {
  var found = {};
  var count = sheet.getLastRow() - 1;
  if (count < 1) return found;
  sheet.getRange(2, 1, count, statusColumn).getValues().forEach(function (values, index) {
    var id = values[0];
    if (!id) return;
    (found[id] = found[id] || []).push({ row: index + 2, status: values[statusColumn - 1] });
  });
  return found;
}

function markCanceled(sheet, rows, statusColumn) {
  rows.forEach(function (item) {
    if (item.status !== CANCELED) sheet.getRange(item.row, statusColumn).setValues([[CANCELED]]);
  });
}

function append(sheet, rows) {
  if (rows.length > 0) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function toSale(sale, status) {
  var summary = sale.lines.map(function (line) { return line.name + '×' + line.qty; }).join('、');
  return [text(sale.id), text(sale.event), time(sale.at), sale.total, sale.received, sale.change, status, time(sale.canceledAt), text(summary), time(new Date())];
}

function toLines(sale, status) {
  return sale.lines.map(function (line) {
    var parts = line.components.map(function (part) { return part.name + '×' + part.qty; }).join('、');
    return [text(sale.id), text(sale.event), time(sale.at), text(line.name), KINDS[line.kind] || text(line.kind), line.unitPrice, line.qty, line.unitPrice * line.qty, text(parts), status];
  });
}

function time(value) {
  return value ? Utilities.formatDate(new Date(value), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss') : '';
}

/** 数式として解釈される文字で始まるときは、文字として書く。 */
function text(value) {
  var s = String(value == null ? '' : value);
  return /^[=+\-@']/.test(s) ? "'" + s : s;
}
