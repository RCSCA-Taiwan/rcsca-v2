import Link from 'next/link';
import {v2PreparationWorksheets} from '../../../lib/v2-preparation-worksheets';
import V2WorksheetDownload from '../../components/V2WorksheetDownload';

export default function V2Preparation() {
  return <section className="glassCard" aria-labelledby="v2-preparation">
    <h2 id="v2-preparation">新制資料準備</h2>
    <p>先用空白欄位表整理資料與照片檔名，再由有權限的人員到對應入口填報。此處只下載工作表，資料須經各流程的審核與驗收。</p>
    <div className="sectionGrid twoCol">
      {v2PreparationWorksheets.map(sheet => <article key={sheet.filename} id={sheet.filename}>
        <h3>{sheet.title}</h3>
        <p>{sheet.instruction}</p>
        <ul>{sheet.links.map(([label, href]) => <li key={href}><Link href={href}>{label}</Link></li>)}</ul>
        <V2WorksheetDownload worksheet={sheet.filename} />
      </article>)}
    </div>
  </section>;
}
