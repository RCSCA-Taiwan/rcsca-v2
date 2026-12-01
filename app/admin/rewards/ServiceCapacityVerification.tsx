'use client';

import { useRef, useState, type FormEvent } from 'react';
import { getFulfillmentClient } from '../../../lib/reward-fulfillment-api';

type Plan = {
  plan_id: string;
  title: string;
  enterprise_name: string;
  period_year: number;
  period_quarter: number | null;
  approved_points: number;
};

function verificationError(error: unknown) {
  const message = (error as { message?: string })?.message ?? '';
  if (message.includes('admin_required')) return '需要協會管理員權限。';
  if (message.includes('service_plan_not_eligible')) return '此承諾已不符合驗收條件，請重新讀取清單。';
  if (message.includes('service_verification_request_mismatch')) return '此請求與既有驗收紀錄不符，請核對批次清單。';
  return '驗收尚未確認。保留原欄位重送會沿用同一筆請求。';
}

export default function ServiceCapacityVerification({ onVerified }: { onVerified: () => Promise<void> }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef<{ payload: string; id: string } | null>(null);
  const running = useRef(false);

  async function load() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const { data, error } = await getFulfillmentClient().rpc('admin_confirmable_service_plans_v2');
      if (error) throw error;
      setPlans(data);
      setNotice('');
    } catch {
      setNotice('無法讀取可驗收的服務承諾，請確認管理員權限後重試。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const args = {
      p_plan: String(fields.get('plan') ?? ''),
      p_quantity: Number(fields.get('quantity')),
      p_reference: String(fields.get('reference') ?? '').trim(),
    };
    if (!args.p_plan || !Number.isInteger(args.p_quantity) || args.p_quantity < 1 ||
        args.p_quantity > 2147483647 || !args.p_reference) {
      setNotice('請選擇服務承諾，並填寫實際確認名額與確認依據。');
      return;
    }
    const payload = JSON.stringify(args);
    if (pending.current?.payload !== payload) pending.current = { payload, id: crypto.randomUUID() };

    running.current = true;
    setBusy(true);
    try {
      const { error } = await getFulfillmentClient().rpc('admin_verify_service_capacity_v2', {
        ...args, p_operation: pending.current.id,
      });
      if (error) throw error;
      pending.current = null;
      form.reset();
      setNotice(`已驗收 ${args.p_quantity} 席，可在下方批次清單辦理入庫。`);
      await onVerified();
    } catch (error) {
      setNotice(verificationError(error));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>服務批次驗收</h2>
      <p>登錄企業已確認可履行的名額，填寫合作方的確認依據。</p>
      <button type="button" disabled={busy} onClick={() => void load()}>讀取可驗收的服務承諾</button>
      {plans?.length === 0 && <p>目前沒有可驗收的服務承諾。</p>}
      {!!plans?.length && (
        <form className="partnerComposerGrid" onSubmit={save}>
          <label>服務承諾<select name="plan" required disabled={busy} defaultValue="">
            <option value="">請選擇</option>
            {plans.map(plan => (
              <option key={plan.plan_id} value={plan.plan_id}>
                {plan.enterprise_name}｜{plan.title}｜{plan.period_year} 年{plan.period_quarter ? `第 ${plan.period_quarter} 季` : '度'}｜{plan.approved_points} 點
              </option>
            ))}
          </select></label>
          <label>已確認名額<input name="quantity" type="number" min="1" max="2147483647" required disabled={busy}/></label>
          <label>確認依據<textarea name="reference" required maxLength={2000} disabled={busy} placeholder="例如企業確認日期與聯繫紀錄編號"/></label>
          <button disabled={busy}>{busy ? '處理中…' : '登錄驗收'}</button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
