const metrics = [
  ['weight','น้ำหนัก',' kg'], ['bf','Body fat','%'], ['fatFreeMass','Fat-free mass',' kg'],
  ['boneMass','Bone mass',' kg'], ['waterWeight','น้ำในร่างกาย',' kg'], ['bmr','BMR',' kcal'],
  ['bmi','BMI',''], ['fat','Fat mass',' kg'], ['muscle','Muscle mass',' kg'], ['proteinMass','Protein mass',' kg']
];

function valid(row) {
  const stamp = row?.measuredAt;
  // Bangkok wall-clock time. UTC is used only for calendar validation and day arithmetic.
  if (typeof stamp !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(stamp)) return false;
  const ms = Date.parse(stamp + 'Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === stamp &&
    Object.keys(row).length === metrics.length + 1 &&
    metrics.every(([key]) => Number.isFinite(row[key]) && row[key] > 0 && row[key] <= 10000) &&
    row.bf < 100 && row.weight >= row.fatFreeMass && row.fatFreeMass >= row.muscle &&
    row.muscle >= row.waterWeight && row.weight > row.fat;
}

export function mergeScans(data, scans, text, serverTime) {
  // Prefer the same-origin response date to the viewing device's clock.
  const now = Number.isFinite(serverTime) ? serverTime : Date.now();
  const first = Date.parse('2026-12-30T00:00:00+07:00');
  data.push(...scans);
  const start = data[0].isoDate;
  const full = new Set(data.map(row => row.measuredAt));
  const incoming = new Map();
  let warning = text == null ? 'โหลดข้อมูล Body Check ไม่สำเร็จ ข้อมูลล่าสุดอาจยังไม่ครบ' : '';
  for (const line of (text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { row = null; }
    const timeMs = typeof row?.measuredAt === 'string' ? Date.parse(row.measuredAt + '+07:00') : NaN;
    if (!valid(row) || timeMs < first || (now >= first && timeMs > now + 300000)) {
      warning = 'ข้อมูล Body Check บางรายการไม่ถูกต้อง แสดงเฉพาะรายการที่อ่านได้';
      continue;
    }
    if (full.has(row.measuredAt)) continue;
    const [isoDate,time] = row.measuredAt.split('T');
    const date = new Date(isoDate).toLocaleDateString('en-US', {month:'short',day:'numeric',timeZone:'UTC'});
    const daysFromStart = (Date.parse(isoDate) - Date.parse(start)) / 86400000;
    // The configured BMI/FFMI height is also the comparison basis for weekly trends.
    incoming.set(row.measuredAt, {...row, isoDate, time, date, daysFromStart, height:178, bodyCheck:true});
  }
  data.push(...incoming.values());
  data.sort((a,b) => (a.measuredAt || a.isoDate).localeCompare(b.measuredAt || b.isoDate));

  // Keep every reading in the log. For days with automatic readings use the final
  // measurement in averages, as Weekly Performance does. Preserve older history.
  const days = new Set([...incoming.values()].map(row => row.isoDate));
  const daily = data.filter((row,i) => !days.has(row.isoDate) || data[i+1]?.isoDate !== row.isoDate);
  return {daily, warning, details:bodyCheckDetails, target:data.findLast(row => Number.isFinite(row.targetWeight))?.targetWeight};
}

export function bodyCheckDetails(row, previous) {
  const rows = metrics.map(([key,label,unit]) => {
    const digits = key === 'bmr' ? 0 : 1;
    const value = row[key].toFixed(digits) + unit;
    const diff = Number.isFinite(previous?.[key]) ? row[key] - previous[key] : null;
    const delta = diff === null ? '' : ' <em class="s-inline-delta">(' +
      (diff > 0 ? '+' : '') + diff.toFixed(digits) + (key === 'bf' ? ' จุด' : unit) + ')</em>';
    return '<div class="s-detail-row"><span>' + label + '</span><strong>' + value + delta + '</strong></div>';
  }).join('');
  return '<article class="s-detail-card"><h3>Body Check · Health Connect</h3>' +
    '<div class="s-detail-comparison">' + rows + '</div>' +
    '<p class="v9-muted">BMI คำนวณจากส่วนสูง 178 ซม. มวลไขมัน กล้ามเนื้อ และโปรตีนเป็นค่าคำนวณ</p>' +
    '<p class="v9-muted">ไม่มีคะแนนร่างกายและผลวิเคราะห์รายส่วนจากรายงาน Fitdays</p></article>';
}
