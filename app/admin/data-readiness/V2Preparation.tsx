'use client';

import Link from 'next/link';
import {downloadCsv} from '../../../lib/download-csv';

const worksheets = [
  {
    title: '企業合作夥伴註冊',
    links: [['企業註冊', '/1percent-partner/apply'], ['企業審核', '/admin/partners']],
    fields: [
      '企業／團體／店家名稱', '統一編號', '產業類別', '所在縣市', '地址', '網站（選填）',
      '窗口姓名', '窗口職稱', '聯絡 Email', '公司電話', '分機（選填）', '手機',
      '提供類型', '共享內容', '承諾週期', '每期提供數量', '預計提供月份或季度',
    ],
    filename: 'enterprise-registration',
    instruction: '每個合作單位填一列。地址與窗口聯絡資料請限填報人員及授權審核人員使用。同步提案或後續承諾可另用企業共享承諾表準備。',
  },
  {
    title: '企業共享承諾',
    links: [['企業註冊', '/1percent-partner/apply'], ['商品與服務承諾', '/1percent-partner/offers'], ['企業審核', '/admin/partners']],
    fields: ['企業名稱', '統一編號', '商品或服務', '名稱', '介紹', '規格', '承諾年度', '季度或整年度', '承諾數量或名額', '參考市價（新台幣）', '市價佐證', '其他商品佐證（選填）', '照片檔名', '原承諾編號（續期時）', '承諾編號（送審後回填）'],
    filename: 'enterprise-commitments',
    instruction: '新夥伴先辦理企業註冊。已核准企業可依年度或季度送出商品與服務承諾。',
  },
  {
    title: '商品驗收入庫',
    links: [['共享所驗收與履約管理', '/admin/rewards']],
    fields: [
      '企業名稱', '承諾編號', '承諾年度', '承諾季度或整年度', '商品名稱', '商品規格',
      '承諾總量', '實際送達量', '合格驗收量', '未入庫量', '未入庫原因與處置',
      '批次標記', '到貨日期（台北時間）', '驗收日期（台北時間）', '效期',
      '規格與包裝檢查', '缺損紀錄', '驗收紀錄或佐證檔名', '驗收批次編號', '目錄草稿編號',
    ],
    filename: 'product-intake',
    instruction: '每個到貨批次填一列。承諾總量用來對照期別，實際送達量與合格驗收量分開填寫。驗收後只登錄合格量，並回填系統產生的驗收批次編號。',
  },
  {
    title: '服務名額與核銷準備',
    links: [['企業服務承諾', '/1percent-partner/offers'], ['共享所服務管理', '/admin/rewards']],
    fields: [
      '企業名稱', '承諾編號', '服務名稱', '服務類型', '供應方式（固定場次、彈性預約或預供電子憑證）',
      '驗收批次編號', '已確認名額', '確認依據', '場次開始時間（台灣時間）', '單場名額', '憑證到期日',
      '服務地點', '服務時長', '包含內容', '適用日期', '排除日期', '預約條件', '取消條件', '自願加購項目與費用',
      '攝影拍攝時間', '攝影交付照片數', '攝影精修照片數',
      '住宿房型', '住宿人數', '住宿早餐', '住宿稅費', '訂房確認方式',
    ],
    filename: 'service-capacity',
    instruction: '依供應方式填寫對應欄位，固定場次可逐場整理。預供憑證的序號請在受保護的驗收入口登錄。',
  },
  {
    title: '會員團購提案',
    links: [['新制團購提案', '/group-buy/submit-v2'], ['新制提案審核', '/admin/group-buy/review-v2']],
    fields: [
      '發起身分', '發起企業或店家名稱（適用時）', '商品或組合名稱', '類型', '商品說明', '照片檔名',
      '市售價', '團購價', '市售價佐證', '供應份數', '每位買家限購份數',
      '是否提供宅配', '宅配每箱運費', '宅配每箱最多份數', '宅配免運份數（選填）',
      '是否提供超商取貨', '超商取貨每箱運費', '超商取貨每箱最多份數', '超商取貨免運份數（選填）',
      '交付說明', '退貨說明',
      '第 1 件共享品名稱', '第 1 件共享品說明', '第 1 件共享品參考價值', '第 1 件共享品交付方式', '第 1 件共享品照片檔名',
      '第 2 件共享品名稱', '第 2 件共享品說明', '第 2 件共享品參考價值', '第 2 件共享品交付方式', '第 2 件共享品照片檔名',
    ],
    filename: 'group-buy-proposals',
    instruction: '每檔選 50 或 100 份，並分別填寫採用的配送方式。兩件共享品欄位由個人會員填寫，每件各準備一張實體照片。',
  },
] as const;

export default function V2Preparation() {
  return <section className="glassCard" aria-labelledby="v2-preparation">
    <h2 id="v2-preparation">新制資料準備</h2>
    <p>先用空白欄位表整理資料與照片檔名，再由有權限的人員到對應入口填報。此處只下載工作表，資料須經各流程的審核與驗收。</p>
    <div className="sectionGrid twoCol">
      {worksheets.map(sheet => <article key={sheet.filename} id={sheet.filename}>
        <h3>{sheet.title}</h3>
        <p>{sheet.instruction}</p>
        <ul>{sheet.links.map(([label, href]) => <li key={href}><Link href={href}>{label}</Link></li>)}</ul>
        <button type="button" onClick={() => downloadCsv([[...sheet.fields]], `rcsca-${sheet.filename}.csv`)}>
          下載{sheet.title}欄位表 CSV
        </button>
      </article>)}
    </div>
  </section>;
}
