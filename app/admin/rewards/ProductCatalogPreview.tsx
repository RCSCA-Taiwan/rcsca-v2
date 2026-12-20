'use client';

import {useImperativeHandle, useRef, useState, type FormEvent, type Ref} from 'react';
import {downloadCsv} from '../../../lib/download-csv';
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

  const [search, setSearch] = useState('');
  const [minAvailable, setMinAvailable] = useState('');
  const [maxPoints, setMaxPoints] = useState('');
  const [hasFilters, setHasFilters] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const requestNumber = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  useImperativeHandle(ref, () => ({
    showCatalog(catalogId) {
      heading.current?.focus();
      void loadPreview(catalogId);
    },
  }));

  async function loadPreview(catalogId: string | null = null, term = '', minimum = '', maximum = '') {
    const request = ++requestNumber.current;
    setSelectedId(catalogId);
    setSearch(term);
    setMinAvailable(minimum);
    setMaxPoints(maximum);
    setHasFilters(Boolean(term || minimum || maximum));
    setLoading(true);
    setError('');
    setItems(null);
    try {
      const result = await getFulfillmentClient().rpc('admin_search_enterprise_product_catalog_v3', {
        p_search: term || null, p_reward: catalogId,
        p_min_available: minimum ? Number(minimum) : null, p_max_points: maximum ? Number(maximum) : null,
      });
      if (request !== requestNumber.current) return;
      if (result.error) throw result.error;
      setItems(result.data ?? []);
    } catch {
      if (request === requestNumber.current) setError('無法讀取商品目錄，請確認管理員權限後重試。');
    } finally {
      if (request === requestNumber.current) setLoading(false);
    }
  }

  function searchPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void loadPreview(null, search.trim(), minAvailable, maxPoints);
  }

  const visibleItems = items ?? [];
  const totalAvailable = visibleItems.reduce((total, item) => total + item.available_quantity, 0);

  return (
    <section className="portalCard" aria-labelledby="product-catalog-preview">
      <h2 id="product-catalog-preview" ref={heading} tabIndex={-1}>可兌換商品目錄預覽</h2>
      <button type="button" disabled={loading} onClick={() => void loadPreview()}>
        {loading ? '讀取中' : '讀取目前庫存'}
      </button>
      {error && <p role="alert">{error}</p>}
      {selectedId && <p>目錄草稿 <code style={{overflowWrap:'anywhere'}}>{selectedId}</code></p>}
      {error && selectedId && <button type="button" onClick={() => void loadPreview(selectedId)}>重試讀取此草稿</button>}
      {items?.length === 0 && <p role="status">{selectedId
        ? '此草稿目前沒有合格的可兌換庫存。'
        : hasFilters ? '沒有符合搜尋條件的目錄商品。' : '目前沒有合格的可兌換庫存。'}</p>}
      {!selectedId && <form onSubmit={searchPreview}>
        <label htmlFor="product-preview-search">搜尋目錄商品</label>
        <input id="product-preview-search" type="search" value={search} disabled={loading}
          onChange={event => setSearch(event.target.value)} />
        <label htmlFor="product-preview-min-available">最低可用件數</label>
        <input id="product-preview-min-available" type="number" min="0" max="2147483647" step="1" value={minAvailable}
          disabled={loading} onChange={event => setMinAvailable(event.target.value)} />
        <label htmlFor="product-preview-max-points">每件最高兌換點數</label>
        <input id="product-preview-max-points" type="number" min="0" max="2147483647" step="1" value={maxPoints}
          disabled={loading} onChange={event => setMaxPoints(event.target.value)} />
        <button type="submit" disabled={loading}>搜尋庫存</button>
        <button type="button" disabled={loading || (!search && !minAvailable && !maxPoints && !hasFilters)}
          onClick={() => void loadPreview()}>清除目錄搜尋</button>
      </form>}
      {visibleItems.length > 0 && <>
        <p aria-live="polite">顯示 {visibleItems.length} 項商品 · 可用共 {totalAvailable} 件</p>
        <button type="button" onClick={() => downloadCsv([
          ['目錄草稿編號','商品名稱','每件兌換點數','目前可用件數'],
          ...visibleItems.map(item => [item.reward_id,item.title,item.point_cost,item.available_quantity]),
        ], selectedId ? `product-catalog-preview-${selectedId}.csv` : 'product-catalog-preview.csv')}>
          下載顯示的庫存 CSV
        </button>
      </>}
      {visibleItems.length > 0 && (
        <ul>
          {visibleItems.map(item => (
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
