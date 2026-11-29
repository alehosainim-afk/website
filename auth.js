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

const fails = new Map(); // Fehlversuche pro E-Mail: 5 falsche Passwörter = 15 Min Sperre
const isLocked = e => { const f = fails.get(e); return !!(f && f.until > Date.now()); };
function addFail(e) {
  const f = fails.get(e) || { n: 0, until: 0 };
  if (f.until && f.until <= Date.now()) { f.n = 0; f.until = 0; }
  if (++f.n >= 5) { f.until = Date.now() + 900000; f.n = 0; }
  fails.set(e, f);
}
const sha = x => crypto.createHash('sha256').update(String(x)).digest('hex');
const isOwnerMail = e => !!process.env.OWNER_EMAIL && e === process.env.OWNER_EMAIL.trim().toLowerCase();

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

const resetMail = (name, link) => `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#14110e;color:#f1e9da">
<h2 style="color:#c9a24d;margin:0 0 12px">Chroto Frags</h2>
<p>Hallo ${esc(name)}, du hast ein neues Passwort angefordert:</p>
<p><a href="${link}" style="display:inline-block;padding:12px 22px;background:#c9a24d;color:#14110e;text-decoration:none;border-radius:999px;font-weight:bold">Neues Passwort festlegen</a></p>
<p style="font-size:12px;opacity:.7">Der Link gilt 1 Stunde. Du hast das nicht angefordert? Dann ignoriere diese E-Mail, dein Passwort bleibt unverändert.</p></div>`;
const codeMail = (name, code) => `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#14110e;color:#f1e9da">
<h2 style="color:#c9a24d;margin:0 0 12px">Chroto Frags</h2>
<p>Hallo ${esc(name)}, dein Login-Code für das Besitzer-Konto:</p>
<p style="font-size:30px;letter-spacing:6px;color:#c9a24d;font-weight:bold;margin:8px 0">${code}</p>
<p style="font-size:12px;opacity:.7">Der Code gilt 10 Minuten. Du hast dich nicht eingeloggt? Dann ändere sofort dein Passwort.</p></div>`;

module.exports = function (app, getDb) {
  const users = () => getDb().collection('shop_users');
  let indexed = false;
  const ensure = async () => { if (!indexed) { await users().createIndex({ email: 1 }, { unique: true }); indexed = true; } };
  const pub = u => ({ name: u.name, email: u.email, verified: !!u.verified, owner: isOwnerMail(u.email) });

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
      if (isOwnerMail(email) && pw.length < 12) return res.status(400).json({ error: 'Für dieses Konto: mindestens 12 Zeichen.' });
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
      const email = String(req.body.email || '').trim().toLowerCase();
      if (isLocked(email)) return res.status(429).json({ error: 'Zu viele falsche Versuche. Warte 15 Minuten oder setze dein Passwort zurück.' });
      const u = await users().findOne({ email });
      const ok = u && await bcrypt.compare(String(req.body.password || ''), u.hash);
      if (!ok) { addFail(email); return res.status(401).json({ error: 'E-Mail oder Passwort falsch.' }); }
      if (!u.verified) return res.status(403).json({ error: 'Bitte bestätige zuerst deine E-Mail.', needVerify: true });
      fails.delete(email);
      if (isOwnerMail(email)) { // Besitzer: zusätzlich Code per E-Mail
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        await users().updateOne({ _id: u._id }, { $set: { codeHash: sha(code), codeExp: Date.now() + 600000, codeTries: 0 } });
        await sendMail(u.email, 'Dein Login-Code', codeMail(u.name, code));
        return res.json({ need2fa: true, message: 'Wir haben dir einen 6-stelligen Code per E-Mail geschickt.' });
      }
      req.session.shopUser = String(u._id);
      res.json({ ok: true, user: pub(u) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/auth/2fa', async (req, res) => {
    try {
      if (limited(req)) return res.status(429).json({ error: 'Zu viele Versuche. Warte kurz.' });
      const email = String(req.body.email || '').trim().toLowerCase();
      const u = await users().findOne({ email });
      if (!u || !isOwnerMail(email) || !u.codeHash || u.codeExp < Date.now() || (u.codeTries || 0) >= 5)
        return res.status(401).json({ error: 'Code ungültig oder abgelaufen. Logge dich neu ein.' });
      if (sha(String(req.body.code || '').trim()) !== u.codeHash) {
        await users().updateOne({ _id: u._id }, { $inc: { codeTries: 1 } });
        return res.status(401).json({ error: 'Falscher Code.' });
      }
      await users().updateOne({ _id: u._id }, { $unset: { codeHash: '', codeExp: '', codeTries: '' } });
      req.session.shopUser = String(u._id);
      res.json({ ok: true, user: pub(u) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/auth/forgot', async (req, res) => {
    try {
      if (limited(req)) return res.status(429).json({ error: 'Zu viele Versuche. Warte kurz.' });
      const u = await users().findOne({ email: String(req.body.email || '').trim().toLowerCase() });
      if (u) {
        const token = crypto.randomBytes(32).toString('hex');
        await users().updateOne({ _id: u._id }, { $set: { resetHash: sha(token), resetExp: Date.now() + 3600000 } });
        await sendMail(u.email, 'Neues Passwort festlegen', resetMail(u.name, `${BASE}/?reset=${token}`));
      }
      res.json({ ok: true, message: 'Falls die Adresse registriert ist, haben wir dir einen Link geschickt.' });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/auth/reset', async (req, res) => {
    try {
      if (limited(req)) return res.status(429).json({ error: 'Zu viele Versuche. Warte kurz.' });
      const pw = String(req.body.password || '');
      const u = await users().findOne({ resetHash: sha(req.body.token || ''), resetExp: { $gt: Date.now() } });
      if (!u) return res.status(400).json({ error: 'Der Link ist ungültig oder abgelaufen. Fordere einen neuen an.' });
      if (pw.length < 8) return res.status(400).json({ error: 'Passwort: mindestens 8 Zeichen.' });
      if (isOwnerMail(u.email) && pw.length < 12) return res.status(400).json({ error: 'Für dieses Konto: mindestens 12 Zeichen.' });
      await users().updateOne({ _id: u._id }, { $set: { hash: await bcrypt.hash(pw, 11), verified: true }, $unset: { resetHash: '', resetExp: '', codeHash: '', codeExp: '' } });
      fails.delete(u.email);
      if (isOwnerMail(u.email)) return res.json({ ok: true, message: 'Passwort geändert. Bitte logge dich jetzt ein.' });
      req.session.shopUser = String(u._id);
      res.json({ ok: true, user: pub(u), message: 'Passwort geändert. Du bist eingeloggt.' });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.locals.sendMail = sendMail; app.locals.esc = esc; app.locals.isOwnerMail = isOwnerMail;
  const { ObjectId } = require('mongodb');
  app.locals.currentUser = async req => {
    try { return req.session.shopUser ? await users().findOne({ _id: new ObjectId(req.session.shopUser) }) : null; } catch (e) { return null; }
  };
  app.locals.requireUser = async (req, res, next) => {
    const u = await app.locals.currentUser(req);
    if (!u || !u.verified) return res.status(401).json({ error: 'Bitte einloggen.' });
    req.shopUser = u; next();
  };
  app.locals.requireOwner = async (req, res, next) => {
    const u = await app.locals.currentUser(req);
    if (!u || !u.verified || !isOwnerMail(u.email)) return res.status(403).json({ error: 'Nur für den Besitzer.' });
    req.shopUser = u; next();
  };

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
