// Bestellungen für Chroto Frags.  Einbinden in index.js:  require('./orders')(app, () => db);
// (nach auth und chat).  Bestellungen werden erst angenommen, wenn in Railway  ORDERS_OPEN=true  gesetzt ist.
const { ObjectId } = require('mongodb');

/* ================= KONFIGURATION (muss zu index.html passen) ================= */
const PRICES = { me: { 2: 2, 3: 3, 5: 4, 10: 8 }, de: { 2: 4, 3: 6, 5: 8, 10: 14 }, ni: { 2: 6, 3: 8, 5: 12, 10: 20 } };
const AVAIL = { 2: false, 3: true, 5: false, 10: false };
const SHIP = 3.99, FREE_FROM = 20;
const COUNTRIES = [{ code: 'DE', name: 'Deutschland' }];          // später z.B. { code: 'AT', name: 'Österreich' } ergänzen
const PRODUCTS = {
  1: { cat: 'me', name: 'Rasasi Hawas Ice' }, 2: { cat: 'me', name: 'Lattafa Khamrah Qahwa' },
  3: { cat: 'me', name: 'Lattafa Opulent Dubai' }, 4: { cat: 'ni', name: 'Parfums de Marly Oajan' },
  5: { cat: 'me', name: 'French Avenue Liquid Brun' }, 6: { cat: 'me', name: 'French Avenue Aether Extrait' },
  7: { cat: 'me', name: 'Rayhaan Crimson' }, 8: { cat: 'de', name: 'Valentino Uomo Born in Roma Coral Fantasy' }
};
// Bestand in Stück (3-ml-Abfüllungen) pro Duft. Nicht aufgeführt = unbegrenzt. Beispiel: { 4: 2, 7: 1 }
const STOCK = {};
/* ============================================================================ */

const STATUS = ['neu', 'bezahlt', 'versendet', 'abgeschlossen', 'storniert'];
const STATUS_DE = { neu: 'Neu', bezahlt: 'Bezahlt', versendet: 'Versendet', abgeschlossen: 'Abgeschlossen', storniert: 'Storniert' };
const cents = n => Math.round(n * 100);
const eur = c => (c / 100).toFixed(2).replace('.', ',') + ' €';

