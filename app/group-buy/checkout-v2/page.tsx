'use client';

import {useEffect, useState} from 'react';
import GroupBuyPaymentPreview from './GroupBuyPaymentPreview';
import GroupBuyShipmentPreview from './GroupBuyShipmentPreview';
import SiteHeader from '../../SiteHeader';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Offer = {proposal_id: string; title: string; unit_price: number; remaining: number; methods: string[]};
type AcceptedTerms = {terms: {title: string; description: string | null; group_price: number; fulfillment_terms: string; return_terms: string;
  shipping: {method: string; fee_per_box: number; units_per_box: number; free_from_units: number | null}[]}; accepted_at: string};
type Details = {
  title: string; description: string | null; item_type: string; retail_price: number; group_price: number;
  quantity_limit: number; per_buyer_limit: number | null; fulfillment_terms: string; return_terms: string;
  shipping: {method: string; fee_per_box: number; units_per_box: number; free_from_units: number | null}[];
  photo_paths: string[]; terms_version: string;
};
type Order = {order_id: string; title: string; quantity: number; shipping_fee: number; status: string; expires_at: string};
type Request = {p_proposal: string; p_request: string; p_quantity: number; p_fee: number; p_delivery: Record<string, string>; p_terms_version: string};
const time = new Intl.DateTimeFormat('zh-TW', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei'});
const labels: Record<string, string> = {home: '宅配', convenience_store: '超商取貨'};

export default function GroupBuyCheckoutPreview() {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [selected, setSelected] = useState('');
  const [details, setDetails] = useState<Details | null>(null);
  const [detailMessage, setDetailMessage] = useState('');
  const [detailRevision, setDetailRevision] = useState(0);
  const [termsReceipt, setTermsReceipt] = useState<{orderId: string; result: AcceptedTerms | null} | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [method, setMethod] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [fee, setFee] = useState<number | null>(null);
  const [pending, setPending] = useState<Request | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [loaded, setLoaded] = useState(false);
  const offer = offers.find(item => item.proposal_id === selected);

  async function refresh() {
    const client = getFulfillmentClient();
    const [available, own] = await Promise.all([
      client.rpc('member_group_buy_checkout_previews_v2'), client.rpc('my_group_buy_checkout_previews_v2'),
    ]);
    if (available.error || own.error) throw available.error ?? own.error;
    setOffers(available.data ?? []);
    setOrders(own.data ?? []);
    setLoaded(true);
  }

  useEffect(() => { void refresh().catch(() => setMessage('請登入後重新查詢驗收檔次。')); }, []);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    async function loadDetails() {
      setDetailMessage('讀取商品詳情中。');
      try {
        const client = getFulfillmentClient();
        const {data, error} = await client.rpc('member_group_buy_preview_details_v2', {p_proposal: selected});
        if (error || !data) throw error ?? Error('details_unavailable');
        if (!active) return;
        setDetails(data);
        setDetailMessage('');
        if (data.photo_paths.length > 0) {
          const signed = await client.storage.from('group-buy-application-photos').createSignedUrls(data.photo_paths, 120);
          if (!active) return;
          if (signed.error) {
            setDetailMessage('商品照片暫時無法顯示。');
          } else {
            const urls = signed.data.flatMap(item => item.signedUrl ? [item.signedUrl] : []);
            setPhotos(urls);
            if (urls.length < data.photo_paths.length) setDetailMessage('部分商品照片暫時無法顯示。');
          }
        }
      } catch {
        if (active) setDetailMessage('無法讀取商品詳情，請重新選擇檔次。');
      }
    }
    void loadDetails();
    return () => {active = false;};
  }, [selected, detailRevision]);

  async function quote() {
    if (!offer || !details || !method || !Number.isInteger(quantity) || quantity < 1) return;
    setBusy(true);
    setMessage('');
    setFee(null);
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_group_buy_preview_quote_v2', {
        p_proposal: offer.proposal_id, p_method: method, p_quantity: quantity,
      });
      if (error) throw error;
      setFee(data);
    } catch {
      setMessage('無法取得運費，請核對配送方式及份數。');
    } finally {
      setBusy(false);
    }
  }

  async function checkout(fields?: FormData) {
    if (busy || (!pending && (!fields || !offer || !details || fee === null || !method || fields.get('accept') !== 'on'))) return;
    const delivery = Object.fromEntries(Array.from(fields?.entries() ?? []).filter(([key]) => key !== 'accept').map(([key, value]) => [key, String(value)]));
    const request = pending ?? {p_proposal: selected, p_request: crypto.randomUUID(), p_quantity: quantity,
      p_fee: fee ?? 0, p_delivery: {...delivery, method}, p_terms_version: details?.terms_version ?? ''};
    setPending(request);
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_confirm_group_buy_preview_checkout_v2', request);
      if (error?.message === 'group_buy_preview_terms_changed' || error?.message === 'group_buy_shipping_fee_changed') {
        setPending(null);
        setDetails(null);
        setPhotos([]);
        setFee(null);
        setDetailRevision(value => value + 1);
        setMessage('商品條件或運費已變更，請重新查看條件並確認。');
      } else if (error) {
        if (error.code === 'P0001' || error.code === '23514' || error.code === '23502') setPending(null);
        setMessage(error.message === 'Buyer limit exceeded' ? '已超過此檔限購份數。' :
          error.message === 'Insufficient stock' ? '剩餘份數不足。' : '無法確認保留，請查看紀錄或重試。');
      } else if (data) {
        setPending(null);
        setFee(null);
        setMessage(`已保留驗收訂單 ${data}，保留 30 分鐘。`);
        await refresh();
      }
    } catch {
      setMessage('連線中斷，請重試原保留。');
    } finally {
      setBusy(false);
    }
  }

  async function cancel(order: Order) {
    if (busy || pending || !window.confirm('確定取消這筆驗收訂單並釋出份數？')) return;
    setBusy(true);
    setMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_cancel_group_buy_preview_order_v2', {
        p_order: order.order_id,
      });
      if (error?.message === 'group_buy_preview_already_dispatched') {
        setMessage('這筆驗收單已登錄出貨，請查看測試物流。');
        return;
      }
      if (error) throw error;
      setMessage(data === 'expired' ? '訂單已到期，份數已釋出。' : '訂單已取消，份數已釋出。');
      setFee(null);
      await refresh();
    } catch {
      setMessage('無法確認取消結果，請重新查詢驗收訂單。');
    } finally {
      setBusy(false);
    }
  }

  async function loadTerms(orderId: string) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setTermsReceipt(null);
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_group_buy_preview_order_terms_v2', {p_order: orderId});
      if (error) throw error;
      setTermsReceipt({orderId, result: data});
    } catch {
      setMessage('無法讀取原訂單條件，請再試一次。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <SiteHeader />
      <section className="portalSection"><div className="portalWrap">
        <h1>共享團購下單驗收</h1>
        <a className="textRoute" href="/group-buy">返回共享團購</a>
        <p>請使用合成收件資料。驗收單不收款、不出貨。</p>
        {message && <p role="status">{message}</p>}
        <button type="button" disabled={busy} onClick={() => void refresh().catch(() => setMessage('無法更新驗收資料。'))}>重新查詢</button>
        {loaded && offers.length === 0 && <p>目前沒有可驗收的檔次。</p>}
        {offers.length > 0 && <fieldset disabled={busy || Boolean(pending)}>
          <label>檔次 <select value={selected} onChange={event => {if (selected === event.target.value) return;
            setDetails(null); setPhotos([]); setDetailMessage(''); setSelected(event.target.value); setMethod(''); setFee(null);}}>
            <option value="">選擇檔次</option>
            {offers.map(item => <option key={item.proposal_id} value={item.proposal_id}>{item.title}</option>)}
          </select></label>
          {offer && <>
            <p>每份 NT$ {offer.unit_price} · 剩餘 {offer.remaining} 份</p>
            {detailMessage && <p role="status">{detailMessage}</p>}
            {details && <>
              <p>{details.item_type === 'bundle' ? '固定組合' : '單一商品'} · 市售參考 NT$ {details.retail_price}
                {details.per_buyer_limit !== null && ` · 每位買家限購 ${details.per_buyer_limit} 份`}</p>
              {details.description && <p>{details.description}</p>}
              {photos.map((url, index) => <img key={url} src={url} alt={`${offer.title}照片 ${index + 1}`}
                width={160} style={{maxWidth:'100%', height:'auto'}} />)}
              <dl>
                <dt>交付說明</dt><dd>{details.fulfillment_terms}</dd>
                <dt>退貨說明</dt><dd>{details.return_terms}</dd>
              </dl>
              <ul>{details.shipping.map(rate => <li key={rate.method}>
                {labels[rate.method] ?? rate.method} · 每箱 NT$ {rate.fee_per_box} · 每箱最多 {rate.units_per_box} 份
                {rate.free_from_units !== null && ` · 單筆滿 ${rate.free_from_units} 份免運`}
              </li>)}</ul>
            </>}
            <label>數量 <input type="number" min={1} max={100} step={1} value={quantity || ''} onChange={event => {setQuantity(event.target.valueAsNumber || 0); setFee(null);}} /></label>
            <label>配送 <select value={method} onChange={event => {setMethod(event.target.value); setFee(null);}}>
              <option value="">選擇配送</option>
              {offer.methods.map(item => <option key={item} value={item}>{labels[item] ?? item}</option>)}
            </select></label>
            <button type="button" disabled={!details || !method || quantity < 1 || quantity > offer.remaining} onClick={() => void quote()}>查詢運費</button>
          </>}
        </fieldset>}
        {offer && fee !== null && <form onSubmit={event => {event.preventDefault(); void checkout(new FormData(event.currentTarget));}}>
          <p>運費 NT$ {fee} · 合計 NT$ {(offer.unit_price * quantity + fee).toLocaleString('zh-TW', {maximumFractionDigits: 2})}</p>
          <fieldset disabled={busy || Boolean(pending)}>
            <label><input type="checkbox" name="accept" required /> 我已確認商品、配送費及交付與退貨條件</label>
            <label>收件人 <input name="name" maxLength={100} required /></label>
            <label>電話 <input name="phone" type="tel" minLength={5} maxLength={32} required /></label>
            {method === 'home' ? <label>地址 <input name="address" maxLength={300} required /></label> : <>
              <label>超商品牌 <input name="chain" maxLength={40} required /></label>
              <label>門市代碼 <input name="store_code" maxLength={40} required /></label>
              <label>門市名稱 <input name="store_name" maxLength={100} required /></label>
            </>}
          </fieldset>
          {!pending && <button type="submit" disabled={busy}>確認保留驗收單</button>}
        </form>}
        {pending && <button type="button" disabled={busy} onClick={() => void checkout()}>重試原保留</button>}
        {orders.length > 0 && <>
          <h2>我的驗收訂單</h2>
          <ul>{orders.map(order => (
            <li key={order.order_id}>{order.title} · {order.quantity} 份 · 運費 NT$ {order.shipping_fee} · {order.status === 'reserved' ? `保留至 ${time.format(new Date(order.expires_at))}` : order.status === 'expired' ? '已到期' : order.status === 'cancelled' ? '已取消' : order.status}
              <button type="button" disabled={busy} onClick={() => void loadTerms(order.order_id)}>查看原訂單條件</button>
              {termsReceipt?.orderId === order.order_id && (termsReceipt.result ? (
                <div>
                  <p>{termsReceipt.result.terms.title} · 每份 NT$ {termsReceipt.result.terms.group_price}</p>
                  {termsReceipt.result.terms.description && <p>{termsReceipt.result.terms.description}</p>}
                  <p>交付 {termsReceipt.result.terms.fulfillment_terms}</p>
                  <p>退貨 {termsReceipt.result.terms.return_terms}</p>
                  <p>確認於 {time.format(new Date(termsReceipt.result.accepted_at))}</p>
                </div>
              ) : <p>這筆驗收單沒有保存條件紀錄。</p>)}
              {order.status === 'reserved' && <button type="button" disabled={busy || Boolean(pending)} onClick={() => void cancel(order)}>取消保留</button>}
            </li>
          ))}</ul>
        </>}
        {orders.length > 0 && <><GroupBuyPaymentPreview orders={orders} /><GroupBuyShipmentPreview /></>}
      </div></section>
    </main>
  );
}
