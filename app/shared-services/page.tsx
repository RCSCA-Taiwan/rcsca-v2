'use client';

import {useEffect, useRef, useState} from 'react';
import MemberServiceBookings from './MemberServiceBookings';
import ServiceVoucherCode from './ServiceVoucherCode';
import PreissuedServiceCredential from './PreissuedServiceCredential';
import MemberServiceDelivery from './MemberServiceDelivery';
import SiteHeader from '../SiteHeader';
import {getFulfillmentClient} from '../../lib/reward-fulfillment-api';

type Service = {reward_id: string; title: string; points: number; available_quantity: number; checkout_enabled: boolean; booking_conditions: string | null;
  included_services: string | null; valid_from: string | null; valid_until: string | null; terms_version: string};
type Voucher = {issuance_id: string; title: string; points: number; status: string; valid_until: string | null;
  valid_from: string | null; booking_enabled: boolean; preissued: boolean; delivery_status: string | null; resolution_note: string | null; serial_number: string | null; booking_conditions: string | null; included_services: string | null};
type Request = {p_request: string; p_reward: string; p_points: number; p_terms_version: string};

const labels: Record<string, string> = {issued: '可使用', redeemed: '已核銷', cancelled: '已取消', expired: '已到期'};
const checkoutErrors: Record<string, string> = {
  service_checkout_closed: '目前未開放此服務兌換。',
  active_member_required: '請確認本年度會籍有效。',
  insufficient_points: '共享點不足。',
  service_terms_changed: '可兌換服務的條件已更新，請核對新條件後再送出。',
  service_points_changed: '服務點數已變更，請重新載入目錄。',
  service_voucher_unavailable: '服務名額已不足，請重新載入目錄。',
};

