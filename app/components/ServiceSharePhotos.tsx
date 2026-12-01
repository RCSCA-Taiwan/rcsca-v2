'use client';

import { useState } from 'react';
import { getFulfillmentClient } from '../../lib/reward-fulfillment-api';

export default function ServiceSharePhotos({ planId }: { planId: string }) {
  const [photos, setPhotos] = useState<string[] | null>(null);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    setNotice('');
    try {
      const client = getFulfillmentClient();
      const { data: paths, error } = await client.rpc('service_share_photo_paths_v2',{p_plan:planId});
      if (error) throw error;
      if (!paths.length) {
        setPhotos([]);
        return;
      }
      const result = await client.storage.from('service-share-photos').createSignedUrls(paths,300);
      if (result.error) throw result.error;
      const urls = result.data.map(photo => {
        if (!photo.signedUrl) throw Error('photo_preview_unavailable');
        return photo.signedUrl;
      });
      setPhotos(urls);
    } catch {
      setPhotos(null);
      setNotice('無法預覽照片，請重新讀取。');
    } finally {
      setLoading(false);
    }
  }

  return <div>
    <button type="button" disabled={loading} onClick={() => void load()}>
      {loading ? '載入照片中…' : '查看服務照片'}
    </button>
    {notice && <p role="status">{notice}</p>}
    {photos?.length === 0 && <p>此承諾沒有照片。</p>}
    {photos?.map((url,index) => (
      <img key={url} src={url} alt={`服務照片 ${index+1}`} width={160} style={{maxWidth:'100%',height:'auto'}}/>
    ))}
  </div>;
}
