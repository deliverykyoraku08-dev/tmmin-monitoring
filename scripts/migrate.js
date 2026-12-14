const fs = require('fs');
const core = require('../api/_core');

(async () => {
  const data = JSON.parse(fs.readFileSync(process.argv[2] || 'tmmin-export.json', 'utf8'));
  for (const key of Object.keys(core.HEAD)) {
    const rows = (data[key] || []).filter(r => r.some(v => String(v).trim() !== ''));
    await core.writeAll_(key, rows);
    console.log(key, rows.length, 'baris');
  }
  await core.db.doc('meta/setup').set({ at: core.nowStr_(), migrated: true });
  console.log('Selesai');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
