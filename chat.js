// Chat zwischen Käufern und dem Besitzer.  Einbinden in index.js:  require('./chat')(app, () => db);
// (nach  require('./auth')(app, () => db);)
const { ObjectId } = require('mongodb');

module.exports = function (app, getDb) {
  const msgs = () => getDb().collection('chat_msgs');
  const convs = () => getDb().collection('chat_convs');
  const L = app.locals;
  const BASE = process.env.BASE_URL || 'https://chroto.store';
  const MAX = 1000;

  // Limit: 20 Nachrichten / 10 Min pro Nutzer
  const sent = new Map();
  const tooMany = id => {
    const now = Date.now(), a = (sent.get(id) || []).filter(t => now - t < 600000);
    a.push(now); sent.set(id, a); return a.length > 20;
  };
  const clean = t => String(t || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX);
  const pubMsg = m => ({ id: String(m._id), from: m.from, text: m.text, ts: m.ts, type: m.type || 'text', orderId: m.orderId || null });

  // ---- Benachrichtigungen: hier später Discord ergänzen ----
  // event: { type:'buyer_msg'|'owner_msg', convId, name, email, text }
  async function notify(ev, conv) {
    try {
      const now = Date.now();
      if (ev.type === 'buyer_msg') {
        if (now - (conv.lastMailOwner || 0) < 600000) return; // höchstens 1 Mail / 10 Min pro Chat
        await convs().updateOne({ _id: conv._id }, { $set: { lastMailOwner: now } });
        const to = process.env.OWNER_EMAIL;
        if (to) await L.sendMail(to, 'Neue Nachricht von ' + ev.name,
          `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#14110e;color:#f1e9da"><h2 style="color:#c9a24d;margin:0 0 12px">Chroto Frags</h2><p><b>${L.esc(ev.name)}</b> hat geschrieben:</p><p style="white-space:pre-wrap;border-left:3px solid #c9a24d;padding-left:12px">${L.esc(ev.text.slice(0, 300))}</p><p><a href="${BASE}/" style="color:#c9a24d">Zur Seite</a> → Konto → Besitzer-Ansicht</p></div>`);
      } else if (ev.type === 'owner_msg') {
        if (now - (conv.lastMailUser || 0) < 600000) return;
        await convs().updateOne({ _id: conv._id }, { $set: { lastMailUser: now } });
        await L.sendMail(ev.email, 'Neue Antwort von Chroto Frags',
          `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;background:#14110e;color:#f1e9da"><h2 style="color:#c9a24d;margin:0 0 12px">Chroto Frags</h2><p>Hallo ${L.esc(ev.name)}, du hast eine neue Antwort:</p><p style="white-space:pre-wrap;border-left:3px solid #c9a24d;padding-left:12px">${L.esc(ev.text.slice(0, 300))}</p><p><a href="${BASE}/" style="display:inline-block;padding:12px 22px;background:#c9a24d;color:#14110e;text-decoration:none;border-radius:999px;font-weight:bold">Zum Chat</a></p><p style="font-size:12px;opacity:.7">Logge dich ein und öffne Konto → Mit dem Besitzer schreiben.</p></div>`);
      }
    } catch (e) { console.error('notify', e.message); }
  }

  const isOwner = u => L.isOwnerMail(u.email);
  const sinceQ = q => { const n = Number(q.after); return Number.isFinite(n) && n > 0 ? n : 0; };

  // ===== Käufer =====
  app.get('/chat/messages', L.requireUser, async (req, res) => {
    try {
      const uid = String(req.shopUser._id);
      const list = await msgs().find({ uid, ts: { $gt: sinceQ(req.query) } }).sort({ ts: 1 }).limit(200).toArray();
      await convs().updateOne({ _id: uid }, { $set: { unreadUser: 0 } });
      res.json({ messages: list.map(pubMsg) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/chat/send', L.requireUser, async (req, res) => {
    try {
      const u = req.shopUser, uid = String(u._id);
      if (tooMany(uid)) return res.status(429).json({ error: 'Zu viele Nachrichten. Warte kurz.' });
      const text = clean(req.body.text);
      if (!text) return res.status(400).json({ error: 'Nachricht ist leer.' });
      const ts = Date.now();
      const r = await msgs().insertOne({ uid, from: 'user', text, ts });
      await convs().updateOne({ _id: uid },
        { $set: { name: u.name, email: u.email, last: text.slice(0, 80), lastTs: ts, lastFrom: 'user' }, $inc: { unreadOwner: 1 } }, { upsert: true });
      const conv = await convs().findOne({ _id: uid });
      notify({ type: 'buyer_msg', convId: uid, name: u.name, email: u.email, text }, conv);
      res.json({ ok: true, message: pubMsg({ _id: r.insertedId, from: 'user', text, ts }) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  // Zähler für das Symbol im Konto-Button (Käufer: Antworten, Besitzer: neue Nachrichten)
  app.get('/chat/unread', L.requireUser, async (req, res) => {
    try {
      if (isOwner(req.shopUser)) {
        const a = await convs().aggregate([{ $group: { _id: null, n: { $sum: '$unreadOwner' } } }]).toArray();
        return res.json({ unread: a[0] ? a[0].n : 0 });
      }
      const c = await convs().findOne({ _id: String(req.shopUser._id) });
      res.json({ unread: c ? c.unreadUser || 0 : 0 });
    } catch (e) { res.json({ unread: 0 }); }
  });

  // ===== Besitzer =====
  app.get('/chat/admin/list', L.requireOwner, async (req, res) => {
    try {
      const list = await convs().find({}).sort({ lastTs: -1 }).limit(100).toArray();
      res.json({ chats: list.map(c => ({ uid: c._id, name: c.name, email: c.email, last: c.last, lastTs: c.lastTs, lastFrom: c.lastFrom, unread: c.unreadOwner || 0 })) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.get('/chat/admin/messages', L.requireOwner, async (req, res) => {
    try {
      const uid = String(req.query.uid || '');
      if (!/^[a-f0-9]{24}$/.test(uid)) return res.status(400).json({ error: 'Ungültig.' });
      const list = await msgs().find({ uid, ts: { $gt: sinceQ(req.query) } }).sort({ ts: 1 }).limit(200).toArray();
      await convs().updateOne({ _id: uid }, { $set: { unreadOwner: 0 } });
      res.json({ messages: list.map(pubMsg) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/chat/admin/send', L.requireOwner, async (req, res) => {
    try {
      const uid = String(req.body.uid || '');
      if (!/^[a-f0-9]{24}$/.test(uid)) return res.status(400).json({ error: 'Ungültig.' });
      const conv = await convs().findOne({ _id: uid });
      if (!conv) return res.status(404).json({ error: 'Chat nicht gefunden.' });
      const text = clean(req.body.text);
      if (!text) return res.status(400).json({ error: 'Nachricht ist leer.' });
      const ts = Date.now();
      const r = await msgs().insertOne({ uid, from: 'owner', text, ts });
      await convs().updateOne({ _id: uid }, { $set: { last: text.slice(0, 80), lastTs: ts, lastFrom: 'owner', unreadOwner: 0 }, $inc: { unreadUser: 1 } });
      notify({ type: 'owner_msg', convId: uid, name: conv.name, email: conv.email, text }, conv);
      res.json({ ok: true, message: pubMsg({ _id: r.insertedId, from: 'owner', text, ts }) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });
};
