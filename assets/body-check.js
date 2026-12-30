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

const first = Date.parse('2026-12-30T00:00:00+07:00');

function parseReading(line, now) {
  let row;
  try { row = JSON.parse(line); } catch { return null; }
  if (!valid(row)) return null;
  const time = Date.parse(row.measuredAt + '+07:00');
  return time < first || (now >= first && time > now + 300000) ? null : row;
}

const path = 'data/body-check.ndjson';
const api = 'https://api.github.com/repos/JackyTeerapat/jacky-body-tracker/contents/';
const shaPattern = /^[0-9a-f]{40}$/;
const stale = 'ยังยืนยันข้อมูลล่าสุดจาก GitHub ไม่ได้ ข้อมูลที่แสดงอาจยังไม่ครบ';
let retryAt = 0;

async function readMain() {
  if (Date.now() < retryAt) return null;
  const response = await fetch(api + path + '?ref=main&_=' + Date.now(), {
    cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer',
    redirect:'error', signal:AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      retryAt = Date.now() + (Number(response.headers.get('Retry-After')) || 60) * 1000;
      if (response.headers.get('X-RateLimit-Remaining') === '0') {
        retryAt = Math.max(retryAt, Number(response.headers.get('X-RateLimit-Reset')) * 1000);
      }
    }
    return null;
  }
  const file = await response.json();
  if (file.type !== 'file' || file.encoding !== 'base64' || !shaPattern.test(file.sha)) return null;
  return verify(Uint8Array.from(atob(file.content), c => c.charCodeAt(0)), file.sha);
}

async function verify(bytes, expected) {
  const header = new TextEncoder().encode('blob ' + bytes.length + '\0');
  const blob = new Uint8Array(header.length + bytes.length);
  blob.set(header);
  blob.set(bytes, header.length);
  const digest = await crypto.subtle.digest('SHA-1', blob);
  const sha = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  if (expected && sha !== expected) throw new Error('Body Check content mismatch');
  return {sha, text:new TextDecoder('utf-8', {fatal:true}).decode(bytes)};
}

// A full navigation resets the dashboard's global scripts. Consume the already
// checked public snapshot once, avoiding a second request racing a newer push.
export function reloadWithFeed({sha, text, warning}, bridge = null) {
  const key = 'body-check:' + crypto.randomUUID();
  sessionStorage.setItem(key, text);
  try {
    history.replaceState({bodyCheck:{key, sha, fallback:!!warning, retryAt, bridge}}, '');
    location.reload();
  } catch (error) {
    sessionStorage.removeItem(key);
    throw error;
  }
}

export async function readFeeds(ids) {
  const saved = history.state?.bodyCheck;
  if (saved && /^body-check:[a-f0-9-]{36}$/.test(saved.key)) {
    history.replaceState(null, '');
    try {
      const text = sessionStorage.getItem(saved.key);
      sessionStorage.removeItem(saved.key);
      if (!ids.length && text && shaPattern.test(saved.sha)) {
        const file = await verify(new TextEncoder().encode(text), saved.sha);
        retryAt = saved.retryAt;
        return saved.fallback ? {local:file} : {main:file};
      }
    } catch { /* Missing or corrupted transfer: request the feeds normally. */ }
  }
  const [pin] = ids;
  if (ids.length && (ids.length !== 1 || !shaPattern.test(pin))) throw new Error('Invalid Body Check link');
  const pages = fetch(pin ? path + '?v=' + pin : path, {
    cache:'no-cache', credentials:'omit', referrerPolicy:'no-referrer',
    redirect:'error', signal:AbortSignal.timeout(10000)
  }).then(async response => response.ok ? verify(new Uint8Array(await response.arrayBuffer())) : null);
  const [main, local] = await Promise.all([readMain().catch(() => null), pages.catch(() => null)]);
  return {main, local, pin};
}

function checked(file, now) {
  if (!file) return null;
  try { return {...file, rows:validateUpload(file.text, now)}; }
  catch { return null; }
}

// Never silently remove or replace a reading from an already validated snapshot.
function includesAll(next, previous) {
  if (!previous?.rows) return true;
  for (const [stamp, row] of previous.rows) {
    const match = next.rows.get(stamp);
    if (!match || metrics.some(([key]) => row[key] !== match[key])) return false;
  }
  return true;
}

export function chooseFeed({main, local, pin}, now, current = null) {
  const live = checked(main, now);
  const pages = checked(local, now);
  if (pin && live?.sha !== pin && pages?.sha !== pin) throw new Error('Unexpected Body Check version');
  if (live && includesAll(live, pages) && includesAll(live, current)) {
    return {...live, warning:''};
  }
  const fallback = pages && includesAll(pages, current) ? pages : current;
  if (pin && fallback?.sha !== pin) throw new Error('Conflicting Body Check version');
  return {...fallback, warning:stale};
}

export function validateUpload(text, serverTime) {
  const now = Number.isFinite(serverTime) ? serverTime : Date.now();
  const seen = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = parseReading(line, now);
    if (!row) throw new Error('Invalid Body Check data');
    if (seen.has(row.measuredAt)) throw new Error('Duplicate Body Check timestamp');
    seen.set(row.measuredAt, row);
  }
  if (!seen.size) throw new Error('Empty Body Check data');
  return seen;
}

export function mergeScans(data, scans, text, serverTime) {
  // Prefer the same-origin response date to the viewing device's clock.
  const now = Number.isFinite(serverTime) ? serverTime : Date.now();
  data.push(...scans);
  const start = data[0].isoDate;
  const full = new Set(data.map(row => row.measuredAt));
  const incoming = new Map();
  let warning = text == null ? 'โหลดข้อมูล Body Check ไม่สำเร็จ ข้อมูลล่าสุดอาจยังไม่ครบ' : '';
  for (const line of (text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = parseReading(line, now);
    if (!row) {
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
