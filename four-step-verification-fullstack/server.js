require('dotenv').config();
const express = require('express'), path = require('path'), crypto = require('crypto');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), nodemailer = require('nodemailer');
const rateLimit = require('express-rate-limit');
const db = require('./db');

const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const MATCH_DIST = 0.5;                 // face match threshold (lower = stricter)
const OTP_TTL = 2 * 60 * 1000, OTP_COOLDOWN = 30 * 1000, OTP_MAX_TRIES = 5;
const MAX_FAILS = 5, LOCK_MS = 5 * 60 * 1000;
const sessions = new Map();             // sid -> { created, challenge, otp... }
const DUMMY_HASH = bcrypt.hashSync('dummy-password', 10);

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
const limiter = (limit, msg = 'Too many attempts. Try again later.') =>
  rateLimit({ windowMs: 15 * 60 * 1000, limit, standardHeaders: true, legacyHeaders: false, message: { error: msg } });
app.use('/api', limiter(600));

/* ---------- helpers ---------- */
const dist = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));
const validDesc = d => Array.isArray(d) && d.length === 128 && d.every(Number.isFinite);
const issue = (sub, stage, sid, ttl) => jwt.sign({ sub, stage, sid }, SECRET, { expiresIn: ttl });
const newSession = () => { const sid = crypto.randomUUID(); sessions.set(sid, { created: Date.now() }); return sid; };
setInterval(() => { for (const [k, v] of sessions) if (Date.now() - v.created > 15 * 60000) sessions.delete(k); }, 5 * 60000).unref();

// Each step only accepts the token issued by the previous step, so steps cannot be skipped.
function need(stage) {
  return (req, res, next) => {
    try {
      const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
      if (p.stage !== stage || !sessions.has(p.sid)) throw new Error('bad');
      req.auth = p; req.user = db.get(p.sub); req.sess = sessions.get(p.sid);
      if (!req.user) throw new Error('nouser');
      next();
    } catch { res.status(401).json({ error: 'Session expired or step not allowed. Sign in again.' }); }
  };
}

async function sendOtp(contact, code) {
  if (contact.includes('@') && process.env.SMTP_HOST) {
    const port = +process.env.SMTP_PORT || 587;
    const t = nodemailer.createTransport({ host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
    await t.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: contact,
      subject: 'Your verification code', text: `Your code is ${code}. It expires in 2 minutes.` });
    return;
  }
  // For SMS, call Twilio's API here (client.messages.create). Without SMTP/Twilio we log to the console.
  console.log(`[DEV] OTP for ${contact}: ${code}`);
}

/* ---------- registration ---------- */
app.post('/api/register', limiter(20), async (req, res) => {
  let { username = '', password = '', contact = '', face } = req.body || {};
  username = String(username).trim().toLowerCase(); contact = String(contact).trim();
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'Username: 3-20 letters, numbers or underscore.' });
  if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) && !/^\+?\d{10,15}$/.test(contact)) return res.status(400).json({ error: 'Enter a valid email or mobile number.' });
  if (!validDesc(face)) return res.status(400).json({ error: 'Invalid face data.' });
  if (db.get(username)) return res.status(409).json({ error: 'That username is taken.' });
  db.create(username, { pwHash: await bcrypt.hash(String(password), 10), contact, face, failed: 0, lockedUntil: 0, createdAt: Date.now() });
  res.status(201).json({ ok: true });
});

