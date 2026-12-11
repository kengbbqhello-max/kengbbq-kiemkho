// Bộ icon SVG kiểu kính (glass) dùng chung cho TỔNG KHO và CHI NHÁNH ORDER (V10).
// - ic('tên')  → SVG nét mảnh, màu theo chữ (currentColor).
// - gi('tên')  → icon trong ô kính mờ (class .gi, giao diện ở style.css).
// - Mọi emoji còn sót trong trang (kể cả nội dung vẽ động) tự được đổi sang icon tương ứng, nên các trang cũ không cần sửa từng chỗ.
const P = {
  chart: '<path d="M3 3v18h18"/><path d="M8 16v-4M13 16V8M18 16v-6"/>',
  receipt: '<path d="M5 3h14v18l-3-2-2.5 2L12 19l-1.5 2L8 19l-3 2z"/><path d="M9 8h6M9 12h6"/>',
  box: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  meat: '<circle cx="12.5" cy="8.5" r="2.5"/><path d="M12.5 2a6.5 6.5 0 00-6.22 4.6c-1.1 3.13-.78 3.9-3.18 6.08A3 3 0 005 18c4 0 8.4-1.8 11.4-4.3A6.5 6.5 0 0012.5 2z"/><path d="M18.5 6l2.19 4.5a6.5 6.5 0 01.31 2 6.5 6.5 0 01-2.6 5.2C15.4 20.2 11 22 7 22a3 3 0 01-2.68-1.66L2.4 16.5"/>',
  inbox: '<path d="M12 3v11M8 10l4 4 4-4"/><path d="M4 14v5a2 2 0 002 2h12a2 2 0 002-2v-5"/>',
  store: '<path d="M3 9l9-6 9 6v12H3z"/><path d="M8 21v-7h8v7M8 17h8"/>',
  wallet: '<path d="M20 7H5a2 2 0 010-4h13v4z"/><path d="M3 5v14a2 2 0 002 2h15V7"/><circle cx="16" cy="14" r="1.3"/>',
  contact: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="11" r="2.5"/><path d="M5 17c.5-2 2-3 4-3s3.5 1 4 3M15 9.5h3M15 13.5h3"/>',
  truck: '<path d="M2 6h11v10H2z"/><path d="M13 9h4l4 4v3h-8"/><circle cx="6.5" cy="17.5" r="2"/><circle cx="17.5" cy="17.5" r="2"/>',
  tag: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 01-2.8 0L3 13V3h10l7.6 7.6a2 2 0 010 2.8z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
  upload: '<path d="M12 15V3M8 7l4-4 4 4"/><path d="M4 15v4a2 2 0 002 2h12a2 2 0 002-2v-4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6"/><path d="M16 4.6a3.5 3.5 0 010 6.8M18 14.2c2.3.6 3.5 2.6 3.5 5.8"/>',
  bell: '<path d="M6 16v-5a6 6 0 0112 0v5l2 2H4z"/><path d="M10 21h4"/>',
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h11L21 7H6"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.5 3.5-7 8-7s8 2.5 8 7"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M14 9l2 2"/>',
  alert: '<path d="M12 3.5l9.5 17h-19z"/><path d="M12 10v4.5M12 17.6v.01"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>',
  checkc: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v12H4z"/><circle cx="12" cy="13" r="3.5"/>',
  torch: '<path d="M8 3h8v5l-2 3v10h-4V11L8 8z"/>',
  printer: '<path d="M7 9V3h10v6"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="3"/><circle cx="12" cy="12" r="2.6"/><path d="M6 12h.01M18 12h.01"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  call: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 006 6L16 13l5 2v4a2 2 0 01-2 2A16 16 0 013 5a2 2 0 012-2z"/>',
  save: '<path d="M5 3h11l4 4v14H5z"/><path d="M8 3v5h7V3M8 21v-7h8v7"/>',
  broom: '<path d="M14 3l6 6-6 6"/><path d="M13 10l-8 8 1 3 4-1 6-7"/>',
  book: '<path d="M4 4h6a2 2 0 012 2v14a2 2 0 00-2-2H4z"/><path d="M20 4h-6a2 2 0 00-2 2v14a2 2 0 012-2h6z"/>',
  pin: '<path d="M12 21s-7-6-7-11a7 7 0 0114 0c0 5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  flame: '<path d="M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-4-1-6 1-9z"/>',
  drink: '<path d="M6 7h12l-1.5 14h-9z"/><path d="M5 7h14M12 7l2-4h3"/>',
  fish: '<path d="M3 12c3-5 9-6 13-3l5-2v10l-5-2c-4 3-10 2-13-3z"/><circle cx="8" cy="11" r=".7"/>',
  leaf: '<path d="M5 19c0-9 5-14 15-14 0 10-5 15-14 15"/><path d="M5 19L14 10"/>',
  can: '<ellipse cx="12" cy="6" rx="6" ry="2.5"/><path d="M6 6v12c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V6"/>',
  bowl: '<path d="M3 12h18a9 9 0 01-18 0z"/><path d="M8 12c0-3 1-5 1-8M13 12c0-3 1-5 1-8"/>',
  ice: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 9l2 2M13.5 13.5l2 2"/>',
  utensils: '<path d="M7 3v8M4 3v5a3 3 0 006 0V3M7 11v10M17 21V3c-3 2-4 6-4 9h4"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 10h18M3 15h18M9 10v10"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h3M20 17v4"/>',
  send: '<path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/>',
  hand: '<path d="M8 12V5a1.5 1.5 0 013 0v6M11 11V3.5a1.5 1.5 0 013 0V11M14 11V5.5a1.5 1.5 0 013 0V14c0 4-2 7-6 7-3 0-4.5-2-6-5l-1.5-3a1.5 1.5 0 012.5-1.5L8 14"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M16 16l4.5 4.5"/>',
};

