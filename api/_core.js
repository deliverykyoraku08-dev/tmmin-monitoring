'use strict';
const admin = require('firebase-admin');
const crypto = require('crypto');

function fixKey_(k) {
  k = String(k || '').trim().replace(/^["']|["']$/g, '');
  k = k.replace(/\\n/g, '\n');
  const m = k.match(/-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----/);
  if (!m) throw new Error('private key tidak lengkap: tidak ada BEGIN/END PRIVATE KEY');
  const body = m[1].replace(/\s/g, '');
  return '-----BEGIN PRIVATE KEY-----\n' + body.match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
}

if (!admin.apps.length) {
  let sa = null;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT); }
    catch (e) { throw new Error('FIREBASE_SERVICE_ACCOUNT bukan JSON yang valid (tempel seluruh isi file, dari { sampai })'); }
  }
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: String((sa && sa.project_id) || process.env.FIREBASE_PROJECT_ID || '').trim(),
      clientEmail: String((sa && sa.client_email) || process.env.FIREBASE_CLIENT_EMAIL || '').trim(),
      privateKey: fixKey_((sa && sa.private_key) || process.env.FIREBASE_PRIVATE_KEY)
    })
  });
}
const db = admin.firestore();
const FB_URL = 'https://console.firebase.google.com/project/' + (process.env.FIREBASE_PROJECT_ID || '') + '/firestore';

const HEAD = {
  ORDER: ['Manifest', 'Dock', 'OrderNo', 'PartNo', 'Unique', 'SNP', 'Pcs', 'Kbn', 'Supplier', 'PartName', 'DepartureKBI', 'PLane', 'Cycle', 'UNIQ'],
  INTACS: ['OrderNo', 'OrderDate', 'ItemNo', 'InventoryName', 'PartNo', 'OrderQty', 'ReceivedQty', 'RemainQty', 'DONo', 'DODate', 'OrderRef', 'StatusDO'],
  MASTER: ['Dock', 'IDInv', 'PartNo', 'PartName', 'Uniq'],
  DO: ['Scope', 'Date', 'Dock', 'Cycle', 'DONo', 'UpdatedAt'],
  CLOSING: ['YM', 'FileName', 'InvoiceNo', 'Manifest', 'GRDate', 'PONumber', 'PartNo', 'PartName', 'Dock', 'Qty', 'Price', 'Amount'],
  BALANCE: ['YM', 'FileName', 'DONo', 'DelDate', 'OrderRef', 'IDInv', 'PartName', 'Qty', 'Price', 'ARUp', 'VarUp', 'Amount', 'ARAmount', 'ARTotal', 'Total'],
  USERS: ['Username', 'Name', 'Role', 'Active', 'Salt', 'PassHash', 'UpdatedAt']
};

const SEED_MASTER = [
  ['43', '500855', '177500L12000', 'INLET ASSY AIR CLEANER', '136H'],
  ['43', '501053', '87201KK01000', 'DUCT SUB-ASSY AIR', '390K'],
  ['43', '501054', '87201KK02000', 'DUCT SUB-ASSY AIR', '391K'],
  ['43', '501055', '87202KK01000', 'DUCT SUB-ASSY AIR RR', '392K'],
  ['43', '501167', '55453VT01000', 'PAD INSTRUMENT PANEL SAFETY NO.1', '160F'],
  ['43', '501168', '55454VT01000', 'PAD INSTRUMENT PANEL SAFETY NO.2', '161F'],
  ['43', '501172', '88566VT03000', 'DUCT COOLER AIR NO.1', '162F'],
  ['43', '501173', '88566VT14000', 'DUCT COOLER AIR NO.1', '163F'],
  ['43', '501178', '88566VT20000', 'DUCT COOLER AIR NO.1', '164F'],
  ['47', '501169', '58410VT010C0', 'BOARD ASSY DECK', '709F'],
  ['51', '501131', '55086BZ31000', 'DUCT SUB-ASSY EVAP TO REGISTER CTR', 'T341'],
  ['51', '501132', '55086BZ32000', 'DUCT SUB-ASSY EVAP TO REGISTER CTR', 'T342'],
  ['53', '501130', '16470BZ30000', 'RESERVE TANK ASSY RADIATOR', 'T032'],
  ['53', '500963', '550840D23000', 'DUCT S/A HEATER TO REGISTER NO.1 NEW', 'G620'],
  ['53', '500967', '550850D18000', 'DUCT S/A HEATER TO REGISTER NO.2 NEW', 'G622'],
  ['53', '500971', '558700D05000', 'DUCT ASSY HEATER TO REGISTER NEW', 'G687'],
  ['C1', '500876', '55086BZ22000', 'DUCT SUB-ASSY HEATER TO REGISTER CTR', 'B177'],
  ['C3', '500877', '17751BZ11000', 'INLET AIR CLEANER', 'B030'],
  ['53', '501212', '62627BZ030C1', 'COVER SIDE TRIM, RH', 'R456'],
  ['53', '501211', '62628BZ010C1', 'COVER SIDE TRIM, LH', 'R457'],
  ['', '500972', '558700D12000', 'DUCT ASSY HEATER TO REGISTER NEW', 'G688']
];

/* ===================== VERSI & CACHE (memori instance) ===================== */

let CUR = {};
const MEM = {};

async function syncVer_() {
  const s = await db.doc('meta/ver').get();
  CUR = s.exists ? s.data() : {};
}
async function bump_(key) {
  const v = Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  CUR[key] = v;
  await db.doc('meta/ver').set({ [key]: v }, { merge: true });
}
const ck_ = deps => deps.map(d => CUR[d] || '0').join('|');
function cget_(name, deps) { const e = MEM[name]; return e && e.k === ck_(deps) ? e.v : null; }
function cput_(name, deps, v) { MEM[name] = { k: ck_(deps), v: v }; return v; }

