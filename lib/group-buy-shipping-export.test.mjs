import assert from 'node:assert/strict';
import {test} from 'node:test';
import {groupBuyShippingCSV} from './group-buy-shipping-export.mjs';

test('export quotes text, preserves leading zeros, and omits extra fields', () => {
  const csv = groupBuyShippingCSV([{
    order_id: 'fixture', title: '組合, "一"', quantity: 2, method: 'convenience_store',
    recipient_name: ' =1+1', recipient_phone: '0900000000', address: null,
    store_chain: '示範', store_code: '012345', store_name: '門市',
    private_note: 'never-export-this',
  }]);
  assert.ok(csv.startsWith('\uFEFF"驗收訂單編號"'));
  assert.ok(csv.endsWith('"fixture","組合, ""一""","2","超商取貨","\' =1+1","\'0900000000","","示範","\'012345","門市"\r\n'));
  assert.ok(!csv.includes('never-export-this'));
});
