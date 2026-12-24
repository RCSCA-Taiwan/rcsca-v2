'use client';

import { useRef, useState, type FormEvent } from 'react';
import ServiceCapacityVerification from './ServiceCapacityVerification';
import { getFulfillmentClient } from '../../../lib/reward-fulfillment-api';

type Receipt = {
  receipt_id: string;
  title: string;
  enterprise_name: string;
  verified_quantity: number;
  entered_quantity: number;
};

const serviceKinds = {
  photography: '攝影',
  lodging: '住宿',
  appointment: '預約服務',
  event: '固定場次',
  other: '其他服務',
};

function intakeError(message: string) {
  if (message.includes('admin_required')) return '需要協會管理員權限。';
  if (message.includes('Verified service capacity exhausted')) return '此批名額已全部入庫，請重新讀取清單。';
  if (message.includes('Service receipt not eligible')) return '此批名額的驗收狀態已變更，請重新讀取清單。';
  return '入庫尚未確認。保留原欄位重送會沿用同一筆請求。';
}

export default function ConfirmedServiceIntake() {
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [receiptId, setReceiptId] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ payload: string; id: string } | null>(null);
  const running = useRef(false);

  async function loadReceipts() {
    const { data, error } = await getFulfillmentClient().rpc('admin_confirmed_service_receipts_v2');
    if (error) throw error;
    setReceipts(data);
    setReceiptId(current => data.some(receipt => receipt.receipt_id === current) ? current : '');
  }

  async function refresh() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await loadReceipts();
      setNotice('');
    } catch {
      setNotice('無法讀取已驗收名額，請確認管理員權限後重試。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current || !receiptId) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const args = {
      p_receipt: receiptId,
      p_service_kind: String(fields.get('kind')),
      p_booking_conditions: String(fields.get('booking')).trim(),
      p_included_services: String(fields.get('included')).trim(),
    };
    if (!args.p_booking_conditions || !args.p_included_services) {
      setNotice('請填寫預約條件與包含內容。');
      return;
    }
    const payload = JSON.stringify(args);
    if (operation.current?.payload !== payload) operation.current = { payload, id: crypto.randomUUID() };

    running.current = true;
    setBusy(true);
    try {
      const { error } = await getFulfillmentClient().rpc('admin_confirmed_service_intake_v2', {
        ...args, p_operation: operation.current.id,
      });
      if (error) throw error;
      operation.current = null;
      form.reset();
      setNotice('已入庫 1 筆服務供應。');
      try {
        await loadReceipts();
      } catch {
        setReceipts(null);
        setReceiptId('');
        setNotice('已入庫 1 筆服務供應。清單更新失敗，請重新讀取。');
      }
    } catch (error) {
      setNotice(intakeError((error as { message?: string })?.message ?? ''));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <>
    <ServiceCapacityVerification onVerified={refresh}/>
    <section className="panel" aria-labelledby="confirmed-service-intake">
      <h2 id="confirmed-service-intake">已驗收服務名額與憑證入庫</h2>
      <p>每次入庫一席已驗收名額或一張預供電子憑證。入庫後保留為目錄草稿。</p>
      <button type="button" disabled={busy} onClick={() => void refresh()}>讀取已驗收名額</button>
      {receipts?.length === 0 && <p>目前沒有待入庫的已驗收名額。</p>}
      {!!receipts?.length && (
        <form className="partnerComposerGrid" onSubmit={save}>
          <label>驗收批次<select aria-label="驗收批次" required disabled={busy} value={receiptId} onChange={event => setReceiptId(event.target.value)}>
            <option value="">請選擇</option>
            {receipts.map(receipt => (
              <option key={receipt.receipt_id} value={receipt.receipt_id}>
                {receipt.enterprise_name}｜{receipt.title}｜待入庫 {receipt.verified_quantity - receipt.entered_quantity} 席
              </option>
            ))}
          </select></label>
          <label>服務類型<select name="kind" disabled={busy} defaultValue="appointment">
            {Object.entries(serviceKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
          </select></label>
          <label>預約條件<textarea name="booking" disabled={busy} required maxLength={4000}/></label>
          <label>包含內容<textarea name="included" disabled={busy} required maxLength={4000}/></label>
          <button disabled={busy || !receiptId}>{busy ? '處理中…' : '入庫 1 筆'}</button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
    </>
  );
}