/* ===================== LAYER TABEL (pengganti Sheets) ===================== */

const colRef = key => db.collection('t_' + key);
const cid = i => 'c' + String(i).padStart(6, '0');

function splitChunks_(rows) {
  const out = []; let cur = [], size = 0;
  rows.forEach(r => {
    const len = JSON.stringify(r).length + 1;
    if (cur.length && (size + len > 700000 || cur.length >= 3000)) { out.push(cur); cur = []; size = 0; }
    cur.push(r); size += len;
  });
  if (cur.length) out.push(cur);
  return out;
}

async function readChunks_(key) {
  const snap = await colRef(key).get();
  return snap.docs
    .map(d => ({ id: d.id, rows: JSON.parse(d.data().json) }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

async function readTableFresh_(key) {
  const out = [];
  (await readChunks_(key)).forEach(c => { for (let i = 0; i < c.rows.length; i++) out.push(c.rows[i]); });
  return out;
}

async function readTable_(key) {
  const hit = cget_('raw_' + key, [key]); if (hit) return hit;
  return cput_('raw_' + key, [key], await readTableFresh_(key));
}

async function commitDocs_(sets, dels) {
  let batch = db.batch(), bytes = 0, n = 0;
  const flush = async () => { if (n) { await batch.commit(); batch = db.batch(); bytes = 0; n = 0; } };
  for (const [ref, data] of sets) {
    batch.set(ref, data); bytes += data.json.length; n++;
    if (bytes > 6000000 || n >= 400) await flush();
  }
  for (const ref of dels) { batch.delete(ref); n++; if (n >= 400) await flush(); }
  await flush();
}

async function writeAll_(key, rows) {
  const col = colRef(key);
  const chunks = splitChunks_(rows || []);
  const sets = chunks.map((c, i) => [col.doc(cid(i)), { json: JSON.stringify(c), n: c.length }]);
  const keep = new Set(chunks.map((c, i) => cid(i)));
  const old = await col.listDocuments();
  await commitDocs_(sets, old.filter(d => !keep.has(d.id)));
  await bump_(key);
}

async function appendRows_(key, rows) {
  if (!rows.length) return;
  const col = colRef(key);
  const refs = await col.listDocuments();
  let startIdx = 0, base = [];
  if (refs.length) {
    refs.sort((a, b) => (a.id < b.id ? -1 : 1));
    const lastRef = refs[refs.length - 1];
    startIdx = Number(lastRef.id.slice(1));
    base = JSON.parse((await lastRef.get()).data().json);
  }
  const chunks = splitChunks_(base.concat(rows));
  await commitDocs_(chunks.map((c, i) => [col.doc(cid(startIdx + i)), { json: JSON.stringify(c), n: c.length }]), []);
  await bump_(key);
}

/** fn(row) → true bila baris diubah (mutasi in-place). Hanya chunk yang berubah ditulis ulang. */
async function updateRows_(key, fn) {
  const col = colRef(key);
  const chunks = await readChunks_(key);
  const sets = []; let changed = 0;
  chunks.forEach(c => {
    let ch = false;
    c.rows.forEach(r => { if (fn(r)) { ch = true; changed++; } });
    if (ch) sets.push([col.doc(c.id), { json: JSON.stringify(c.rows), n: c.rows.length }]);
  });
  if (sets.length) { await commitDocs_(sets, []); await bump_(key); }
  return changed;
}

async function withLock_(fn) {
  const ref = db.doc('meta/lock'), id = crypto.randomUUID(), t0 = Date.now();
  for (;;) {
    const ok = await db.runTransaction(async tx => {
      const s = await tx.get(ref), now = Date.now();
      if (s.exists && s.data().exp > now) return false;
      tx.set(ref, { id: id, exp: now + 60000 });
      return true;
    });
    if (ok) break;
    if (Date.now() - t0 > 30000) throw new Error('Server sibuk, coba lagi sebentar.');
    await new Promise(r => setTimeout(r, 300));
  }
  try { return await fn(); }
  finally { await ref.delete().catch(() => {}); }
}

/* ===================== UTIL ===================== */

function nowStr_() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function normCell_(val, isDateTime) {
  if (val === null || val === undefined || val === '') return '';
  if (Object.prototype.toString.call(val) === '[object Date]' && !isNaN(val.getTime())) {
    const iso = new Date(val.getTime() + 7 * 3600 * 1000).toISOString();
    return isDateTime ? iso.slice(0, 10) + ' ' + iso.slice(11, 19) : iso.slice(0, 10);
  }
  var serial = null;
  if (typeof val === 'number' && val > 20000 && val < 100000) {
    serial = val;
  } else if (typeof val === 'string' && /^\d{5}(\.\d+)?$/.test(val.trim())) {
    var n = Number(val.trim());
    if (n > 20000 && n < 100000) serial = n;
  }
  if (serial !== null) {
    var iso2 = new Date(Math.round((serial - 25569) * 86400) * 1000).toISOString();
    var dtPart = iso2.slice(0, 10);
    if (!isDateTime) return dtPart;
    return dtPart + ' ' + iso2.slice(11, 19);
  }
  var s = String(val).trim();
  var m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    var ymd = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    if (!isDateTime) return ymd;
    if (!m[4]) return ymd + ' 00:00:00';
    var hh = ('0' + m[4]).slice(-2);
    var ssPart = m[6] ? ('0' + m[6]).slice(-2) : '00';
    return ymd + ' ' + hh + ':' + m[5] + ':' + ssPart;
  }
  var dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmy) {
    var ymd2 = dmy[3] + '-' + ('0' + dmy[2]).slice(-2) + '-' + ('0' + dmy[1]).slice(-2);
    if (!isDateTime) return ymd2;
    if (!dmy[4]) return ymd2 + ' 00:00:00';
    var hh2 = ('0' + dmy[4]).slice(-2);
    var ssPart2 = dmy[6] ? ('0' + dmy[6]).slice(-2) : '00';
    return ymd2 + ' ' + hh2 + ':' + dmy[5] + ':' + ssPart2;
  }
  return s;
}

/* ===================== SETUP ===================== */

let SETUP_DONE = false;
async function setup_() {
  if (SETUP_DONE) return;
  const ref = db.doc('meta/setup');
  if (!(await ref.get()).exists) {
    if (!(await readTableFresh_('MASTER')).length) await appendRows_('MASTER', SEED_MASTER);
    if (!(await readTableFresh_('USERS')).length) {
      const salt = crypto.randomUUID();
      await appendRows_('USERS', [['admin', 'Administrator', 'admin', '1', salt, hashPass_('admin123', salt), nowStr_()]]);
    }
    await ref.set({ at: nowStr_() });
  }
  SETUP_DONE = true;
}

/* ===================== AUTENTIKASI & ROLE ===================== */

const ADMIN_ONLY_FN = {
  getClosingBaseData: true, getClosingInvoiceSaved: true, saveClosingInvoice: true,
  getBalanceBaseData: true, getBalanceFileSaved: true, saveBalanceFile: true, updateBalanceArup: true,
  listUsers: true, saveUser: true, deleteUser: true
};

function hashPass_(pw, salt) {
  return crypto.createHash('sha256').update(salt + ':' + pw, 'utf8').digest('hex');
}

const SESSION_TTL = 12 * 3600 * 1000;
function sign_(payload) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update(payload).digest('hex');
}
function makeToken_(username) {
  const payload = Buffer.from(username + '|' + (Date.now() + SESSION_TTL)).toString('base64url');
  return payload + '.' + sign_(payload);
}
function verifyToken_(token) {
  if (!token || typeof token !== 'string' || !process.env.SESSION_SECRET) return null;
  const p = token.split('.');
  if (p.length !== 2) return null;
  const good = sign_(p[0]);
  if (p[1].length !== good.length || !crypto.timingSafeEqual(Buffer.from(p[1]), Buffer.from(good))) return null;
  const parts = Buffer.from(p[0], 'base64url').toString().split('|');
  if (Number(parts[1]) < Date.now()) return null;
  return parts[0];
}

