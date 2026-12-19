import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildProductReturnItems} from './product-return-quantities.ts';

const batches = [
  {reservation_id: 'shared-line', batch_source: 'enterprise', batch_id: 'first', quantity: 3, returned: 1, eligible: true},
  {reservation_id: 'shared-line', batch_source: 'enterprise', batch_id: 'second', quantity: 1, returned: 0, eligible: false},
];

test('preserves original batch identity and allows mixed restock and hold', () => {
  assert.deepEqual(buildProductReturnItems(batches, new Map([
    ['returned-0', '2'], ['restocked-0', '1'], ['returned-1', '1'],
  ])), [
    {reservation_id: 'shared-line', batch_source: 'enterprise', batch_id: 'first', quantity: 2, restocked: 1},
    {reservation_id: 'shared-line', batch_source: 'enterprise', batch_id: 'second', quantity: 1, restocked: 0},
  ]);
});

test('omits batches with zero units received', () => {
  assert.deepEqual(buildProductReturnItems(batches, new Map()), []);
});

test('rejects overreturns, fractional units, and ineligible restocking', () => {
  for (const values of [
    [['returned-0', '3']], [['returned-0', '1.5']], [['returned-0', '-1']],
    [['returned-0', '1'], ['restocked-0', '2']], [['returned-1', '1'], ['restocked-1', '1']],
  ]) {
    assert.throws(() => buildProductReturnItems(batches, new Map(values)), /invalid_product_return_selection/);
  }
});