export default function SharedServicesPage() {
  const [services, setServices] = useState<Service[] | null>(null);
  const [vouchers, setVouchers] = useState<Voucher[] | null>(null);
  const [catalogMessage, setCatalogMessage] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(true);
  const catalogRequest = useRef(0);
  const [voucherMessage, setVoucherMessage] = useState('');
  const [voucherLoading, setVoucherLoading] = useState(true);
  const voucherRequest = useRef(0);
  const [checkoutMessage, setCheckoutMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Request | null>(null);

  async function loadCatalog() {
    const request = ++catalogRequest.current;
    setCatalogLoading(true);
    setCatalogMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_enterprise_service_offers_v2');
      if (request !== catalogRequest.current) return;
      if (error) {
        const denied = error.message === 'active_member_required' || error.code === '42501';
        if (denied) setServices(null);
        setCatalogMessage(denied ? '請登入並確認本年度會籍有效，或稍後重試。' : '暫時無法讀取服務目錄。');
        return;
      }
      setServices(data ?? []);
    } catch {
      if (request !== catalogRequest.current) return;
      setCatalogMessage('暫時無法讀取服務目錄。');
    } finally {
      if (request === catalogRequest.current) setCatalogLoading(false);
    }
  }

  async function loadVouchers() {
    const request = ++voucherRequest.current;
    setVoucherLoading(true);
    try {
      const {data, error, status} = await getFulfillmentClient().rpc('member_enterprise_service_voucher_details_v4');
      if (request !== voucherRequest.current) return;
      if (error) {
        const denied = status === 401 || status === 403 || error.code === '42501'
          || ['login_required', 'active_member_required'].includes(error.message);
        if (denied) setVouchers(null);
        setVoucherMessage(denied ? '請登入查詢服務券，或稍後重試。' : '暫時無法更新服務券，請重新查詢。');
        return;
      }
      setVouchers(data ?? []);
      setVoucherMessage('');
    } catch {
      if (request === voucherRequest.current) setVoucherMessage('暫時無法更新服務券，請重新查詢。');
    } finally {
      if (request === voucherRequest.current) setVoucherLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
    void loadVouchers();
    return () => {
      catalogRequest.current += 1;
      voucherRequest.current += 1;
    };
  }, []);

  async function checkout(service?: Service) {
    if (busy || (!pending && (!service || catalogLoading || catalogMessage))) return;
    if (!pending && service && !window.confirm(`確定扣除 ${service.points} 點兌換「${service.title}」？`)) return;
    const request = pending ?? (service && {
      p_request: crypto.randomUUID(), p_reward: service.reward_id, p_points: service.points, p_terms_version: service.terms_version,
    });
    if (!request) return;
    setPending(request);
    setBusy(true);
    setCheckoutMessage('');
    try {
      const {data, error} = await getFulfillmentClient().rpc('member_issue_enterprise_service_offer_v2', request);
      if (data && !error) {
        setPending(null);
        setCheckoutMessage('已發券，請在「我的服務券」查看。');
        await Promise.all([loadCatalog(), loadVouchers()]);
      } else if (error && checkoutErrors[error.message] && (!pending || error.message === 'service_terms_changed')) {
        setPending(null);
        setCheckoutMessage(checkoutErrors[error.message]);
        await loadCatalog();
      } else {
        setCheckoutMessage('兌換狀態未確認，請查詢我的服務券或重試原兌換。');
      }
    } catch {
      setCheckoutMessage('連線中斷，請查詢我的服務券或重試原兌換。');
    } finally {
      setBusy(false);
    }
  }

  const vouchersRefreshing = voucherLoading || Boolean(voucherMessage);

  return (
    <main>
      <SiteHeader />
      <section className="portalSection">
        <div className="portalWrap">
          <h1>共享服務</h1>
          <p>服務須經協會確認可履行名額。請登入有效會員帳號查閱目錄、使用條件與自己的服務券。</p>
          <a className="textRoute" href="/shared-products">共享商品</a>
          <button type="button" disabled={catalogLoading || busy} onClick={() => void loadCatalog()}>重新讀取服務目錄</button>
          {catalogLoading && <p role="status">正在讀取服務目錄。</p>}
          {catalogMessage && <p role="status">{catalogMessage}</p>}
          {services?.length === 0 && <p>目前沒有可兌換的服務。</p>}
          <ul>
            {services?.map(service => (
              <li key={service.reward_id}>
                <h2>{service.title}</h2>
                <p>{service.points} 點 · 可用 {service.available_quantity} 份</p>
                {service.included_services && <p>包含項目：{service.included_services}</p>}
                {service.booking_conditions && <p>預約條件：{service.booking_conditions}</p>}
                {service.valid_from && <p>可使用起日 {service.valid_from}</p>}
                {service.valid_until && <p>有效至 {service.valid_until}</p>}
                {service.checkout_enabled
                  ? <button type="button" disabled={catalogLoading || !!catalogMessage || busy || Boolean(pending)} onClick={() => void checkout(service)}>兌換服務券</button>
                  : <p>兌換尚未開放</p>}
              </li>
            ))}
          </ul>
          {pending && <button type="button" disabled={busy} onClick={() => void checkout()}>重試原兌換</button>}
          {checkoutMessage && <p role="status">{checkoutMessage}</p>}
          <h2>我的服務券</h2>
          <button type="button" disabled={busy || voucherLoading} onClick={() => void loadVouchers()}>重新查詢</button>
          {voucherLoading && <p role="status">正在查詢服務券。</p>}
          {voucherMessage && <p role="status">{voucherMessage}</p>}
          {vouchers?.length === 0 && <p>目前沒有服務券。</p>}
          <ul>
            {vouchers?.map(voucher => (
              <li key={voucher.issuance_id}>
                <h3>{voucher.title}</h3>
                <p>{labels[voucher.status] ?? voucher.status} · {voucher.points} 點{voucher.valid_until && ` · 有效至 ${voucher.valid_until}`}</p>
                {voucher.included_services && <p>包含項目：{voucher.included_services}</p>}
                {voucher.booking_conditions && <p>預約條件：{voucher.booking_conditions}</p>}
                {voucher.valid_from && <p>可使用起日 {voucher.valid_from}</p>}
                {!vouchersRefreshing && voucher.preissued && voucher.serial_number && <PreissuedServiceCredential issuanceId={voucher.issuance_id} />}
                {voucher.delivery_status && <MemberServiceDelivery issuanceId={voucher.issuance_id}
                  status={voucher.delivery_status} resolution={voucher.resolution_note}
                  refreshing={vouchersRefreshing} onChange={loadVouchers}
                  onAccessDenied={() => {
                    voucherRequest.current += 1;
                    setVouchers(null);
                    setVoucherLoading(false);
                    setVoucherMessage('請登入查詢服務券，或稍後重試。');
                  }} />}
                {!vouchersRefreshing && voucher.serial_number && <ServiceVoucherCode key={voucher.serial_number} serial={voucher.serial_number} />}
              </li>
            ))}
          </ul>
          {vouchers && <MemberServiceBookings vouchers={vouchersRefreshing ? [] : vouchers} />}
        </div>
      </section>
    </main>
  );
}