async function loadUsers_() {
  const hit = cget_('users', ['USERS']); if (hit) return hit;
  await setup_();
  const list = (await readTableFresh_('USERS'))
    .filter(r => String(r[0]).trim() !== '')
    .map(r => ({
      username: String(r[0]).trim().toLowerCase(),
      name: String(r[1]).trim(),
      role: String(r[2]).trim() === 'admin' ? 'admin' : 'user',
      active: String(r[3]).trim() === '1' || String(r[3]).trim().toLowerCase() === 'true',
      salt: String(r[4]).trim(),
      passHash: String(r[5]).trim(),
      updatedAt: normCell_(r[6], true)
    }));
  return cput_('users', ['USERS'], list);
}

async function login(username, password) {
  await setup_();
  var u = String(username || '').trim().toLowerCase();
  var p = String(password || '');
  if (!u || !p) throw new Error('Username dan password wajib diisi.');
  var users = await loadUsers_();
  var found = users.find(x => x.username === u) || null;
  if (!found || hashPass_(p, found.salt) !== found.passHash) throw new Error('Username atau password salah.');
  if (!found.active) throw new Error('Akun ini dinonaktifkan. Hubungi Administrator.');
  return {
    token: makeToken_(found.username),
    defaultPw: (found.username === 'admin' && p === 'admin123'),
    user: { username: found.username, name: found.name || found.username, role: found.role }
  };
}

async function logout() { return { ok: true }; }

async function checkSession_(token) {
  const uname = verifyToken_(token);
  if (!uname) throw new Error('SESSION_EXPIRED');
  const found = (await loadUsers_()).find(x => x.username === uname);
  if (!found || !found.active) throw new Error('SESSION_EXPIRED');
  return { username: found.username, name: found.name || found.username, role: found.role };
}

async function rpc(token, fnName, args) {
  const user = await checkSession_(token);
  if (!Object.prototype.hasOwnProperty.call(FNS, fnName)) throw new Error('Fungsi tidak diizinkan: ' + fnName);
  if (ADMIN_ONLY_FN[fnName] && user.role !== 'admin') throw new Error('Akses ditolak: menu ini khusus Administrator.');
  var callArgs = Array.isArray(args) ? args.slice() : [];
  if (fnName === 'whoami' || fnName === 'changeMyPassword' || fnName === 'deleteUser') callArgs.unshift(user);
  return await FNS[fnName].apply(null, callArgs);
}

async function whoami(user) { return user; }

async function changeMyPassword(user, oldPw, newPw) {
  oldPw = String(oldPw || ''); newPw = String(newPw || '');
  if (newPw.length < 6) throw new Error('Password baru minimal 6 karakter.');
  return withLock_(async () => {
    let found = false;
    await updateRows_('USERS', r => {
      if (String(r[0]).trim().toLowerCase() !== user.username) return false;
      found = true;
      if (hashPass_(oldPw, String(r[4]).trim()) !== String(r[5]).trim()) throw new Error('Password lama tidak sesuai.');
      const newSalt = crypto.randomUUID();
      r[4] = newSalt; r[5] = hashPass_(newPw, newSalt); r[6] = nowStr_();
      return true;
    });
    if (!found) throw new Error('User tidak ditemukan.');
    return { ok: true };
  });
}