/* ---------- step 1: password ---------- */
app.post('/api/login/password', limiter(20), async (req, res) => {
  const username = String((req.body || {}).username || '').trim().toLowerCase();
  const password = String((req.body || {}).password || '');
  const u = db.get(username);
  if (u && u.lockedUntil > Date.now())
    return res.status(429).json({ error: `Account locked. Try again in ${Math.ceil((u.lockedUntil - Date.now()) / 1000)}s.` });
  const ok = await bcrypt.compare(password, u ? u.pwHash : DUMMY_HASH);   // same timing whether user exists or not
  if (!u || !ok) {
    if (u) { const f = u.failed + 1; db.update(username, f >= MAX_FAILS ? { failed: 0, lockedUntil: Date.now() + LOCK_MS } : { failed: f }); }
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  db.update(username, { failed: 0, lockedUntil: 0 });
  res.json({ token: issue(username, 1, newSession(), '5m') });
});

/* ---------- step 2: face recognition ---------- */
app.post('/api/login/face', limiter(300), need(1), (req, res) => {
  const d = (req.body || {}).descriptor;
  if (!validDesc(d)) return res.status(400).json({ error: 'Invalid face data.' });
  if (dist(d, req.user.face) >= MATCH_DIST) return res.json({ match: false });
  res.json({ match: true, token: issue(req.auth.sub, 2, req.auth.sid, '5m') });
});

/* ---------- step 3: liveness (server issues a random challenge) ---------- */
app.get('/api/login/liveness/challenge', need(2), (req, res) => {
  const c = { blinks: 2 + crypto.randomInt(0, 2), turn: crypto.randomInt(0, 2) ? 'left' : 'right', issuedAt: Date.now() };
  req.sess.challenge = c;
  res.json({ blinks: c.blinks, turn: c.turn });
});
app.post('/api/login/liveness', limiter(60), need(2), (req, res) => {
  const c = req.sess.challenge; delete req.sess.challenge;           // one-time use
  if (!c) return res.status(400).json({ error: 'No active challenge. Try again.' });
  const elapsed = Date.now() - c.issuedAt;
  if (elapsed < 2500 || elapsed > 90000) return res.status(400).json({ error: 'Liveness timing invalid. Try again.' });
  const d = (req.body || {}).descriptor;                              // same person must finish the challenge
  if (!validDesc(d) || dist(d, req.user.face) >= MATCH_DIST) return res.status(403).json({ error: 'Face changed during liveness check.' });
  res.json({ token: issue(req.auth.sub, 3, req.auth.sid, '5m') });
});

/* ---------- step 4: OTP ---------- */
const otpHash = (code, sid) => crypto.createHash('sha256').update(code + sid + SECRET).digest('hex');
app.post('/api/login/otp/send', limiter(20), need(3), async (req, res) => {
  const s = req.sess;
  if (s.otpSentAt && Date.now() - s.otpSentAt < OTP_COOLDOWN)
    return res.status(429).json({ error: `Wait ${Math.ceil((OTP_COOLDOWN - (Date.now() - s.otpSentAt)) / 1000)}s before resending.` });
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  Object.assign(s, { otp: otpHash(code, req.auth.sid), otpExp: Date.now() + OTP_TTL, otpTries: 0, otpSentAt: Date.now() });
  try { await sendOtp(req.user.contact, code); } catch (e) { console.error(e); return res.status(502).json({ error: 'Could not send OTP.' }); }
  const out = { sent: true, to: req.user.contact };
  if (process.env.SHOW_DEV_OTP === 'true') out.devOtp = code;         // demo only
  res.json(out);
});
app.post('/api/login/otp/verify', limiter(20), need(3), (req, res) => {
  const s = req.sess, code = String((req.body || {}).code || '');
  if (!s.otp || Date.now() > s.otpExp) return res.status(400).json({ error: 'Code expired. Request a new one.' });
  if (++s.otpTries > OTP_MAX_TRIES) { delete s.otp; return res.status(429).json({ error: 'Too many wrong codes. Request a new one.' }); }
  const a = Buffer.from(otpHash(code, req.auth.sid)), b = Buffer.from(s.otp);
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Incorrect code.' });
  delete s.otp;
  res.json({ token: issue(req.auth.sub, 4, req.auth.sid, '1h') });
});

/* ---------- protected example ---------- */
app.get('/api/me', need(4), (req, res) => res.json({ username: req.auth.sub, contact: req.user.contact }));

app.listen(process.env.PORT || 3000, () => console.log(`Running at http://localhost:${process.env.PORT || 3000}`));
