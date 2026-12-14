const fs = require('fs');
if (!fs.existsSync('Index.html')) {
  console.error('ERROR: Index.html tidak ditemukan di root proyek. Taruh file Index.html asli di sini.');
  process.exit(1);
}
let html = fs.readFileSync('Index.html', 'utf8');
if (!html.includes('/gas-shim.js')) {
  html = html.replace('<base target="_top">', '<base target="_top">\n<script src="/gas-shim.js"></script>');
}
fs.mkdirSync('public', { recursive: true });
fs.writeFileSync('public/index.html', html);
console.log('public/index.html dibuat dari Index.html');