async function listUsers() {
  return (await loadUsers_()).map(u => ({ username: u.username, name: u.name, role: u.role, active: u.active, updatedAt: u.updatedAt }));
}

async function saveUser(payload) {
  var uname = String(payload.username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(uname)) throw new Error('Username 3-30 karakter (huruf kecil, angka, titik, underscore, strip).');
  var name = String(payload.name || '').trim() || uname;
  var role = payload.role === 'admin' ? 'admin' : 'user';
  var active = payload.active ? '1' : '0';
  var pw = String(payload.password || '');
  return withLock_(async () => {
    const rows = await readTableFresh_('USERS');
    const idx = rows.findIndex(r => String(r[0]).trim().toLowerCase() === uname);
    if (payload.isNew) {
      if (idx >= 0) throw new Error('Username "' + uname + '" sudah terdaftar.');
      if (pw.length < 6) throw new Error('Password minimal 6 karakter.');
      const salt = crypto.randomUUID();
      await appendRows_('USERS', [[uname, name, role, active, salt, hashPass_(pw, salt), nowStr_()]]);
    } else {
      if (idx < 0) throw new Error('User tidak ditemukan.');
      var curSalt = String(rows[idx][4]).trim(), curHash = String(rows[idx][5]).trim();
      if (pw !== '') {
        if (pw.length < 6) throw new Error('Password baru minimal 6 karakter.');
        curSalt = crypto.randomUUID(); curHash = hashPass_(pw, curSalt);
      }
      await updateRows_('USERS', r => {
        if (String(r[0]).trim().toLowerCase() !== uname) return false;
        r[1] = name; r[2] = role; r[3] = active; r[4] = curSalt; r[5] = curHash; r[6] = nowStr_();
        return true;
      });
    }
    return { ok: true };
  });
}

async function deleteUser(me, username) {
  var uname = String(username || '').trim().toLowerCase();
  if (me && uname === me.username) throw new Error('Tidak dapat menghapus akun Anda sendiri.');
  return withLock_(async () => {
    const rows = await readTableFresh_('USERS');
    const left = rows.filter(r => String(r[0]).trim().toLowerCase() !== uname);
    if (left.length === rows.length) throw new Error('User tidak ditemukan.');
    await writeAll_('USERS', left);
    return { ok: true };
  });
}

/* ===================== STATUS & BOOT ===================== */

async function getInit() {
  await setup_();
  var master = await loadMaster_(), orders = await loadOrders_(), intacs = await loadIntacs_();
  var months = {};
  orders.forEach(o => { var k = o.dt.slice(0, 7); months[k] = (months[k] || 0) + 1; });
  var iMonths = {};
  intacs.forEach(o => { var k = o.dt.slice(0, 7); iMonths[k] = (iMonths[k] || 0) + 1; });
  var allMonths = Object.keys(Object.assign({}, months, iMonths)).sort();
  var latestYm = allMonths.length ? allMonths[allMonths.length - 1] : '';
  var monthData = null;
  if (latestYm) {
    monthData = computeMonth_(master, orders, intacs, latestYm);
    monthData.doDay = (await loadDo_()).filter(e => e.scope === 'DAY' && e.dt.slice(0, 7) === latestYm);
  }
  return {
    status: { orderRows: orders.length, intacsRows: intacs.length, masterRows: master.length, orderMonths: months, intacsMonths: iMonths, url: FB_URL },
    ym: latestYm,
    month: monthData
  };
}

async function getStatus() {
  await setup_();
  var orders = await loadOrders_(), intacs = await loadIntacs_();
  var months = {};
  orders.forEach(o => { var k = o.dt.slice(0, 7); months[k] = (months[k] || 0) + 1; });
  var iMonths = {};
  intacs.forEach(o => { var k = o.dt.slice(0, 7); iMonths[k] = (iMonths[k] || 0) + 1; });
  return { orderRows: orders.length, intacsRows: intacs.length, masterRows: (await loadMaster_()).length, orderMonths: months, intacsMonths: iMonths, url: FB_URL };
}

/* ===================== LOAD DATA ===================== */

async function loadMaster_() {
  var hit = cget_('master', ['MASTER']); if (hit) return hit;
  return cput_('master', ['MASTER'], (await readTable_('MASTER'))
    .filter(r => String(r[2]).trim() !== '')
    .map(r => ({ dock: String(r[0]).trim(), id: String(r[1]).trim(), part: String(r[2]).trim(), name: String(r[3]).trim(), uniq: String(r[4]).trim() })));
}

async function loadOrders_() {
  var hit = cget_('orders', ['ORDER']); if (hit) return hit;
  return cput_('orders', ['ORDER'], (await readTable_('ORDER'))
    .map(r => ({ dock: String(r[1]).trim(), part: String(r[3]).trim(), qty: Number(r[6]) || 0, cycle: Number(r[12]) || 0, dt: normCell_(r[10], true) }))
    .filter(r => r.part !== '' && r.qty > 0 && /^\d{4}-\d{2}-\d{2}/.test(r.dt)));
}

async function loadIntacs_() {
  var hit = cget_('intacs', ['INTACS']); if (hit) return hit;
  return cput_('intacs', ['INTACS'], (await readTable_('INTACS'))
    .map(r => ({ id: String(r[2]).trim(), qty: Number(r[6]) || 0, dono: String(r[8]).trim(), dt: normCell_(r[9], false) }))
    .filter(r => r.id !== '' && /^\d{4}-\d{2}-\d{2}$/.test(r.dt)));
}

