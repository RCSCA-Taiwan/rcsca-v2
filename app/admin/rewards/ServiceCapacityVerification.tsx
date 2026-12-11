'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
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
  if (message === 'invalid_preissued_service_verification') return '請核對業者憑證、效期與驗收依據。';
  if (message === 'preissued_service_voucher_expired') return '業者憑證已過期。';
  if (message === 'preissued_service_voucher_duplicate') return '此企業已登錄相同的業者憑證。';
  return '驗收尚未確認。保留原欄位重送會沿用同一筆請求。';
}

export default function ServiceCapacityVerification({ onVerified }: { onVerified: () => Promise<void> }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [preissued, setPreissued] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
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
    const credential = {
      p_provider_code: String(fields.get('providerCode') ?? '').trim(),
      p_expires_on: String(fields.get('expiresOn') ?? ''),
    };
    if (!args.p_plan || !args.p_reference || (preissued
      ? !credential.p_provider_code || !credential.p_expires_on
      : !Number.isInteger(args.p_quantity) || args.p_quantity < 1 || args.p_quantity > 2147483647)) {
      setNotice(preissued ? '請填寫業者憑證、效期與驗收依據。' : '請選擇服務承諾，並填寫實際確認名額與確認依據。');
      return;
    }
    const payload = JSON.stringify({ ...args, credential, preissued });
    if (pending.current?.payload !== payload) pending.current = { payload, id: crypto.randomUUID() };

    running.current = true;
    setBusy(true);
    try {
      const client = getFulfillmentClient();
      const p_operation = pending.current.id;
      const { error } = preissued
        ? await client.rpc('admin_verify_preissued_service_voucher_v2', {
          p_plan: args.p_plan, p_reference: args.p_reference, ...credential, p_operation,
        })
        : await client.rpc('admin_verify_service_capacity_v2', { ...args, p_operation });
      if (error) throw error;
      pending.current = null;
      form.reset();
      if (preissued) {
        setNotice('已驗收並登錄 1 張預供電子憑證。');
      } else {
        setNotice(`已驗收 ${args.p_quantity} 席，可在下方批次清單辦理入庫。`);
        await onVerified();
      }
    } catch (error) {
      setNotice(verificationError(error));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="service-capacity-verification">
      <h2 id="service-capacity-verification">服務批次驗收</h2>
      <p>登錄企業已確認可履行的名額或已提供的電子憑證。</p>
      <button type="button" disabled={!ready || busy} onClick={() => void load()}>讀取可驗收的服務承諾</button>
      {plans?.length === 0 && <p>目前沒有可驗收的服務承諾。</p>}
      {!!plans?.length && (
        <form className="partnerComposerGrid" onSubmit={save}>
          <label>服務承諾<select name="plan" aria-label="服務承諾" required disabled={busy} defaultValue="">
            <option value="">請選擇</option>
            {plans.map(plan => (
              <option key={plan.plan_id} value={plan.plan_id}>
                {plan.enterprise_name}｜{plan.title}｜{plan.period_year} 年{plan.period_quarter ? `第 ${plan.period_quarter} 季` : '度'}｜{plan.approved_points} 點
              </option>
            ))}
          </select></label>
          <label>驗收種類<select aria-label="驗收種類" value={preissued ? 'preissued' : 'capacity'}
            disabled={busy} onChange={event => setPreissued(event.target.value === 'preissued')}>
            <option value="capacity">已確認名額</option>
            <option value="preissued">預供電子憑證</option>
          </select></label>
          {preissued ? <>
            <label>業者憑證<input name="providerCode" type="password" autoComplete="off" required maxLength={512} disabled={busy}/></label>
            <label>憑證到期日<input name="expiresOn" type="date" required disabled={busy}/></label>
          </> : <label>已確認名額<input name="quantity" type="number" min="1" max="2147483647" required disabled={busy}/></label>}
          <label>確認依據<textarea name="reference" required maxLength={2000} disabled={busy} placeholder="例如企業確認日期與聯繫紀錄編號"/></label>
          <button disabled={busy}>{busy ? '處理中…' : '登錄驗收'}</button>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
