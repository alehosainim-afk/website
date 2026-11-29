// Anmeldung für Chroto Frags: Registrieren, E-Mail bestätigen, Login, Logout
// Einbinden in index.js:  require('./auth')(app, () => db);   (nach app.use(session(...)))
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const axios = require('axios');

const BASE = process.env.BASE_URL || 'https://chroto.store';
const FROM = process.env.MAIL_FROM || 'Chroto Frags <support@chroto.store>';

const hits = new Map(); // einfaches Limit gegen Spam: 8 Versuche / 10 Min pro IP
function limited(req) {
  const k = req.ip, now = Date.now();
  const a = (hits.get(k) || []).filter(t => now - t < 600000);
  a.push(now); hits.set(k, a);
  return a.length > 8;
}

async function sendMail(to, subject, html) {
  if (!process.env.RESEND_API_KEY) { console.log('[MAIL nicht konfiguriert]', to, subject); return false; }
  await axios.post('https://api.resend.com/emails',
    { from: FROM, to, subject, html },
    { headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY } });
  return true;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mailBody = (name, link) => `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#14110e;color:#f1e9da">
<h2 style="color:#c9a24d;margin:0 0 12px">Chroto Frags</h2>
<p>Hallo ${esc(name)}, willkommen! Bitte bestätige deine E-Mail-Adresse:</p>
<p><a href="${link}" style="display:inline-block;padding:12px 22px;background:#c9a24d;color:#14110e;text-decoration:none;border-radius:999px;font-weight:bold">E-Mail bestätigen</a></p>
<p style="font-size:12px;opacity:.7">Der Link gilt 24 Stunden. Du hast dich nicht registriert? Dann ignoriere diese E-Mail.</p></div>`;

module.exports = function (app, getDb) {
  const users = () => getDb().collection('shop_users');
  let indexed = false;
  const ensure = async () => { if (!indexed) { await users().createIndex({ email: 1 }, { unique: true }); indexed = true; } };
  const pub = u => ({ name: u.name, email: u.email, verified: !!u.verified, owner: u.email === (process.env.OWNER_EMAIL || '').toLowerCase() });

  async function issue(u) {
    const token = crypto.randomBytes(32).toString('hex');
    await users().updateOne({ _id: u._id }, { $set: {
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      tokenExp: Date.now() + 86400000 } });
    return sendMail(u.email, 'Bitte bestätige deine E-Mail', mailBody(u.name, `${BASE}/auth/verify?t=${token}`));
  }

  app.post('/auth/register', async (req, res) => {
    try {
      if (limited(req)) return res.status(429).json({ error: 'Zu viele Versuche. Warte kurz.' });
      await ensure();
      const name = String(req.body.name || '').trim().slice(0, 40);
      const email = String(req.body.email || '').trim().toLowerCase();
      const pw = String(req.body.password || '');
      if (name.length < 2) return res.status(400).json({ error: 'Bitte gib einen Namen an.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return res.status(400).json({ error: 'Ungültige E-Mail.' });
      if (pw.length < 8) return res.status(400).json({ error: 'Passwort: mindestens 8 Zeichen.' });
      const u = { name, email, hash: await bcrypt.hash(pw, 11), verified: false, created: new Date() };
      try { const r = await users().insertOne(u); u._id = r.insertedId; }
      catch (e) { if (e.code === 11000) return res.status(409).json({ error: 'Diese E-Mail ist schon registriert. Bitte einloggen.' }); throw e; }
      await issue(u);
      res.json({ ok: true, message: 'Fast geschafft! Wir haben dir eine E-Mail geschickt. Klicke auf den Link darin.' });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.get('/auth/verify', async (req, res) => {
    try {
      const h = crypto.createHash('sha256').update(String(req.query.t || '')).digest('hex');
      const u = await users().findOne({ tokenHash: h, tokenExp: { $gt: Date.now() } });
      if (!u) return res.redirect('/?auth=invalid');
      await users().updateOne({ _id: u._id }, { $set: { verified: true }, $unset: { tokenHash: '', tokenExp: '' } });
      req.session.shopUser = String(u._id);
      res.redirect('/?auth=verified');
    } catch (e) { console.error(e); res.redirect('/?auth=invalid'); }
  });

  app.post('/auth/resend', async (req, res) => {
    try {
      if (limited(req)) return res.status(429).json({ error: 'Zu viele Versuche. Warte kurz.' });
      const u = await users().findOne({ email: String(req.body.email || '').trim().toLowerCase() });
      if (u && !u.verified) await issue(u);
      res.json({ ok: true, message: 'Falls die Adresse registriert ist, haben wir eine neue E-Mail geschickt.' });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/auth/login', async (req, res) => {
    try {
      if (limited(req)) return res.status(429).json({ error: 'Zu viele Versuche. Warte kurz.' });
      const u = await users().findOne({ email: String(req.body.email || '').trim().toLowerCase() });
      const ok = u && await bcrypt.compare(String(req.body.password || ''), u.hash);
      if (!ok) return res.status(401).json({ error: 'E-Mail oder Passwort falsch.' });
      if (!u.verified) return res.status(403).json({ error: 'Bitte bestätige zuerst deine E-Mail.', needVerify: true });
      req.session.shopUser = String(u._id);
      res.json({ ok: true, user: pub(u) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/auth/logout', (req, res) => { delete req.session.shopUser; res.json({ ok: true }); });

  app.get('/auth/me', async (req, res) => {
    try {
      if (!req.session.shopUser) return res.json({ user: null });
      const { ObjectId } = require('mongodb');
      const u = await users().findOne({ _id: new ObjectId(req.session.shopUser) });
      res.json({ user: u ? pub(u) : null });
    } catch (e) { res.json({ user: null }); }
  });
};
