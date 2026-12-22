'use client';

import {useEffect, useState} from 'react';
import {downloadCsv} from '../../lib/download-csv';
import {v2PreparationWorksheets} from '../../lib/v2-preparation-worksheets';

type WorksheetId = typeof v2PreparationWorksheets[number]['filename'];

export default function V2WorksheetDownload({worksheet}: {worksheet: WorksheetId}) {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const sheet = v2PreparationWorksheets.find(item => item.filename === worksheet);
  if (!sheet) return null;

  return <button type="button" disabled={!ready} onClick={() => downloadCsv([[...sheet.fields]], `rcsca-${sheet.filename}.csv`)}>
    下載{sheet.title}欄位表 CSV
  </button>;
}
