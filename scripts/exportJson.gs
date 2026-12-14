// Tempel ke editor Apps Script LAMA (bersama Code.gs), jalankan sekali, lihat URL di Log.
function exportJson() {
  var tz = ss_().getSpreadsheetTimeZone(), out = {};
  Object.keys(SH).forEach(function (k) {
    var sh = sheet_(k); out[k] = [];
    if (!sh || sh.getLastRow() < 2) return;
    out[k] = sh.getRange(2, 1, sh.getLastRow() - 1, HEAD[k].length).getValues().map(function (r) {
      return r.map(function (v) { return (v instanceof Date) ? Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm:ss') : v; });
    });
  });
  Logger.log(DriveApp.createFile('tmmin-export.json', JSON.stringify(out), MimeType.PLAIN_TEXT).getUrl());
}