async function loadDo_() {
  var hit = cget_('do', ['DO']); if (hit) return hit;
  return cput_('do', ['DO'], (await readTable_('DO'))
    .filter(r => String(r[4]).trim() !== '')
    .map(r => ({ scope: String(r[0]).trim(), dt: normCell_(r[1], false), dock: String(r[2]).trim(), cycle: String(r[3]).trim(), no: String(r[4]).trim() })));
}

/* ===================== API UI ===================== */

async function getMonthData(ym) {
  var res = computeMonth_(await loadMaster_(), await loadOrders_(), await loadIntacs_(), ym);
  res.doDay = (await loadDo_()).filter(e => e.scope === 'DAY' && e.dt.slice(0, 7) === ym);
  return res;
}

async function getDailyData(ymd) {
  var res = computeDaily_(await loadMaster_(), await loadOrders_(), await loadIntacs_(), ymd);
  res.doInput = (await loadDo_()).filter(e => e.scope === 'DOCK' && e.dt === ymd);
  return res;
}

/* ===================== NO DO ===================== */

async function saveDo(scope, dt, dock, cycle, no) {
  if (scope !== 'DAY' && scope !== 'DOCK') throw new Error('Scope tidak dikenal: ' + scope);
  dt = String(dt || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) throw new Error('Tanggal tidak valid: ' + dt);
  dock = scope === 'DAY' ? '' : String(dock || '').trim();
  cycle = scope === 'DAY' ? '' : String(cycle || '').trim();
  no = String(no == null ? '' : no).trim();
  await setup_();
  return withLock_(async () => {
    const now = nowStr_();
    const match = r => String(r[0]).trim() === scope && normCell_(r[1], false) === dt &&
      String(r[2]).trim() === dock && String(r[3]).trim() === cycle;
    if (no === '') {
      const rows = await readTableFresh_('DO');
      const left = rows.filter(r => !match(r));
      if (left.length !== rows.length) await writeAll_('DO', left);
    } else {
      const n = await updateRows_('DO', r => { if (!match(r)) return false; r[4] = no; r[5] = now; return true; });
      if (!n) await appendRows_('DO', [[scope, dt, dock, cycle, no, now]]);
    }
    return { ok: true };
  });
}

async function getRekapDetail(ym) {
  var deps = ['MASTER', 'ORDER', 'INTACS', 'DO'];
  var hit = cget_('rekap_' + ym, deps); if (hit) return hit;
  return cput_('rekap_' + ym, deps, await getRekapDetailRaw_(ym));
}

async function getRekapDetailRaw_(ym) {
  var master = await loadMaster_();
  var rawOrders = await readTable_('ORDER');
  var intacs = await loadIntacs_();
  var dos = (await loadDo_()).filter(e => e.dt.slice(0, 7) === ym);

  var masterByPart = {};
  master.forEach(m => { masterByPart[m.part] = m; });

  var doDockMap = {}, doDayMap = {};
  dos.forEach(e => {
    if (e.scope === 'DOCK') doDockMap[e.dt + '|' + e.dock + '|' + e.cycle] = e.no;
    else if (e.scope === 'DAY') doDayMap[e.dt] = e.no;
  });

  var intacsDoByDateId = {}, intacsDoByDate = {};
  intacs.forEach(o => {
    if (o.dt.slice(0, 7) !== ym || !o.dono) return;
    var k1 = o.dt + '|' + o.id;
    (intacsDoByDateId[k1] = intacsDoByDateId[k1] || {})[o.dono] = true;
    (intacsDoByDate[o.dt] = intacsDoByDate[o.dt] || {})[o.dono] = true;
  });

  var rows = [];
  rawOrders.forEach(r => {
    var dtFull = normCell_(r[10], true);
    if (!dtFull || dtFull.slice(0, 7) !== ym) return;
    var orderQty = Number(r[6]) || 0;
    if (orderQty <= 0) return;

    var ymd = dtFull.slice(0, 10);
    var timeStr = dtFull.slice(11, 19) || '00:00:00';
    var manifest = String(r[0] || '').trim();
    var dockRaw = String(r[1] || '').trim();
    var orderNo = String(r[2] || '').trim();
    var partNo = String(r[3] || '').trim();
    var uniqOrd = String(r[4] || '').trim();
    var snp = Number(r[5]) || 0;
    var kbn = Number(r[7]) || 0;
    var partName = String(r[9] || '').replace(/\s+/g, ' ').trim();
    var plane = String(r[11] || '').trim();
    var cycle = String(r[12] || '').trim();
    if (!partNo) return;

    var mInfo = masterByPart[partNo] || {};
    var dock = dockRaw || mInfo.dock || '';
    var uniqPart = mInfo.uniq || uniqOrd || '';
    var idInv = mInfo.id || '';

    var partsYmd = ymd.split('-');
    var ddStr = partsYmd[2] + '/' + partsYmd[1] + '/' + partsYmd[0];
    var uniqDate = partsYmd[2] + partsYmd[1] + partsYmd[0] + dock + cycle;
    var uniqFull = String(r[13] || '').trim() || (dock + plane + cycle + manifest + uniqPart);

    var doIntacs = doDockMap[ymd + '|' + dock + '|' + cycle] || doDayMap[ymd] || '';
    if (!doIntacs) {
      var doObj = (idInv && intacsDoByDateId[ymd + '|' + idInv]) || intacsDoByDate[ymd];
      if (doObj) doIntacs = Object.keys(doObj).sort().join(', ');
    }

    rows.push({
      dd: ddStr, ymd: ymd, uniqDate: uniqDate, time: timeStr, dlvDate: ymd,
      partNo: partNo, partName: partName, manifest: manifest, orderNo: orderNo,
      dock: dock, plane: plane, cycle: cycle, snp: snp, order: orderQty, kbn: kbn,
      doIntacs: doIntacs, uniq: uniqPart, uniqFull: uniqFull
    });
  });

  rows.sort((a, b) => {
    if (a.ymd !== b.ymd) return a.ymd < b.ymd ? -1 : 1;
    var da = Number(a.dock), db_ = Number(b.dock);
    if (a.dock !== b.dock) {
      if (isNaN(da) && isNaN(db_)) return a.dock < b.dock ? -1 : 1;
      if (isNaN(da)) return 1;
      if (isNaN(db_)) return -1;
      return da - db_;
    }
    var ca = Number(a.cycle), cb = Number(b.cycle);
    if (a.cycle !== b.cycle && !isNaN(ca) && !isNaN(cb)) return ca - cb;
    if (a.time !== b.time) return a.time < b.time ? -1 : 1;
    return a.manifest < b.manifest ? -1 : (a.manifest > b.manifest ? 1 : 0);
  });
  return rows;
}

