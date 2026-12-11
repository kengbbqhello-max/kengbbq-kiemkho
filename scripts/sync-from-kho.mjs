// Đẩy toàn bộ sản phẩm + phân loại từ Kho Tổng sang KIỂM KHO CN (một chiều, Kho Tổng chỉ được đọc).
//   node scripts/sync-from-kho.mjs                       → demo (http://localhost:3501, khóa demo)
//   KK_URL=https://... SYNC_SECRET=... node scripts/sync-from-kho.mjs
import { readKho } from './kho-source.js';
const kho = readKho(); if (!kho) { console.error('Không thấy database Kho Tổng (đặt KHO_DB nếu để chỗ khác)'); process.exit(1); }
const url = (process.env.KK_URL || 'http://localhost:3501').replace(/\/$/, '') + '/internal/products', secret = process.env.SYNC_SECRET || 'demo-sync-secret';
const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': secret }, body: JSON.stringify(kho) });
console.log(res.status, await res.text(), `(${kho.products.length} sản phẩm, ${kho.categories.length} phân loại)`);
