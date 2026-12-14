const zlib = require('zlib');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let buf = Buffer.concat(chunks);
      try { if (req.headers['x-body-encoding'] === 'gzip') buf = zlib.gunzipSync(buf); } catch (e) { return reject(e); }
      resolve(buf.toString('utf8'));
    });
    req.on('error', reject);
  });
}

function send(req, res, obj) {
  let buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (buf.length > 100000 && /gzip/.test(req.headers['accept-encoding'] || '')) {
    buf = zlib.gzipSync(buf);
    res.setHeader('Content-Encoding', 'gzip');
  }
  res.status(200).end(buf);
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end('Method not allowed');
  try {
    const core = require('./_core');
    const body = JSON.parse(await readBody(req));
    const a = Array.isArray(body.args) ? body.args : [];
    await core.syncVer_();
    let result;
    if (body.fn === 'login') result = await core.login(a[0], a[1]);
    else if (body.fn === 'logout') result = await core.logout(a[0]);
    else if (body.fn === 'rpc') result = await core.rpc(a[0], a[1], a[2]);
    else throw new Error('Fungsi tidak dikenal: ' + body.fn);
    send(req, res, { ok: true, result });
  } catch (e) {
    send(req, res, { ok: false, error: String((e && e.message) || e) });
  }
};

module.exports.config = { api: { bodyParser: false } };
