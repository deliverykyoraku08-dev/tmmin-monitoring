(function () {
  async function post(payload) {
    const json = JSON.stringify(payload);
    const headers = { 'Content-Type': 'application/json' };
    let body = json;
    if (json.length > 500000 && typeof CompressionStream !== 'undefined') {
      body = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
      headers['Content-Type'] = 'application/octet-stream';
      headers['X-Body-Encoding'] = 'gzip';
    }
    const r = await fetch('/api/rpc', { method: 'POST', headers, body });
    const t = await r.text();
    let j;
    try { j = JSON.parse(t); } catch (e) { throw new Error('Server error (' + r.status + ')'); }
    if (!j.ok) throw new Error(j.error || 'Server error');
    return j.result;
  }

  function make(s, f) {
    return new Proxy({}, {
      get(_, name) {
        if (name === 'withSuccessHandler') return fn => make(fn, f);
        if (name === 'withFailureHandler') return fn => make(s, fn);
        return (...args) => {
          post({ fn: name, args }).then(
            r => { if (s) s(r); },
            e => { if (f) f(e); else console.error(e); }
          );
        };
      }
    });
  }
  window.google = window.google || {};
  window.google.script = { run: make(null, null) };
})();
