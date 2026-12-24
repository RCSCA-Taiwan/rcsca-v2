'use client';

import V2WorksheetDownload from '../../components/V2WorksheetDownload';
import {useEffect, useRef, useState} from 'react';
import {prepareCommunityImage} from '../../../lib/community-images';
import GroupBuyApplicationPhotos from '../GroupBuyApplicationPhotos';
import SiteHeader from '../../SiteHeader';
import {getFulfillmentClient} from '../../../lib/reward-fulfillment-api';

type Options = {enabled: boolean; individual: boolean; enterprises: {id: string; name: string}[]};
type Application = {id: string; title: string; status: string; application_review_note: string | null; scheduled_week: string | null};
type Request = {
  p_request: string; p_enterprise: string | null;
  p_application: Record<string, string | Record<string, string>[]>;
};
const deliveryMethods = [{key: 'home', label: '宅配'}, {key: 'convenience_store', label: '超商取貨'}];
const labels: Record<string, string> = {submitted: '待審核', approved: '已核准', rejected: '未通過',
  scheduled: '已排程', open: '開團中', closed: '已結束', cancelled: '已取消'};

export default function GroupBuyApplicationPage() {
  const [options, setOptions] = useState<Options | null>(null);
  const [applications, setApplications] = useState<Application[]>([]);
  const [identity, setIdentity] = useState('');
  const [methods, setMethods] = useState<string[]>([]);
  const [pending, setPending] = useState<Request | null>(null);
  const photos = useRef<{files: File[]; paths: string[]}>({files: [], paths: []});
  const giftPhotos = useRef<Record<number, File>>({});
  const giftPaths = useRef(new WeakMap<File, string>());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadApplications() {
    const {data, error} = await getFulfillmentClient().rpc('my_group_buy_application_reviews_v2');
    if (!error) setApplications(data ?? []);
  }

  useEffect(() => {
    async function initialize() {
      try {
        const {data, error} = await getFulfillmentClient().rpc('group_buy_application_options_v2');
        if (error || !data) throw error;
        setOptions(data);
        if (data.enabled) await loadApplications();
      } catch {
        setMessage('請登入後重新開啟申請頁。');
      }
    }
    void initialize();
  }, []);

  async function submit(fields?: FormData) {
    if (busy) return;
    const read = (key: string) => String(fields?.get(key) ?? '').trim();
    const request = pending ?? (fields && identity && {
      p_request: crypto.randomUUID(),
      p_enterprise: identity === 'individual' ? null : identity,
      p_application: {
        title: read('title'), description: read('description'), item_type: read('item_type'),
        retail_price: read('retail_price'), group_price: read('group_price'), quantity_limit: read('quantity_limit'), per_buyer_limit: read('per_buyer_limit'),
        shipping: methods.map(method => ({method, fee_per_box: read(method + '_fee'),
          units_per_box: read(method + '_units'), free_from_units: read(method + '_free')})),
        retail_evidence: read('retail_evidence'), fulfillment_terms: read('fulfillment_terms'), return_terms: read('return_terms'),
        gifts: identity === 'individual' ? [1, 2].map(n => ({title: read(`gift_title_${n}`), description: read(`gift_description_${n}`), reference_value: read(`gift_value_${n}`), delivery_terms: read(`gift_delivery_${n}`)})) : [],
      },
    });
    if (!request) return;
    setPending(request);
    setBusy(true);
    setMessage('');
    let submitted = false;
    try {
      const client = getFulfillmentClient();
      const uploads = photos.current;
      const items = request.p_application.gifts;
      const giftFiles = Array.isArray(items) ? items.map((_, index) => giftPhotos.current[index + 1]) : [];
      if (giftFiles.some(file => !file)) throw Error('gift_photo_required');
      if (uploads.files.length > uploads.paths.length || giftFiles.some(file => !giftPaths.current.has(file))) {
        const {data, error} = await client.auth.getUser();
        if (error || !data.user) throw error ?? Error('login_required');
        const userId = data.user.id;
        async function upload(file: File) {
          const image = await prepareCommunityImage(file);
          try {
            const path = `${userId}/${crypto.randomUUID()}.jpg`;
            const uploaded = await client.storage.from('group-buy-application-photos').upload(path, image.blob, {contentType: 'image/jpeg'});
            if (uploaded.error) throw uploaded.error;
            return path;
          } finally {
            URL.revokeObjectURL(image.url);
          }
        }
        for (const file of uploads.files.slice(uploads.paths.length)) uploads.paths.push(await upload(file));
        for (const file of giftFiles) if (!giftPaths.current.has(file)) giftPaths.current.set(file, await upload(file));
      }
      const application = {...request.p_application, gifts: Array.isArray(items)
        ? items.map((item, index) => ({...item, photo_path: giftPaths.current.get(giftFiles[index]) ?? ''})) : []};
      submitted = true;
      const {data, error} = await client.rpc('submit_group_buy_application_with_photos_v2', {...request, p_application: application, p_photos: uploads.paths});
      if (error) {
        if (error.code === 'P0001' && !pending) setPending(null);
        const rules: Record<string, string> = {
          invalid_group_buy_gift_photos: '無法附加共享品照片，請為兩件共享品各選不同的照片。',
          invalid_group_buy_gifts: '請補齊兩件共享品的照片、參考價值及交付方式。',
          invalid_group_buy_photos: '無法附加商品照片，請重新選擇後送審。',
          invalid_group_buy_shipping: '請確認配送方式、每箱份數與免運門檻。',
          invalid_group_buy_buyer_limit: '限購份數須介於 1 份及該檔總量之間。',
        };
        setMessage(rules[error.message] ?? (error.message === 'group_price_must_be_lower'
          ? '團購價必須低於市售價。' : '無法確認送審，請核對填寫內容或重試原申請。'));
      } else if (data) {
        setPending(null);
        setIdentity('');
        setMethods([]);
        photos.current = {files: [], paths: []};
        giftPhotos.current = {};
        setMessage(`已送交審核。申請編號 ${data}`);
        await loadApplications();
      }
    } catch {
      if (!submitted) setPending(null);
      setMessage(submitted ? '連線中斷，可重試原申請。' : '照片上傳未完成，請檢查檔案或重新送審。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <SiteHeader />
      <section className="portalSection">
        <div className="portalWrap">
          <h1>共享團購申請驗收</h1><p><V2WorksheetDownload worksheet="group-buy-proposals" /></p>
          <p>此入口供授權人員驗收申請流程。正式收件待協會公告。</p>
          <a className="textRoute" href="/group-buy">返回共享團購</a>
          {options?.enabled && <p><a className="textRoute" href="/group-buy/dispatch-preview">發起者出貨驗收 →</a></p>}
          {!options && !message && <p>查詢申請資格中。</p>}
          {options && !options.enabled && <p>目前未開放送件。</p>}
          {options?.enabled && !options.individual && options.enterprises.length === 0 && <p>目前沒有可用的申請身分。</p>}
          {message && <p role="status">{message}</p>}
          {options?.enabled && (options.individual || options.enterprises.length > 0) && (
            <form onSubmit={event => {event.preventDefault(); void submit(new FormData(event.currentTarget));}}>
              <fieldset disabled={busy || Boolean(pending)}>
                <label>發起身分 <select required value={identity} onChange={event => {setIdentity(event.currentTarget.value); giftPhotos.current = {};}}>
                  <option value="">選擇身分</option>
                  {options.individual && <option value="individual">個人會員</option>}
                  {options.enterprises.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select></label>
                {identity && <>
                  <label>商品或組合名稱 <input name="title" required maxLength={180} /></label>
                  <label>類型 <select name="item_type"><option value="product">單一商品</option><option value="bundle">固定組合</option></select></label>
                  <label>商品說明 <textarea name="description" required maxLength={2000} /></label>
                  <label>商品照片（選填，最多 5 張）
                    <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={event => {
                      const input = event.currentTarget;
                      const files = Array.from(input.files ?? []);
                      if (files.length > 5) {
                        input.value = '';
                        photos.current = {files: [], paths: []};
                        setMessage('最多可附 5 張商品照片。');
                        return;
                      }
                      photos.current = {files, paths: []};
                      setMessage('');
                    }} />
                  </label>
                  <label>市售價 <input name="retail_price" type="number" min="0.01" step="0.01" required /></label>
                  <label>團購價 <input name="group_price" type="number" min="0.01" step="0.01" required /></label>
                  <label>市售價佐證 <textarea name="retail_evidence" required maxLength={800} /></label>
                  <label>供應份數 <select name="quantity_limit"><option value="50">50 份</option><option value="100">100 份</option></select></label>
                  <label>每位買家限購份數 <input name="per_buyer_limit" type="number" min={1} max={100} step={1} required /></label>
                  <fieldset>
                    <legend>配送方式與運費</legend>
                    {deliveryMethods.map(({key, label}) => (
                      <div key={key}>
                        <label><input type="checkbox" checked={methods.includes(key)} onChange={event => {
                          const enabled = event.currentTarget.checked;
                          setMethods(current => enabled ? [...current, key] : current.filter(method => method !== key));
                        }} /> {label}</label>
                        {methods.includes(key) && <>
                          <label>每箱運費 <input name={key + '_fee'} type="number" min={0} max={99999999.99} step="0.01" required /></label>
                          <label>每箱最多份數 <input name={key + '_units'} type="number" min={1} max={100} step={1} required /></label>
                          <label>單筆免運份數（選填） <input name={key + '_free'} type="number" min={1} max={100} step={1} /></label>
                        </>}
                      </div>
                    ))}
                  </fieldset>
                  <label>交付說明 <textarea name="fulfillment_terms" required maxLength={1000} /></label>
                  <label>退貨說明 <textarea name="return_terms" required maxLength={1000} /></label>
                  {identity === 'individual' ? <>
                    <p>每檔行政費 NT$1,000，結算時扣抵。另須提供兩件實體共享品。</p>
                    {[1, 2].map(n => <div key={n}>
                      <label>第 {n} 件共享品名稱 <input name={`gift_title_${n}`} required maxLength={180} /></label>
                      <label>第 {n} 件共享品說明 <textarea name={`gift_description_${n}`} required maxLength={1000} /></label>
                      <label>參考價值 <input name={`gift_value_${n}`} type="number" min="0" max="9999999999.99" step="0.01" required /></label>
                      <label>交付方式 <textarea name={`gift_delivery_${n}`} required maxLength={500} /></label>
                      <label>實體照片 <input type="file" accept="image/jpeg,image/png,image/webp" required
                        onChange={event => {
                          const file = event.currentTarget.files?.[0];
                          if (file) giftPhotos.current[n] = file;
                          else delete giftPhotos.current[n];
                        }} /></label>
                    </div>)}
                  </> : <p>每檔基本費 NT$2,000，加每筆有效成交訂單 NT$20，結算時扣抵。</p>}
                </>}
              </fieldset>
              {pending ? <button type="button" disabled={busy} onClick={() => void submit()}>重試原申請</button>
                : <button type="submit" disabled={busy || !identity || methods.length === 0}>送交審核</button>}
            </form>
          )}
          {applications.length > 0 && <>
            <h2>我的申請</h2>
            <ul>{applications.map(row => <li key={row.id}>{row.title} · {labels[row.status] ?? row.status}
              {row.application_review_note && <p>審核說明 {row.application_review_note}</p>}
              {row.scheduled_week && <p>排定週次 {row.scheduled_week}</p>}
              <GroupBuyApplicationPhotos proposalId={row.id} />
            </li>)}</ul>
          </>}
        </div>
      </section>
    </main>
  );
}