/* ===================== CLOSING AKUNTING ===================== */

async function getClosingBaseData(ym) {
  var master = await loadMaster_(), intacs = await loadIntacs_(), rekap = await getRekapDetail(ym);
  var idByPart = {}, dockByPart = {};
  master.forEach(m => { idByPart[m.part] = m.id; dockByPart[m.part] = m.dock; });
  var intacsQtyMap = {}, intacsDoMap = {};
  intacs.forEach(o => {
    if (o.dt.slice(0, 7) !== ym) return;
    var k = o.dt + '|' + o.id;
    intacsQtyMap[k] = (intacsQtyMap[k] || 0) + o.qty;
    if (o.dono) {
      var dm = intacsDoMap[k] || (intacsDoMap[k] = {});
      dm[o.dono] = (dm[o.dono] || 0) + o.qty;
    }
  });
  return { ym: ym, rekap: rekap, idByPart: idByPart, dockByPart: dockByPart, intacsQtyMap: intacsQtyMap, intacsDoMap: intacsDoMap };
}

async function getClosingInvoiceSaved(ym) {
  await setup_();
  var raw = await readTable_('CLOSING'), fileName = '', rows = [];
  raw.forEach(r => {
    if (String(r[0]).trim() !== ym) return;
    if (!fileName) fileName = String(r[1]).trim();
    rows.push({
      invoiceNo: String(r[2]).trim(), manifest: String(r[3]).trim(), grDate: normCell_(r[4], false),
      poNumber: String(r[5]).trim(), partNo: String(r[6]).trim(), partName: String(r[7]).trim(),
      dock: String(r[8]).trim(), qty: Number(r[9]) || 0, price: Number(r[10]) || 0, amount: Number(r[11]) || 0
    });
  });
  return { ym: ym, fileName: fileName, rows: rows };
}

async function saveClosingInvoice(ym, fileName, rows) {
  await setup_();
  return withLock_(async () => {
    var existing = (await readTableFresh_('CLOSING')).filter(r => String(r[0]).trim() !== ym && String(r[3]).trim() !== '');
    var added = (rows || []).map(r => [
      ym, String(fileName || ''), String(r.invoiceNo || ''), String(r.manifest || ''), String(r.grDate || ''),
      String(r.poNumber || ''), String(r.partNo || ''), String(r.partName || ''), String(r.dock || ''),
      Number(r.qty) || 0, Number(r.price) || 0, Number(r.amount) || 0
    ]);
    await writeAll_('CLOSING', existing.concat(added));
    return { ok: true, count: added.length };
  });
}

/* ===================== BALANCE AMOUNT ===================== */

async function getBalanceBaseData(ym) {
  var master = await loadMaster_(), intacs = await loadIntacs_(), rekap = await getRekapDetail(ym);
  var idByPart = {}, nameById = {};
  master.forEach(m => { idByPart[m.part] = m.id; if (m.id && !nameById[m.id]) nameById[m.id] = m.name; });

  var doMap = {};
  intacs.forEach(o => {
    if (o.dt.slice(0, 7) !== ym || !o.dono) return;
    var d = doMap[o.dono] || (doMap[o.dono] = { dono: o.dono, date: o.dt, items: {} });
    if (o.dt < d.date) d.date = o.dt;
    d.items[o.id] = (d.items[o.id] || 0) + o.qty;
  });
  var dos = Object.keys(doMap).sort().map(k => doMap[k]);

  var mf = {};
  rekap.forEach(r => {
    if (!r.doIntacs) return;
    r.doIntacs.split(',').map(s => s.trim()).filter(Boolean).forEach(dn => {
      var list = mf[dn] || (mf[dn] = []);
      list.push({ manifest: r.manifest, orderNo: r.orderNo, ymd: r.ymd, dock: r.dock, cycle: r.cycle,
        partNo: r.partNo, partName: r.partName, idInv: idByPart[r.partNo] || '', qty: r.order });
    });
  });
  return { ym: ym, dos: dos, mf: mf, nameById: nameById };
}

async function getBalanceFileSaved(ym) {
  await setup_();
  var raw = await readTable_('BALANCE'), fileName = '', rows = [];
  raw.forEach(r => {
    if (String(r[0]).trim() !== ym) return;
    if (!fileName) fileName = String(r[1]).trim();
    rows.push({
      dono: String(r[2]).trim(), date: normCell_(r[3], false), ref: String(r[4]).trim(), id: String(r[5]).trim(),
      name: String(r[6]).trim(), qty: Number(r[7]) || 0, price: Number(r[8]) || 0, arup: Number(r[9]) || 0,
      varup: Number(r[10]) || 0, amount: Number(r[11]) || 0, arAmount: Number(r[12]) || 0,
      arTotal: Number(r[13]) || 0, total: Number(r[14]) || 0
    });
  });
  return { ym: ym, fileName: fileName, rows: rows };
}

