type ReturnBatch = {
  reservation_id: string;
  batch_source: string;
  batch_id: string;
  quantity: number;
  returned: number;
  eligible: boolean;
};

export function buildProductReturnItems(batches: ReturnBatch[], values: Pick<FormData, 'get'>) {
  const items = [];
  for (const [index, batch] of batches.entries()) {
    const quantity = Number(values.get(`returned-${index}`) ?? 0);
    const restocked = Number(values.get(`restocked-${index}`) ?? 0);
    if (!Number.isSafeInteger(quantity) || !Number.isSafeInteger(restocked)
      || quantity < 0 || quantity > batch.quantity - batch.returned
      || restocked < 0 || restocked > quantity || (!batch.eligible && restocked > 0)) {
      throw new Error('invalid_product_return_selection');
    }
    if (quantity > 0) {
      items.push({
        reservation_id: batch.reservation_id,
        batch_source: batch.batch_source,
        batch_id: batch.batch_id,
        quantity,
        restocked,
      });
    }
  }
  return items;
}
