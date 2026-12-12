import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOpening } from '../public/ton-dau-excel.js';

test('đọc Excel tồn đầu kỳ: số chữ, giá có dấu ngăn nghìn, dòng trống, lỗi', () => {
  const r = parseOpening([['Mã', 'Số lượng', 'Giá vốn'], ['bc01', 12.5, '295.000'], ['A2', '0,5', ''], ['A3', '', 100], ['A4', '1.250', ''], ['A5', -1, ''], ['bc01', 1, ''], ['', 3, '']]);
  assert.deepEqual(r.items, [{ code: 'BC01', qty: 12.5, price: 295000 }, { code: 'A2', qty: 0.5, price: '' }]);
  assert.equal(r.errors.length, 3);
  assert.equal(parseOpening([['x']]).errors.length, 1);
});
