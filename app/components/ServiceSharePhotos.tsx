'use client';

import { useRef, useState } from 'react';
import { getFulfillmentClient } from '../../lib/reward-fulfillment-api';

type SharePhotosProps = ({planId: string; paths?: never} | {planId?: never; paths: string[]}) & {product?: boolean};

export default function ServiceSharePhotos({planId, paths: submittedPaths, product = false}: SharePhotosProps) {
  const label = product ? '商品照片' : '服務照片';
  const [photos, setPhotos] = useState<(string | null)[] | null>(null);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [enlarged, setEnlarged] = useState<{url: string; label: string} | null>(null);
  const retryHint = `部分${label}無法載入，請再按「查看${label}」。`;

  async function load() {
    setLoading(true);
    setPhotos(null);
    setNotice('');
    try {
      const client = getFulfillmentClient();
      let paths = submittedPaths ?? [];
      if (planId) {
        const {data, error} = await client.rpc('service_share_photo_paths_v2',{p_plan:planId});
        if (error) throw error;
        paths = data;
      }
      if (!paths.length) {
        setPhotos([]);
        return;
      }
      const result = await client.storage.from('service-share-photos').createSignedUrls(paths,300);
      if (result.error) throw result.error;
      const signed = new Map(result.data.map(photo => [photo.path, photo.error ? null : photo.signedUrl]));
      const urls = paths.map(path => signed.get(path) ?? null);
      if (!urls.some(Boolean)) throw Error('photo_preview_unavailable');
      setPhotos(urls);
      if (urls.some(url => url === null)) setNotice(retryHint);
    } catch {
      setPhotos(null);
      setNotice('無法預覽照片，請重新讀取。');
    } finally {
      setLoading(false);
    }
  }

  return <div aria-busy={loading}>
    <button type="button" disabled={loading} onClick={() => void load()}>
      {loading ? '載入照片中…' : `查看${label}`}
    </button>
    {!!photos?.length && <button type="button" disabled={loading} onClick={() => { setPhotos(null); setNotice(''); }}>
      收起{label}
    </button>}
    {notice && <p role="status">{notice}</p>}
    {photos?.length === 0 && <p>此承諾沒有照片。</p>}
    {photos?.map((url,index) => url && (
      <button type="button" key={url} aria-label={`放大${label} ${index+1}`} onClick={() => {
        setEnlarged({url, label: `${label} ${index+1}`});
        dialog.current?.showModal();
      }}>
        <img src={url} alt={`${label} ${index+1}`} width={160} style={{maxWidth:'100%',height:'auto'}}
          onError={() => setNotice(retryHint)}/>
      </button>
    ))}
    <dialog ref={dialog} aria-label={enlarged?.label} onClose={() => setEnlarged(null)}
      style={{maxWidth:'calc(100vw - 2rem)'}}>
      <button type="button" onClick={() => dialog.current?.close()}>關閉放大照片</button>
      {enlarged && <img src={enlarged.url} alt={enlarged.label}
        style={{display:'block',maxWidth:'100%',maxHeight:'75dvh',objectFit:'contain'}}/>}
    </dialog>
  </div>;
}
