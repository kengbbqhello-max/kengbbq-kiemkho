// Đọc sản phẩm + phân loại từ database Kho Tổng (chỉ đọc, không sửa gì bên đó).
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const KHO_DB = process.env.KHO_DB || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../quan-ly-cua-hang/data/cuahang.db');
export function readKho(file = KHO_DB) {
  if (!fs.existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const cats = db.prepare('select name, sort_order from categories order by sort_order, id').all();
    const order = new Map(cats.map((c, i) => [c.name, i])); // Kho Tổng chưa đặt thứ tự thì theo thứ tự tạo
    const products = db.prepare('select p.sku, p.barcode, p.name, p.unit, p.price, p.active, p.sort_order, p.market_price, c.name category from products p left join categories c on c.id = p.category_id order by p.id').all()
      .map(p => ({ code: p.sku, name: p.name, unit: p.unit, price: p.price, active: !!p.active, category: p.category || '', sort_order: p.sort_order, barcode: p.barcode || '', market_price: !!p.market_price }));
    return { categories: cats.map(c => ({ name: c.name, sort_order: order.get(c.name) })), products };
  } finally { db.close(); }
}
