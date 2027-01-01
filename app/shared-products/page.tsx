'use client';

import {useEffect, useRef, useState} from 'react';
import SiteHeader from '../SiteHeader';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

import ProductOrderHistory from './ProductOrderHistory';
import ProductCheckout from './ProductCheckout';

type Catalog = {
  items: {reward_id: string; title: string; point_cost: number; available_quantity: number}[];
  delivery_fee_ntd: number | null;
  checkout_enabled: boolean;
};

export default function SharedProductsPage() {
  const [selectionLocked, setSelectionLocked] = useState(false);
  const [requestedOrder, setRequestedOrder] = useState<{id: string} | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  async function loadCatalog() {
    const version = ++request.current;
    setLoading(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_enterprise_product_catalog_v2');
      if (version !== request.current) return;
      if (error) {
        const denied = error.message === 'active_member_required' || error.code === '42501';
        if (denied) {
          setCatalog(null);
          setQuantities({});
        }
        setMessage(denied ? '請登入並確認本年度會籍有效。' : '商品目錄暫時無法讀取，請重新讀取。');
        return;
      }
      setCatalog(data);
      setQuantities(current => Object.fromEntries((data?.items ?? []).map(item => [
        item.reward_id, Math.min(current[item.reward_id] ?? 0, item.available_quantity),
      ])));
    } catch {
      if (version === request.current) setMessage('連線中斷，請重新讀取商品目錄。');
    } finally {
      if (version === request.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
    return () => { request.current += 1; };
  }, []);

  const selected = (catalog?.items ?? []).map(item => ({
    ...item, quantity: quantities[item.reward_id] ?? 0,
  })).filter(item => item.quantity > 0);
  const items = selected.map(({reward_id, point_cost, quantity}) => ({reward_id, point_cost, quantity}));
  const total = items.reduce((sum, item) => sum + item.point_cost * item.quantity, 0);

  return (
    <main>
      <SiteHeader />
      <section className="portalSection">
        <div className="portalWrap">
          <h1>共享商品</h1>
          <p>商品經協會實體驗收入庫後才會列入會員目錄。兌換資格及配送條件依目前開放狀態顯示。</p>
          <a className="textRoute" href="/shared-services">共享服務與我的服務券</a>
          <p><button type="button" disabled={loading || selectionLocked} onClick={() => void loadCatalog()}>重新讀取商品目錄</button></p>
          {loading && <p role="status">讀取商品中…</p>}
          {message && <p role="status">{message}</p>}
          {catalog?.items.length === 0 && <p>目前沒有可兌換的商品。</p>}
          {catalog && catalog.items.length > 0 && (
            <>
              <ul>
                {catalog.items.map(item => (
                  <li key={item.reward_id}>
                    <h2>{item.title}</h2>
                    <p>每件 {item.point_cost} 點 · 可用 {item.available_quantity} 件</p>
                    <label>
                      {item.title}數量
                      <input type="number" min={0} max={item.available_quantity} step={1}
                        disabled={selectionLocked} value={quantities[item.reward_id] ?? 0}
                        onChange={event => {
                          const value = Math.trunc(event.currentTarget.valueAsNumber || 0);
                          const quantity = Math.max(0, Math.min(item.available_quantity, value));
                          setQuantities(current => ({...current, [item.reward_id]: quantity}));
                        }} />
                    </label>
                  </li>
                ))}
              </ul>
              {selected.length > 0 && (
                <ul aria-label="本次兌換商品摘要">
                  {selected.map(item => (
                    <li key={item.reward_id}>{item.title} · {item.quantity} 件 · {item.point_cost * item.quantity} 點</li>
                  ))}
                </ul>
              )}
              <p aria-live="polite">預估扣除 {total.toLocaleString('zh-TW')} 點</p>
              <p>{catalog.delivery_fee_ntd === null ? '配送費待確認' : `配送費 NT$ ${catalog.delivery_fee_ntd}`}</p>
              {catalog.checkout_enabled && catalog.delivery_fee_ntd === 0
                ? <ProductCheckout catalogReady={!loading && !message} items={items} onViewOrder={id => setRequestedOrder({id})} onSelectionLock={setSelectionLocked} />
                : <p>目前開放試算，兌換尚未開放。</p>}
            </>
          )}
        </div>
      </section>
      <ProductOrderHistory requestedOrder={requestedOrder} />
    </main>
  );
}
