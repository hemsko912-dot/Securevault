const $ = id => document.getElementById(id);
const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/';
const MATCH_DIST = 0.5;           // lower = stricter
const store = { get: k => JSON.parse(localStorage.getItem(k) || 'null'), set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };

let user = null, pending = null, stream = null, modelsReady = false, loop = null, otpCode = null, otpExpiry = 0;

/* ---------- UI helpers ---------- */
const views = ['register','cam','login','otp','done'];
function show(v, title, sub, step) {
  views.forEach(x => $('v-' + x).classList.toggle('hide', x !== v));
  $('title').textContent = title; $('sub').textContent = sub || '';
  [...$('steps').children].forEach((d, i) => d.className = step == null ? '' : i < step ? 'done' : i === step ? 'now' : '');
  $('steps').classList.toggle('hide', step == null);
  say('');
}
function say(t, cls = '') { const m = $('msg'); m.textContent = t; m.className = 'msg ' + cls; }
function toast(t) { const el = $('toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => el.style.display = 'none', 15000); }
document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => b.dataset.go === 'login' ? showLogin() : showRegister());

const showLogin = () => show('login', 'Sign in', 'Step 1 of 4: password', 0);
const showRegister = () => show('register', 'Create account', 'Set your password and contact, then enroll your face.');

/* ---------- Crypto ---------- */
async function hash(pw, salt) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + pw));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- Camera & models ---------- */
async function loadModels() {
  if (modelsReady) return;
  say('Loading face models…');
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
    faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
    faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
  ]);
  modelsReady = true;
}
async function startCam() {
  await loadModels();
  stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' } });
  $('video').srcObject = stream;
  await new Promise(r => $('video').onloadedmetadata = r);
  const c = $('overlay'); c.width = $('video').videoWidth; c.height = $('video').videoHeight;
}
function stopCam() { clearInterval(loop); loop = null; if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; }
const detect = () => faceapi.detectSingleFace($('video'), new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: .5 })).withFaceLandmarks().withFaceDescriptor();
function draw(det) {
  const c = $('overlay'), g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
  if (!det) return; const b = det.detection.box;
  g.strokeStyle = '#4cc3ff'; g.lineWidth = 3; g.strokeRect(b.x, b.y, b.width, b.height);
}
async function camError(e) { stopCam(); say(e.name === 'NotAllowedError' ? 'Camera blocked. Allow camera access and try again.' : 'Camera or model error: ' + e.message, 'err'); }

/* ---------- Register + enroll face ---------- */
$('btnRegFace').onclick = async () => {
  const u = $('ru').value.trim(), p = $('rp').value, m = $('rm').value.trim();
  if (u.length < 3) return say('Username must be at least 3 characters.', 'err');
  if (p.length < 8) return say('Password must be at least 8 characters.', 'err');
  if (!m) return say('Enter a mobile number or email for OTP.', 'err');
  if (store.get('user:' + u)) return say('That username is taken.', 'err');
  pending = { u, p, m };
  show('cam', 'Enroll your face', 'Look at the camera in good light.');
  $('btnCam').textContent = 'Capture face';
  $('btnCam').onclick = enrollFace;
  try { await startCam(); say('Camera ready.'); } catch (e) { camError(e); }
};
async function enrollFace() {
  $('btnCam').disabled = true; say('Scanning…');
  try {
    const det = await detect();
    if (!det) { say('No face found. Face the camera and try again.', 'err'); return; }
    const salt = crypto.getRandomValues(new Uint32Array(2)).join('-');
    store.set('user:' + pending.u, { salt, pwHash: await hash(pending.p, salt), contact: pending.m, face: Array.from(det.descriptor) });
    stopCam(); showLogin(); say('Account created. Sign in to continue.', 'ok');
  } catch (e) { camError(e); } finally { $('btnCam').disabled = false; }
}

/* ---------- Step 1: password ---------- */
$('btnLogin').onclick = async () => {
  const u = $('lu').value.trim(), rec = store.get('user:' + u);
  const fails = store.get('fails:' + u) || { n: 0, until: 0 };
  if (Date.now() < fails.until) return say('Too many attempts. Try again in ' + Math.ceil((fails.until - Date.now()) / 1000) + 's.', 'err');
  if (!rec || await hash($('lp').value, rec.salt) !== rec.pwHash) {
    fails.n++; if (fails.n >= 3) { fails.until = Date.now() + 30000; fails.n = 0; }
    store.set('fails:' + u, fails); return say('Wrong username or password.', 'err');
  }
  store.set('fails:' + u, { n: 0, until: 0 });
  user = { name: u, ...rec };
  stepFace();
};