async function saveBalanceFile(ym, fileName, rows) {
  await setup_();
  return withLock_(async () => {
    var existing = (await readTableFresh_('BALANCE')).filter(r => String(r[0]).trim() !== ym && String(r[2]).trim() !== '');
    var added = (rows || []).map(r => [
      ym, String(fileName || ''), String(r.dono || ''), String(r.date || ''), String(r.ref || ''),
      String(r.id || ''), String(r.name || ''), Number(r.qty) || 0, Number(r.price) || 0, Number(r.arup) || 0,
      Number(r.varup) || 0, Number(r.amount) || 0, Number(r.arAmount) || 0, Number(r.arTotal) || 0, Number(r.total) || 0
    ]);
    await writeAll_('BALANCE', existing.concat(added));
    return { ok: true, count: added.length };
  });
}

async function updateBalanceArup(ym, dono, idInv, newArup) {
  await setup_();
  newArup = Math.max(0, Number(newArup) || 0);
  return withLock_(async () => {
    const changed = await updateRows_('BALANCE', r => {
      if (!(String(r[0]).trim() === ym && String(r[2]).trim() === String(dono).trim() && String(r[5]).trim() === String(idInv).trim())) return false;
      var qty = Number(r[7]) || 0, price = Number(r[8]) || 0;
      var amount = Number(r[11]) || (qty * price);
      var oldArAmt = Number(r[12]) || amount, oldArTot = Number(r[13]) || 0;
      var vatMult = (oldArAmt > 0 && oldArTot > 0) ? (oldArTot / oldArAmt) : 1.11;
      var arAmount = newArup > 0 ? (qty * newArup) : (qty * price || amount);
      r[9] = newArup; r[12] = arAmount; r[13] = Math.round(arAmount * vatMult);
      return true;
    });
    if (!changed) throw new Error('Baris DO & Item tidak ditemukan di sheet Balance File.');
    return { ok: true };
  });
}

/* ===================== MASTER & UPLOAD ===================== */

async function getMaster() { await setup_(); return loadMaster_(); }

async function getOrderManifests() {
  await setup_();
  var set = {};
  (await readTable_('ORDER')).forEach(r => { var m = String(r[0]).trim(); if (m) set[m] = true; });
  return Object.keys(set);
}

async function getOrderUniqs() {
  await setup_();
  var rows = await readTable_('ORDER'), master = await loadMaster_();
  var uniqByPart = {};
  master.forEach(m => { if (m.part && m.uniq) uniqByPart[m.part] = m.uniq; });
  var set = {};
  rows.forEach(r => { var u = buildOrderUniq_(r, uniqByPart); if (u) set[u] = true; });
  return Object.keys(set);
}

function buildOrderUniq_(r, uniqByPart) {
  if (!r) return '';
  var explicit = String(r[13] || '').trim();
  if (explicit) return explicit;
  var manifest = String(r[0] || '').trim();
  var dock = String(r[1] || '').trim();
  var partNo = String(r[3] || '').trim();
  var uniqPart = String(r[4] || '').trim() || (uniqByPart && uniqByPart[partNo]) || '';
  var plane = String(r[11] || '').trim();
  var cycle = String(r[12] || '').trim();
  return dock + plane + cycle + manifest + uniqPart;
}

async function getUnmappedParts() { return findUnmapped_(await loadMaster_(), await readTable_('ORDER')); }

function findUnmapped_(master, orderRows) {
  var known = {}, out = {};
  master.forEach(m => { known[m.part] = 1; });
  orderRows.forEach(r => {
    var p = String(r[3]).trim(), qty = Number(r[6]) || 0;
    if (!p || qty <= 0 || known[p]) return;
    var o = out[p] || (out[p] = { part: p, dock: String(r[1]).trim(), uniq: String(r[4]).trim(), name: String(r[9]).replace(/\s+/g, ' ').trim(), qty: 0 });
    o.qty += qty;
  });
  return Object.keys(out).map(k => out[k]);
}

async function saveMaster(rows) { return writeRows_('MASTER', rows, 'replace'); }

async function uploadRows(key, rows, mode) {
  if (!HEAD[key]) throw new Error('Dataset tidak dikenal: ' + key);
  return writeRows_(key, rows, mode);
}

function rowKey_(key, r) {
  if (key === 'ORDER') {
    var u = buildOrderUniq_(r);
    if (u) return 'UNIQ ' + u;
  }
  var dateCols = ({ ORDER: { 10: true }, INTACS: { 1: false, 9: false }, MASTER: {} })[key] || {};
  var out = [], len = HEAD[key].length;
  for (var i = 0; i < len; i++) out.push(normCell_(r[i], dateCols[i] === true));
  return out.join(' ');
}

async function writeRows_(key, rows, mode) {
  await setup_();
  return withLock_(async () => {
    var cols = HEAD[key].length, skipped = 0;
    if (rows && rows.length) {
      var have = {};
      if (mode !== 'replace') (await readTableFresh_(key)).forEach(r => { have[rowKey_(key, r)] = true; });
      var uniqueRows = [];
      for (var i = 0; i < rows.length; i++) {
        var rowItem = rows[i].slice();
        if (key === 'ORDER') {
          if ((Number(rowItem[6]) || 0) <= 0) { skipped++; continue; }
          if (rowItem.length < cols) rowItem.push(buildOrderUniq_(rowItem));
        }
        var k = rowKey_(key, rowItem);
        if (have[k]) skipped++;
        else { have[k] = true; uniqueRows.push(rowItem); }
      }
      rows = uniqueRows;
    }
    if (mode === 'replace') await writeAll_(key, rows || []);
    else if (rows && rows.length) await appendRows_(key, rows);
    return { ok: true, written: rows ? rows.length : 0, skipped: skipped };
  });
}

