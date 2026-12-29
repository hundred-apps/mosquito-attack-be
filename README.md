# Mosquito Attack — Cloud Save Backend

Backend REST API **Node.js / TypeScript + Express + MySQL + Prisma** untuk menyimpan progres permainan **Mosquito Attack** lintas perangkat Android dan iOS menggunakan autentikasi OIDC **Togu** (`https://auth.togu.co.id/oidc`).

## Endpoint

Base path: `/v1/mosquito-attack`

| Method | Path | Auth | Deskripsi |
| --- | --- | --- | --- |
| `GET` | `/health` | Tidak | Cek status service dan koneksi database MySQL (`200` / `503`). |
| `GET` | `/save` | Bearer OIDC | Ambil cloud save milik user (`200` + `ETag`, atau `404 SAVE_NOT_FOUND`). |
| `PUT` | `/save` | Bearer OIDC | Simpan cloud save (`baseRevision: 0` → `201`, update cocok → `200`, konflik → `409 REVISION_CONFLICT` beserta `serverSave`). |
| `DELETE` | `/save` | Bearer OIDC | Hapus cloud save user (idempotent `204 No Content`). |

## Persiapan & Menjalankan Lokal

1. Install dependensi:
   ```bash
   npm install
   ```
2. Salin `.env.example` menjadi `.env` lalu sesuaikan `DATABASE_URL` MySQL kamu:
   ```bash
   copy .env.example .env
   ```
3. Pastikan database MySQL `mosquito_attack` sudah dibuat:
   ```sql
   CREATE DATABASE mosquito_attack CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```
4. Jalankan migrasi Prisma & generate client:
   ```bash
   npm run prisma:generate
   npm run prisma:migrate
   ```
5. Jalankan mode development:
   ```bash
   npm run dev
   ```
6. Build & jalankan produksi:
   ```bash
   npm run build
   npm start
   ```

## Perintah Pengujian

```bash
npm run typecheck
npm test
```

## Menghubungkan ke Aplikasi Game

- **Android (`d:\terminal\game\mosquito-attack`):**
  Tambahkan di `gradle.properties` (atau flag `-PcloudSaveBaseUrl=...`):
  - Lokal emulator Android: `cloudSaveBaseUrl=http://10.0.2.2:3000/v1/mosquito-attack`
  - Produksi: `cloudSaveBaseUrl=https://api.togu.co.id/v1/mosquito-attack`
- **iOS (`d:\terminal\game\mosquito-attack\iosApp\Info.plist`):**
  Isi key `CloudSaveBaseURL` dengan URL HTTPS produksi (atau `http://localhost:3000/v1/mosquito-attack` di Simulator).