/* ---------- Step 2: face recognition ---------- */
async function stepFace() {
  show('cam', 'Face recognition', 'Step 2 of 4: look at the camera', 1);
  $('btnCam').textContent = 'Scanning…'; $('btnCam').disabled = true;
  try {
    await startCam(); say('Hold still…');
    const stored = new Float32Array(user.face); let hits = 0, tries = 0;
    loop = setInterval(async () => {
      const det = await detect(); draw(det); tries++;
      if (det && faceapi.euclideanDistance(det.descriptor, stored) < MATCH_DIST) hits++; else hits = 0;
      if (hits >= 3) { clearInterval(loop); say('Face matched.', 'ok'); setTimeout(stepLiveness, 600); }
      else if (tries > 60) { stopCam(); say('Face not recognised. Reload and try again.', 'err'); }
    }, 300);
  } catch (e) { camError(e); }
}

/* ---------- Step 3: liveness (random blink count + head turn) ---------- */
const ear = p => { const d = (a, b) => Math.hypot(p[a].x - p[b].x, p[a].y - p[b].y); return (d(1, 5) + d(2, 4)) / (2 * d(0, 3)); };
function stepLiveness() {
  show('cam', 'Liveness check', 'Step 3 of 4: follow the instructions', 2);
  const needBlinks = 2 + Math.floor(Math.random() * 2);
  const turnDir = Math.random() < .5 ? 'left' : 'right';
  let phase = 'blink', blinks = 0, closed = false, tries = 0;
  say(`Blink ${needBlinks} times.`);
  loop = setInterval(async () => {
    const det = await detect(); draw(det); tries++;
    if (tries > 150) { stopCam(); return say('Liveness failed (timeout). Reload and try again.', 'err'); }
    if (!det) return;
    const pts = det.landmarks.positions;
    if (phase === 'blink') {
      const e = (ear(pts.slice(36, 42)) + ear(pts.slice(42, 48))) / 2;
      if (e < .21) closed = true;
      else if (e > .25 && closed) { closed = false; blinks++; say(`Blinks: ${blinks}/${needBlinks}`); }
      if (blinks >= needBlinks) { phase = 'turn'; say(`Now turn your head to your ${turnDir}.`); }
    } else {
      // nose position between jaw edges: ~0.5 facing front. Video is mirrored on screen, so raw ratio is flipped.
      const r = (pts[30].x - pts[0].x) / (pts[16].x - pts[0].x);
      const ok = turnDir === 'left' ? r > .65 : r < .35;
      if (ok) { clearInterval(loop); stopCam(); say('Liveness confirmed.', 'ok'); setTimeout(stepOtp, 600); }
    }
  }, 150);
}

/* ---------- Step 4: OTP ---------- */
const boxes = [...Array(6)].map((_, i) => {
  const el = document.createElement('input'); el.maxLength = 1; el.inputMode = 'numeric'; el.setAttribute('aria-label', 'OTP digit ' + (i + 1));
  el.oninput = () => { el.value = el.value.replace(/\D/g, ''); if (el.value && boxes[i + 1]) boxes[i + 1].focus(); };
  el.onkeydown = ev => { if (ev.key === 'Backspace' && !el.value && boxes[i - 1]) boxes[i - 1].focus(); };
  el.onpaste = ev => { const t = (ev.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6); if (t) { ev.preventDefault(); [...t].forEach((c, k) => boxes[k].value = c); } };
  $('otpBoxes').appendChild(el); return el;
});
function sendOtp() {
  otpCode = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  otpExpiry = Date.now() + 120000;
  // DEMO ONLY: a real system sends this from the server via SMS/email (e.g. Twilio, SMTP). Never show it on screen.
  toast(`Demo OTP for ${user.contact}: ${otpCode}`);
}
function stepOtp() {
  show('otp', 'One-time code', `Step 4 of 4: enter the 6-digit code sent to ${user.contact}`, 3);
  boxes.forEach(b => b.value = ''); boxes[0].focus(); sendOtp();
}
$('btnResend').onclick = () => { sendOtp(); say('New code sent.', 'ok'); };
$('btnOtp').onclick = () => {
  const code = boxes.map(b => b.value).join('');
  if (Date.now() > otpExpiry) return say('Code expired. Resend a new one.', 'err');
  if (code !== otpCode) return say('Incorrect code.', 'err');
  $('toast').style.display = 'none';
  show('done', 'Access granted', `Welcome, ${user.name}. All four checks passed.`, 4);
  [...$('steps').children].forEach(d => d.className = 'done');
};
$('btnOut').onclick = () => { user = null; showLogin(); };

/* ---------- Start ---------- */
(store.get('user:__any') , localStorage.length ? showLogin() : showRegister());
