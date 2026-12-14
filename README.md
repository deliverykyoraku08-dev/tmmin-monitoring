# TMMIN ⇄ INTACS Monitoring — Vercel + Firebase

## Isi proyek
- `Index.html`  ← TARUH FILE ASLI ANDA DI SINI (root proyek, tidak diedit)
- `build.js`    ← menyalin Index.html ke public/ dan menyisipkan 1 tag script shim
- `api/`        ← backend (port Code.gs ke Firestore)
- `public/gas-shim.js`, `vercel.json`, `package.json`
- `scripts/`    ← migrasi data lama (opsional)

## Langkah deploy
1. Taruh `Index.html` asli di root proyek (sejajar `package.json`).
2. Firebase Console → Build → Firestore Database → Create (Production).
   Tab Rules, isi:
   rules_version='2'; service cloud.firestore { match /databases/{d}/documents { match /{x=**} { allow read, write: if false; } } }
3. Project settings → Service accounts → Generate new private key.
   Ambil project_id, client_email, private_key dari file JSON.
4. Vercel → Settings → Environment Variables:
   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY (isi persis dengan \n), SESSION_SECRET (acak panjang).
5. Push ke GitHub → Import ke Vercel → Framework Preset: Other → Deploy.
6. Login: admin / admin123, lalu segera ganti password.

## Migrasi data lama (opsional)
1. Tempel `scripts/exportJson.gs` ke Apps Script lama, jalankan sekali, download file JSON dari URL di Log.
2. Simpan sebagai `tmmin-export.json` di root proyek.
3. Salin `.env.example` jadi `.env.local`, isi nilainya, lalu:
   npm install
   node --env-file=.env.local scripts/migrate.js tmmin-export.json
