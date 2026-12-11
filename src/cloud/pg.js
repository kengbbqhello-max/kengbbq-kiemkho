// Lớp truy cập Postgres dùng chung. Viết câu SQL với dấu ? như bản SQLite cũ, ở đây đổi thành $1, $2...
// Bộ chạy (executor) có 2 loại: postgres.js (Supabase thật) và PGlite (kiểm thử trên máy).
import postgres from 'postgres';

const toPg = text => { let n = 0; return text.replace(/\?/g, () => '$' + ++n); };

function wrap(exec, transaction) {
  const db = {
    all: async (text, ...p) => (await exec(toPg(text), p)).rows,
    get: async (text, ...p) => (await exec(toPg(text), p)).rows[0],
    run: async (text, ...p) => ({ changes: (await exec(toPg(text), p)).count }),
    insert: async (text, ...p) => (await exec(toPg(text) + ' RETURNING id', p)).rows[0].id,
    // Chạy fn trong 1 transaction: lỗi thì hoàn tác toàn bộ. Không lồng transaction.
    tx: fn => {
      if (!transaction) throw new Error('Không lồng transaction');
      return transaction(exec2 => fn(wrap(exec2, null)));
    },
  };
  return db;
}

// Supabase: kết nối bằng chuỗi kết nối "Transaction pooler" (cổng 6543), mỗi yêu cầu mở 1 kết nối ngắn.
// ssl mặc định bật (trừ máy cục bộ). Qua Hyperdrive thì tắt: Hyperdrive tự lo mã hóa tới Supabase.
export function connectPostgres(url, { ssl = !/localhost|127.0.0.1/.test(url) } = {}) {
  const sql = postgres(url, {
    ssl: ssl ? 'require' : false, max: 1, prepare: false, fetch_types: false, idle_timeout: 5, connect_timeout: 10,
    types: { // bigint (đếm, tiền) và numeric (SUM) trả về số thường như SQLite cũ
      bigint: { to: 20, from: [20], parse: Number, serialize: String },
      numeric: { to: 1700, from: [1700], parse: Number, serialize: String },
    },
  });
  const exec = s => async (text, params) => { const r = await s.unsafe(text, params); return { rows: r, count: r.count }; };
  return { db: wrap(exec(sql), fn => sql.begin(tx => fn(exec(tx)))), close: () => sql.end({ timeout: 2 }) };
}

// PGlite = Postgres thật chạy trong bộ nhớ, dùng cho kiểm thử.
export function wrapPglite(pg) {
  const exec = s => async (text, params) => { const r = await s.query(text, params); return { rows: r.rows, count: r.affectedRows ?? r.rows.length }; };
  return wrap(exec(pg), fn => pg.transaction(tx => fn(exec(tx))));
}
export const pgliteParsers = { 20: Number, 1700: Number };
