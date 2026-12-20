'use client';

import {useImperativeHandle, useRef, useState, type Ref} from 'react';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Item = {
  reward_id: string;
  title: string;
  point_cost: number;
  available_quantity: number;
};

export type ProductCatalogPreviewHandle = {showCatalog: (catalogId: string) => void};

export default function ProductCatalogPreview({onTrace, ref}: {
  onTrace: (catalogId: string) => void;
  ref?: Ref<ProductCatalogPreviewHandle>;
}) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const requestNumber = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useImperativeHandle(ref, () => ({
    showCatalog(catalogId) {
      heading.current?.focus();
      void loadPreview(catalogId);
    },
  }));

  async function loadPreview(catalogId: string | null = null) {
    const request = ++requestNumber.current;
    setSelectedId(catalogId);
    setLoading(true);
    setError('');
    setItems(null);
    try {
      const query = getFulfillmentClient().rpc('admin_preview_enterprise_product_catalog_v2');
      const result = await (catalogId ? query.eq('reward_id',catalogId) : query);
      if (request !== requestNumber.current) return;
      if (result.error) throw result.error;
      setItems(result.data ?? []);
    } catch {
      if (request === requestNumber.current) setError('無法讀取商品目錄，請確認管理員權限後重試。');
    } finally {
      if (request === requestNumber.current) setLoading(false);
    }
  }

  return (
    <section className="portalCard" aria-labelledby="product-catalog-preview">
      <h2 id="product-catalog-preview" ref={heading} tabIndex={-1}>可兌換商品目錄預覽</h2>
      <button type="button" disabled={loading} onClick={() => void loadPreview()}>
        {loading ? '讀取中' : '讀取目前庫存'}
      </button>
      {error && <p role="alert">{error}</p>}
      {selectedId && <p>目錄草稿 <code style={{overflowWrap:'anywhere'}}>{selectedId}</code></p>}
      {error && selectedId && <button type="button" onClick={() => void loadPreview(selectedId)}>重試讀取此草稿</button>}
      {items?.length === 0 && <p>{selectedId ? '此草稿目前沒有合格的可兌換庫存。' : '目前沒有合格的可兌換庫存。'}</p>}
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
