import {csvCell} from '../../lib/spreadsheet-csv.mjs';
import {v2PreparationWorksheets} from '../../lib/v2-preparation-worksheets';

type WorksheetId = typeof v2PreparationWorksheets[number]['filename'];

export default function V2WorksheetDownload({worksheet}: {worksheet: WorksheetId}) {
  const sheet = v2PreparationWorksheets.find(item => item.filename === worksheet);
  if (!sheet) return null;

  const csv = '\uFEFF' + sheet.fields.map(field => csvCell(field)).join(',') + '\r\n';
  return <a className="textRoute" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download={`rcsca-${sheet.filename}.csv`}>
    下載{sheet.title}欄位表 CSV
  </a>;
}
