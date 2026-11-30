# Catatan Pekerjaan — Stoa Gasless Agent

Catatan ini merangkum implementasi, publikasi, pemeriksaan, dan pekerjaan yang belum selesai.

## Tujuan dan cara kerja

Membangun CLI Node.js 20.6+ dengan TypeScript strict dan ESM untuk membeli satu panggilan layanan Stoa di Robinhood Chain. Payer menandatangani otorisasi USDG EIP-3009 tanpa membayar gas; relayer terpisah mengirim transaksi dan membayar gas ETH. Implementasi juga menyediakan pembayaran Stoa Pay biasa sebagai fallback non-gasless.

## Yang sudah dibuat

- Penemuan listing Stoa aktif dan permintaan syarat pembayaran `/call` terbaru. Pemilih `example` menggunakan listing brief bila tersedia dan fallback ke listing aktif termurah; `cheapest` dan ID listing juga dapat dipilih.
- Validasi jaringan, aset USDG, domain EIP-712, penerima, jumlah, nonce, skema, tipe otorisasi, dan masa berlaku sebelum menandatangani.
- Tanda tangan EIP-3009 secara lokal; signature diverifikasi kembali terhadap alamat payer.
- Mode `--dry-run`, `--sign-only`, `--live`, dan `--method stoa-pay`. Mode live meminta konfirmasi teks tepat sebelum mengirim transaksi.
- Pemeriksaan receipt dan event transfer/`AuthorizationUsed`, pemanggilan layanan berbayar, verifikasi Stoa, pemeriksaan replay HTTP 409, serta penyimpanan bukti JSON tanpa private key atau signature.
- Skrip verifikasi bukti terpisah, contoh helper pemeriksaan sisi seller, tes unit, workflow GitHub Actions, dokumentasi setup/keamanan, dan lisensi MIT.
- Tes negatif opsional untuk otorisasi kedaluwarsa dan pembayaran kurang. Underpayment mengirim transaksi USDG sungguhan dan tidak dapat dibatalkan; jangan jalankan kecuali benar-benar menginginkannya.

## File utama

- `src/cli.ts`, `src/config.ts`: argumen CLI dan konfigurasi lokal.
- `src/stoa.ts`, `src/types.ts`: komunikasi API Stoa, parsing x402, serta tipe data.
- `src/eip3009.ts`, `src/network.ts`, `src/relay.ts`: pemeriksaan EIP-712, definisi jaringan, validasi quote, transaksi dan receipt.
- `src/pay.ts`: alur pembelian, konfirmasi, verifikasi, replay, dan bukti.
- `scripts/verify-payment.mjs`, `src/seller-check.ts`: verifikasi independen dan contoh sisi seller.
- `tests/`: tes input/protokol, recovery signature, parsing, dan replay.
- `.github/workflows/ci.yml`: instalasi dependensi, build TypeScript, dan tes.
- `docs/DISCOVERY.md`: catatan hasil penemuan API; `README.md`: setup dan petunjuk operasi.

## Penemuan layanan saat implementasi

Pada pengamatan yang dicatat di `docs/DISCOVERY.md`, Stoa mencantumkan layanan `ed1bd215`, “Stoa trade brief (example)”, dengan harga `0.01 USDG`, endpoint brief Stoa, dan seller `0x198c5C93259BEacd55862B8bEA0474a78441f995`. Syarat x402 yang diamati memakai chain ID `4663`, aset USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, dan nilai `10000` base unit. Data listing dan nonce dapat berubah; aplikasi membaca syarat terbaru saat berjalan.

## Repo dan status CI

- Repo GitHub publik: [bexy777/stoa-gasless-agent](https://github.com/bexy777/stoa-gasless-agent), branch `main`.
- Commit publik awal: `7f396d5` (`Build Stoa gasless buyer CLI`).
- CI pertama pada commit itu gagal saat `npm run build`: ada parameter default pada deklarasi overload, parameter quote yang tidak dipakai, dan tipe array `topics` yang readonly. Perbaikannya sudah dibuat: overload sekarang memakai parameter opsional, argumen payer yang tak dipakai dihapus dari validator quote dan pemanggilnya, serta topics dikonversi menjadi tuple mutable sebelum decode event. Workflow juga memakai `actions/checkout@v5` dan `actions/setup-node@v5` untuk menghindari peringatan runtime action Node 20.
- Build dan tes lokal belum dijalankan. Perbaikan tersebut belum mendapat hasil CI baru pada saat catatan ini ditulis; status CI harus dianggap belum terverifikasi sampai workflow terbaru selesai.

## Belum dilakukan

- Tidak ada transaksi live, tx hash, receipt, respons layanan HTTP 200, hasil replay, maupun berkas proof. Jangan menyatakan pembayaran berhasil atau mengirim bukti bounty tanpa bukti tersebut.
- Tidak ada private key, API key, atau rahasia wallet yang diberikan atau disimpan di repo. `.env` diabaikan Git; `.env.example` hanya berisi nilai dummy.
- Belum ada penyerahan bounty di thenomad.website. Persyaratan yang dicatat sebelumnya: repo publik, tx hash pembayaran USDG nyata, dan hasil layanan; tenggat yang diberikan adalah 10 Desember 2026 pukul 15:00 UTC.

## Yang diperlukan untuk pembayaran live

Jalankan dari lingkungan Node.js 20.6+ dengan dependensi terpasang dan `.env` lokal. Siapkan payer burner dengan USDG secukupnya dan relayer berbeda dengan saldo ETH untuk gas; jangan pernah mengirim private key ke chat atau commit. Atur `RPC_URL`, `CHAIN_ID=4663`, `TOKEN_ADDRESS`, `PRIVATE_KEY`, dan `RELAYER_PRIVATE_KEY`, lalu ikuti langkah konfirmasi `--live` di README. Pembayaran tidak dapat dibatalkan. Jangan aktifkan `--negative-tests` kecuali bersedia membayar underpayment nyata dan biaya gas tambahannya.