// emoji → tên icon
const EMO = {
  '📊': 'chart', '🧾': 'receipt', '📦': 'box', '🥩': 'meat', '📥': 'inbox', '🏬': 'store', '💰': 'wallet', '🤝': 'contact', '🚚': 'truck',
  '🏷': 'tag', '📱': 'phone', '📤': 'upload', '👥': 'users', '🔔': 'bell', '🏠': 'home', '🛒': 'cart', '📋': 'clipboard', '👤': 'user', '☰': 'menu',
  '🔑': 'key', '⚠': 'alert', '🗑': 'trash', '✓': 'check', '✅': 'checkc', '✕': 'x', '📷': 'camera', '🔦': 'torch', '🖨': 'printer', '💵': 'cash',
  '↩': 'undo', '✏': 'pencil', '📞': 'call', '💾': 'save', '🧹': 'broom', '📜': 'book', '📖': 'book', '📘': 'book', '📍': 'pin', '🔥': 'flame',
  '🥤': 'drink', '🦐': 'fish', '🥬': 'leaf', '🥫': 'can', '🍜': 'bowl', '🧊': 'ice', '🍽': 'utensils', '▲': 'up', '▼': 'down', '→': 'arrow',
};
const RE = new RegExp(`(${Object.keys(EMO).join('|')})️?`, 'gu');

const svg = n => `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[n] || P.box}</svg>`;
export const ic = n => svg(n);
export const gi = (n, cls = '') => `<span class="gi ${cls}" aria-hidden="true">${svg(n)}</span>`;
// Icon nhỏ chen trong chữ: mũi tên → và ▲ ▼ chỉ cần nét, không cần ô kính.
const PLAIN = new Set(['arrow', 'up', 'down', 'check', 'x']);

const SKIP = 'script, style, textarea, option, title, #bill, [data-noicon], .gi, svg';
function convert(node) {
  const t = node.nodeValue; RE.lastIndex = 0;
  if (!t || !RE.test(t) || node.parentElement?.closest(SKIP)) return;
  RE.lastIndex = 0;
  const frag = document.createDocumentFragment(); let last = 0, m;
  while ((m = RE.exec(t))) {
    if (m.index > last) frag.append(t.slice(last, m.index));
    const n = EMO[m[1]], box = document.createElement('span');
    box.className = PLAIN.has(n) ? 'ip' : 'gi'; box.setAttribute('aria-hidden', 'true'); box.innerHTML = svg(n);
    frag.append(box); last = m.index + m[0].length;
  }
  if (last < t.length) frag.append(t.slice(last));
  node.replaceWith(frag);
}
export function glassify(root = document.body) {
  if (!root) return;
  if (root.nodeType === 3) return convert(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), list = [];
  while (w.nextNode()) list.push(w.currentNode);
  list.forEach(convert);
}

// Chạy một lần khi trang tải, rồi theo dõi nội dung mới (bảng, hộp thoại, màn quét…).
let queued = false;
const run = () => { glassify(); new MutationObserver(ms => {
  if (queued) return; queued = true;
  queueMicrotask(() => { queued = false; for (const m of ms) for (const n of m.addedNodes) glassify(n); for (const m of ms) if (m.type === 'characterData') glassify(m.target); });
}).observe(document.body, { childList: true, subtree: true, characterData: true }); };
if (document.body) run(); else addEventListener('DOMContentLoaded', run);