module.exports = function (app, getDb) {
  const L = app.locals;
  const orders = () => getDb().collection('shop_orders');
  const msgs = () => getDb().collection('chat_msgs');
  const convs = () => getDb().collection('chat_convs');
  const counters = () => getDb().collection('shop_counters');
  const BASE = process.env.BASE_URL || 'https://chroto.store';

  const hits = new Map();
  const limited = (k, max) => { const now = Date.now(), a = (hits.get(k) || []).filter(t => now - t < 600000); a.push(now); hits.set(k, a); return a.length > max; };
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

  // Bestand: bestellte Stückzahl pro Duft (ohne stornierte Bestellungen)
  async function reserved() {
    const r = {};
    const list = await orders().find({ status: { $ne: 'storniert' } }).toArray();
    list.forEach(o => o.items.forEach(i => { r[i.id] = (r[i.id] || 0) + i.q; }));
    return r;
  }

  // Warenkorb prüfen und selbst nachrechnen (dem Browser wird nicht vertraut)
  async function price(items, country) {
    if (!COUNTRIES.some(c => c.code === country)) return { error: 'Wir liefern aktuell nur nach Deutschland.' };
    if (!Array.isArray(items) || !items.length || items.length > 20) return { error: 'Dein Warenkorb ist leer.' };
    const lines = [], want = {};
    for (const it of items) {
      const id = Number(it && it.id), s = Number(it && it.s), q = Number(it && it.q);
      const p = PRODUCTS[id];
      if (!p || !Number.isInteger(q) || q < 1 || q > 10) return { error: 'Ungültiger Warenkorb.' };
      if (!AVAIL[s] || !PRICES[p.cat][s]) return { error: p.name + ' gibt es in ' + s + ' ml gerade nicht.' };
      const unit = cents(PRICES[p.cat][s]);
      lines.push({ id, name: p.name, size: s, q, unit });
      want[id] = (want[id] || 0) + q;
    }
    const res = await reserved();
    for (const id of Object.keys(want)) {
      if (STOCK[id] !== undefined && want[id] > STOCK[id] - (res[id] || 0))
        return { error: PRODUCTS[id].name + ' ist nicht mehr in dieser Menge verfügbar.' };
    }
    const sub = lines.reduce((a, l) => a + l.unit * l.q, 0);
    const ship = sub >= cents(FREE_FROM) ? 0 : cents(SHIP);
    return { lines, sub, ship, total: sub + ship };
  }

  const pubOrder = (o, owner) => ({
    id: String(o._id), no: o.no, status: o.status, statusText: STATUS_DE[o.status], tracking: o.tracking || '',
    items: o.items, sub: o.sub, ship: o.ship, total: o.total, createdAt: o.createdAt,
    addr: o.addr, name: o.name, email: owner ? o.email : undefined
  });
  const canSee = (u, o) => L.isOwnerMail(u.email) || o.uid === String(u._id);

  const wrap = body => `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;background:#14110e;color:#f1e9da"><h2 style="color:#c9a24d;margin:0 0 12px">Chroto Frags</h2>${body}</div>`;
  const itemsHtml = o => '<table style="width:100%;border-collapse:collapse;margin:8px 0">' + o.items.map(i =>
    `<tr><td style="padding:3px 0">${i.q}× ${L.esc(i.name)} ${i.size} ml</td><td style="text-align:right">${eur(i.unit * i.q)}</td></tr>`).join('') +
    `<tr><td style="padding-top:6px;opacity:.7">Versand</td><td style="text-align:right;opacity:.7">${o.ship ? eur(o.ship) : 'kostenlos'}</td></tr>` +
    `<tr><td style="padding-top:6px"><b>Gesamt</b></td><td style="text-align:right"><b>${eur(o.total)}</b></td></tr></table>`;
  const addrHtml = a => `${L.esc(a.name)}<br>${L.esc(a.street)}<br>${L.esc(a.zip)} ${L.esc(a.city)}<br>${L.esc(a.country)}`;
  const mail = (to, subj, html) => L.sendMail(to, subj, wrap(html)).catch(e => console.error('mail', e.message));

  app.get('/shop/config', (req, res) => res.json({ ship: SHIP, freeFrom: FREE_FROM, countries: COUNTRIES, open: process.env.ORDERS_OPEN === 'true' }));

  app.post('/order/preview', async (req, res) => {
    try {
      if (limited('p' + req.ip, 60)) return res.status(429).json({ error: 'Zu viele Anfragen.' });
      const r = await price(req.body.items, str(req.body.country, 2).toUpperCase());
      if (r.error) return res.status(400).json({ error: r.error });
      res.json({ lines: r.lines, sub: r.sub, ship: r.ship, total: r.total });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/order/create', L.requireUser, async (req, res) => {
    try {
      if (process.env.ORDERS_OPEN !== 'true') return res.status(403).json({ error: 'Bestellungen sind noch nicht freigeschaltet. Bitte schau bald wieder vorbei.' });
      const u = req.shopUser, uid = String(u._id);
      if (limited('o' + uid, 5)) return res.status(429).json({ error: 'Zu viele Bestellungen. Warte kurz.' });
      if (req.body.agree !== true) return res.status(400).json({ error: 'Bitte bestätige AGB, Widerruf und Datenschutz.' });
      const a = req.body.addr || {};
      const addr = { name: str(a.name, 80), street: str(a.street, 100), zip: str(a.zip, 10), city: str(a.city, 60), country: str(a.country, 2).toUpperCase() };
      if (addr.name.length < 2 || addr.street.length < 4 || addr.city.length < 2) return res.status(400).json({ error: 'Bitte fülle die Lieferadresse vollständig aus.' });
      if (addr.country === 'DE' && !/^\d{5}$/.test(addr.zip)) return res.status(400).json({ error: 'Bitte gib eine gültige 5-stellige PLZ an.' });
      const r = await price(req.body.items, addr.country);
      if (r.error) return res.status(400).json({ error: r.error });
      const cn = await counters().findOneAndUpdate({ _id: 'order' }, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after' });
      const no = 'CF-' + String(cn.n).padStart(4, '0');
      addr.country = COUNTRIES.find(c => c.code === addr.country).name;
      const o = { no, uid, name: u.name, email: u.email, addr, items: r.lines, sub: r.sub, ship: r.ship, total: r.total,
        status: 'neu', tracking: '', createdAt: Date.now(), history: [{ s: 'neu', ts: Date.now() }] };
      const ins = await orders().insertOne(o); o._id = ins.insertedId;
      const ts = Date.now();
      await msgs().insertOne({ uid, from: 'system', type: 'order', orderId: String(o._id), text: 'Bestellung ' + no, ts });
      await convs().updateOne({ _id: uid }, { $set: { name: u.name, email: u.email, last: 'Bestellung ' + no, lastTs: ts, lastFrom: 'user' }, $inc: { unreadOwner: 1 } }, { upsert: true });
      mail(u.email, 'Deine Bestellung ' + no, `<p>Hallo ${L.esc(u.name)}, danke für deine Bestellung <b>${no}</b>!</p>${itemsHtml(o)}<p style="opacity:.8">Lieferadresse:<br>${addrHtml(addr)}</p><p>Wir melden uns im Chat bei dir mit den Infos zur Zahlung. Danach verschicken wir dein Paket.</p><p><a href="${BASE}/" style="color:#c9a24d">Zum Chat</a> (Konto → Mit dem Besitzer schreiben)</p>`);
      if (process.env.OWNER_EMAIL) mail(process.env.OWNER_EMAIL, 'Neue Bestellung ' + no, `<p><b>${L.esc(u.name)}</b> hat bestellt:</p>${itemsHtml(o)}<p>${addrHtml(addr)}</p><p><a href="${BASE}/" style="color:#c9a24d">Zur Seite</a> → Konto → Besitzer-Ansicht</p>`);
      res.json({ ok: true, order: pubOrder(o, false) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.get('/order/view', L.requireUser, async (req, res) => {
    try {
      const id = String(req.query.id || '');
      if (!/^[a-f0-9]{24}$/.test(id)) return res.status(400).json({ error: 'Ungültig.' });
      const o = await orders().findOne({ _id: new ObjectId(id) });
      if (!o || !canSee(req.shopUser, o)) return res.status(404).json({ error: 'Nicht gefunden.' });
      res.json({ order: pubOrder(o, L.isOwnerMail(req.shopUser.email)) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });

  app.post('/order/admin/status', L.requireOwner, async (req, res) => {
    try {
      const id = String(req.body.id || ''), status = String(req.body.status || '');
      if (!/^[a-f0-9]{24}$/.test(id) || !STATUS.includes(status)) return res.status(400).json({ error: 'Ungültig.' });
      const o = await orders().findOne({ _id: new ObjectId(id) });
      if (!o) return res.status(404).json({ error: 'Nicht gefunden.' });
      const tracking = str(req.body.tracking, 60);
      const changed = o.status !== status, trackChanged = (o.tracking || '') !== tracking;
      await orders().updateOne({ _id: o._id }, { $set: { status, tracking, history: (o.history || []).concat(changed ? [{ s: status, ts: Date.now() }] : []) } });
      const n = Object.assign({}, o, { status, tracking });
      if (changed || (status === 'versendet' && trackChanged)) {
        const ts = Date.now();
        const txt = 'Bestellung ' + o.no + ': ' + STATUS_DE[status] + (tracking && status === 'versendet' ? ' · Sendungsnummer ' + tracking : '');
        await msgs().insertOne({ uid: o.uid, from: 'system', type: 'status', orderId: String(o._id), text: txt, ts });
        await convs().updateOne({ _id: o.uid }, { $set: { last: txt, lastTs: ts, lastFrom: 'owner' }, $inc: { unreadUser: 1 } });
        const extra = { bezahlt: 'Deine Zahlung ist angekommen. Wir verpacken deine Bestellung.', versendet: 'Dein Paket ist unterwegs.' + (tracking ? '<br>Sendungsnummer: <b>' + L.esc(tracking) + '</b>' : ''),
          abgeschlossen: 'Danke für deine Bestellung! Wir freuen uns über Rückmeldungen im Chat.', storniert: 'Deine Bestellung wurde storniert. Bei Fragen schreib uns im Chat.' }[status];
        if (extra) mail(o.email, 'Bestellung ' + o.no + ': ' + STATUS_DE[status], `<p>Hallo ${L.esc(o.name)},</p><p>Status deiner Bestellung <b>${o.no}</b>: <b>${STATUS_DE[status]}</b></p><p>${extra}</p>`);
      }
      res.json({ ok: true, order: pubOrder(n, true) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Serverfehler.' }); }
  });
};