/* ===================== LOGIKA PERHITUNGAN ===================== */

function computeMonth_(master, orders, intacs, ym) {
  var nDays = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  var byPart = {}, byId = {};
  var rows = master.map(m => {
    var r = { dock: m.dock, id: m.id, part: m.part, name: m.name, uniq: m.uniq, order: zeros_(nDays), intacs: zeros_(nDays) };
    byPart[m.part] = r; byId[m.id] = r;
    return r;
  });
  var unOrder = {}, unIntacs = {};
  orders.forEach(o => {
    if (o.dt.slice(0, 7) !== ym) return;
    var d = Number(o.dt.slice(8, 10)) - 1, r = byPart[o.part];
    if (r) r.order[d] += o.qty; else unOrder[o.part] = (unOrder[o.part] || 0) + o.qty;
  });
  intacs.forEach(o => {
    if (o.dt.slice(0, 7) !== ym) return;
    var d = Number(o.dt.slice(8, 10)) - 1, r = byId[o.id];
    if (r) r.intacs[d] += o.qty; else unIntacs[o.id] = (unIntacs[o.id] || 0) + o.qty;
  });
  return { ym: ym, nDays: nDays, rows: rows, unmapped: { order: nonZero_(unOrder), intacs: nonZero_(unIntacs) } };
}

function computeDaily_(master, orders, intacs, ymd) {
  var groups = {}, byPart = {}, byId = {};
  master.forEach(m => {
    var k = m.dock || '-';
    var g = groups[k] || (groups[k] = { dock: k, parts: [], cycles: {}, dos: {} });
    var r = { id: m.id, part: m.part, name: m.name, uniq: m.uniq, cyc: {}, order: 0, intacs: 0, diff: 0, status: '-', dosMap: {}, _g: g };
    g.parts.push(r); byPart[m.part] = r; byId[m.id] = r;
  });
  var unOrder = {}, unIntacs = {};
  orders.forEach(o => {
    if (o.dt.slice(0, 10) !== ymd) return;
    var r = byPart[o.part];
    if (!r) { unOrder[o.part] = (unOrder[o.part] || 0) + o.qty; return; }
    r.cyc[o.cycle] = (r.cyc[o.cycle] || 0) + o.qty;
    r.order += o.qty;
    var t = o.dt.slice(11, 16), cur = r._g.cycles[o.cycle];
    if (cur === undefined || (t && t < cur)) r._g.cycles[o.cycle] = t;
  });
  intacs.forEach(o => {
    if (o.dt.slice(0, 10) !== ymd) return;
    var r = byId[o.id];
    if (!r) { unIntacs[o.id] = (unIntacs[o.id] || 0) + o.qty; return; }
    r.intacs += o.qty;
    r.dosMap[o.dono] = (r.dosMap[o.dono] || 0) + o.qty;
    r._g.dos[o.dono] = (r._g.dos[o.dono] || 0) + o.qty;
  });
  var out = Object.keys(groups).map(k => {
    var g = groups[k], tOrder = 0, tIntacs = 0, anyCek = false, anyOk = false;
    g.parts.forEach(r => {
      r.diff = r.intacs - r.order;
      r.status = (r.order === 0 && r.intacs === 0) ? '-' : (r.order === r.intacs ? 'OK' : 'CEK');
      if (r.status === 'CEK') anyCek = true;
      if (r.status === 'OK') anyOk = true;
      tOrder += r.order; tIntacs += r.intacs;
      r.dos = Object.keys(r.dosMap).sort().map(n => ({ no: n, qty: r.dosMap[n] }));
      delete r.dosMap; delete r._g;
    });
    var cycles = Object.keys(g.cycles).map(Number).sort((a, b) => a - b).map(c => ({ c: c, time: g.cycles[c] }));
    var dos = Object.keys(g.dos).sort().map(n => ({ no: n, qty: g.dos[n] }));
    return { dock: g.dock, parts: g.parts, cycles: cycles, dos: dos, order: tOrder, intacs: tIntacs, diff: tIntacs - tOrder,
      status: anyCek ? 'CEK' : (anyOk ? 'OK' : '-') };
  });
  out.sort((a, b) => {
    var na = Number(a.dock), nb = Number(b.dock);
    if (isNaN(na) && isNaN(nb)) return a.dock < b.dock ? -1 : 1;
    if (isNaN(na)) return 1;
    if (isNaN(nb)) return -1;
    return na - nb;
  });
  return { date: ymd, groups: out, unmapped: { order: nonZero_(unOrder), intacs: nonZero_(unIntacs) } };
}

function nonZero_(o) { var r = {}; Object.keys(o).forEach(k => { if (o[k]) r[k] = o[k]; }); return r; }
function zeros_(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }

/* ===================== DAFTAR FUNGSI RPC ===================== */

const FNS = {
  whoami, changeMyPassword, getInit, getStatus, getMonthData, getDailyData, saveDo, getRekapDetail,
  getMaster, getOrderManifests, getOrderUniqs, getUnmappedParts, saveMaster, uploadRows,
  getClosingBaseData, getClosingInvoiceSaved, saveClosingInvoice,
  getBalanceBaseData, getBalanceFileSaved, saveBalanceFile, updateBalanceArup,
  listUsers, saveUser, deleteUser,
  getRekap: getRekapDetail
};

module.exports = { db, HEAD, syncVer_, login, logout, rpc, writeAll_, bump_, nowStr_ };
