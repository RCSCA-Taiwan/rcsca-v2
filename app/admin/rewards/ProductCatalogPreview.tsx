'use client';

import {useState} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Item = {
  reward_id: string;
  title: string;
  point_cost: number;
  available_quantity: number;
};

export default function ProductCatalogPreview({onTrace}: {onTrace: (catalogId: string) => void}) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function loadPreview() {
    setLoading(true);
    setError('');
    setItems(null);
    try {
      const result = await getFulfillmentClient().rpc('admin_preview_enterprise_product_catalog_v2');
      if (result.error) throw result.error;
      setItems(result.data ?? []);
    } catch {
      setError('無法讀取商品目錄，請確認管理員權限後重試。');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="portalCard" aria-labelledby="product-catalog-preview">
      <h2 id="product-catalog-preview">可兌換商品目錄預覽</h2>
      <button type="button" disabled={loading} onClick={() => void loadPreview()}>
        {loading ? '讀取中' : '讀取目前庫存'}
      </button>
      {error && <p role="alert">{error}</p>}
      {items?.length === 0 && <p>目前沒有合格的可兌換庫存。</p>}
      {items && items.length > 0 && (
        <ul>
          {items.map(item => (
            <li key={item.reward_id}>
              {item.title} · 每件 {item.point_cost} 點 · 可用 {item.available_quantity} 件
              <button type="button" onClick={() => onTrace(item.reward_id)}>查閱來源驗收批次</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
