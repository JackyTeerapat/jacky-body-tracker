const storageKey = 'jacky-body-tracker:bridge';
const messages = {
  cooldown:'เพิ่งตรวจไป โปรดเปิดเว็บอีกครั้งใน 1 นาที',
  pending:'รอคอมที่บ้านรับคำขอ…',
  running:'คอมกำลังตรวจข้อมูลจากมือถือ…',
  updated:'แสดงข้อมูลที่คอมอัปเดตแล้ว',
  current:'ข้อมูลตรงกับที่คอมตรวจล่าสุด',
  wifi:'ตรวจไม่ได้ โปรดเช็กว่ามือถือต่อ Wi-Fi บ้าน',
  locked:'ใน Body Check แตะ “เปิดซิงก์ผ่าน Bluetooth” แล้วตรวจสิทธิ์ตามที่แอปแจ้ง หลังรีสตาร์ตมือถือให้ปลดล็อกครั้งแรก',
  offline:'ติดต่ออุปกรณ์ไม่ได้ เปิด Body Check อีกครั้งเพื่อยืนยัน Wi-Fi บ้าน วางมือถือใกล้คอม เช็กว่าคอมไม่พักและเปิด Bluetooth ทั้งคู่',
  missing:'ไม่พบข้อมูลสำหรับซิงก์จากมือถือ',
  conflict:'ข้อมูลขัดกัน ยังไม่ได้อัปเดต',
  error:'ตรวจข้อมูลผ่านคอมไม่สำเร็จ ลองเปิดเว็บอีกครั้ง',
  denied:'สิทธิ์ไม่ถูกต้อง โปรดจับคู่ใหม่',
  expired:'หมดเวลารอคอม ลองเปิดเว็บอีกครั้ง'
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function callBridge(secret, request_id) {
  const response = await fetch('https://qpecjtrwfuzdwrwksbdk.supabase.co/rest/v1/rpc/body_bridge', {
    method:'POST', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
    cache:'no-store', signal:AbortSignal.timeout(10000),
    headers:{apikey:'sb_publishable_CucV7UnkqE7qTfnyr1rKqQ_qg-v_Zd7', 'Content-Type':'application/json'},
    body:JSON.stringify({op:request_id ? 'status' : 'request', secret, request_id})
  });
  if (!response.ok) throw new Error('Bridge unavailable');
  const result = await response.json();
  if (!Object.hasOwn(messages, result.status) ||
      (result.status !== 'denied' && (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(result.request_id) ||
       (request_id && request_id !== result.request_id)))) throw new Error('Unexpected bridge response');
  return result;
}

let active;

export async function startBridge({pairing, previous, current, latest, reloadWithFeed}) {
  if (window !== top || !isSecureContext) return;
  const header = document.querySelector('.s-header-copy');
  if (!header) return;
  const line = document.createElement('p');
  line.className = 's-date';
  line.id = 'body-bridge-status';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'เลิกจับคู่เบราว์เซอร์นี้';
  button.style.cssText = 'background:none;border:0;color:inherit;font:inherit;text-decoration:underline;cursor:pointer;min-height:32px';
  line.append(status, ' ', button);
  let secret;
  try {
    secret = pairing ?? localStorage.getItem(storageKey);
  } catch {
    if (pairing === null) return;
  }
  if (active && (active.secret === secret || !pairing)) return;
  header.querySelector('#body-bridge-status')?.remove();
  if (!/^[a-f0-9]{64}$/.test(secret)) {
    if (pairing !== null) {
      line.textContent = 'จับคู่ไม่ได้ ตรวจลิงก์และการอนุญาตเก็บข้อมูลในเบราว์เซอร์';
      header.append(line);
    }
    return;
  }
  active?.stop();
  header.append(line);
  let stopped = false;
  function stop() {
    stopped = true;
    active = null;
    window.removeEventListener('storage', onStorage);
    line.remove();
  }
  active = {secret, stop};
  function disconnected() {
    stop();
    header.append(line);
    line.textContent = 'เลิกจับคู่เบราว์เซอร์นี้แล้ว';
  }
  button.onclick = () => {
    try {
      localStorage.removeItem(storageKey);
      disconnected();
    } catch { status.textContent = 'ลบการจับคู่ไม่ได้ โปรดล้างข้อมูลเว็บไซต์'; }
  };
  function onStorage(event) {
    if (!event.key || event.key === storageKey && event.newValue !== secret) disconnected();
  }
  window.addEventListener('storage', onStorage);
  if (previous && !pairing) {
    status.textContent = current.sha === previous.sha && ['updated','current'].includes(previous.bridge)
      ? messages[previous.bridge] : 'จับคู่กับคอมแล้ว';
    return;
  }

  try {
    status.textContent = 'กำลังส่งคำขอไปที่คอม…';
    let result = await callBridge(secret);
    if (stopped) return;
    if (pairing && result.status !== 'denied') {
      try { localStorage.setItem(storageKey, secret); }
      catch { status.textContent = 'บันทึกการจับคู่ไม่ได้ โปรดอนุญาตให้เก็บข้อมูลเว็บไซต์'; return; }
    }
    if (result.status === 'cooldown') {
      const seconds = result.retry_after;
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) throw new Error('Invalid retry interval');
      status.textContent = 'รอ ' + seconds + ' วินาทีแล้วจะตรวจอีกครั้งเมื่อเปิดแท็บนี้ไว้';
      await wait(seconds * 1000);
      if (stopped || localStorage.getItem(storageKey) !== secret) return;
      if (document.hidden) { status.textContent = 'ไม่ได้ตรวจซ้ำ โปรดเปิดเว็บอีกครั้ง'; return; }
      result = await callBridge(secret);
      if (stopped) return;
    }
    const deadline = Date.now() + 180000;
    for (let delay = 3000; ['pending','running'].includes(result.status); delay = Math.min(10000, delay + 2000)) {
      status.textContent = messages[result.status];
      await wait(delay);
      if (stopped) return;
      if (Date.now() >= deadline) { status.textContent = messages.expired; return; }
      result = await callBridge(secret, result.request_id);
      if (stopped) return;
    }
    const {sha} = result;
    if (['updated','current'].includes(result.status)) {
      if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Missing revision');
      if (sha !== current.sha) {
        status.textContent = 'กำลังตรวจข้อมูลบน GitHub…';
        for (const delay of [0, 3000, 7000]) {
          await wait(delay);
          if (stopped) return;
          const next = await latest();
          if (stopped) return;
          if (next.sha === sha) {
            reloadWithFeed(next, result.status);
            return;
          }
        }
        status.textContent = 'ยังไม่พบข้อมูลชุดที่คอมแจ้ง ลองเปิดเว็บอีกครั้ง';
        return;
      }
    }
    status.textContent = messages[result.status];
  } catch {
    if (!stopped) status.textContent = messages.error;
  }
}
