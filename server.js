const express = require('express'), fs = require('fs'), path = require('path');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken');
const app = express(), PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const DATA = path.join(__dirname, 'data'), DBF = path.join(DATA, 'db.json'), UP = path.join(__dirname, 'uploads');
fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(UP, { recursive: true });

// ---------- tiny JSON database ----------
function seed() {
  const mk = (id, name, year, price, km, loc, cond, type, trans) => ({ id, sellerId: 1, name, year, price, km, loc, cond, type, trans,
    desc: 'Clean car, documents complete. Sample listing.', images: [], status: 'available', views: 0, createdAt: Date.now() - id * 3600e3 });
  return { seq: { user: 1, car: 6, inq: 0 },
    users: [{ id: 1, name: 'Demo Motors', business: 'Demo Motors Accra', email: 'demo@drivegh.com', phone: '0240000000', hash: bcrypt.hashSync('demo1234', 8) }],
    cars: [mk(1, 'Toyota Corolla', 2015, 65000, 112000, 'Accra', 'Foreign used', 'Sedan', 'Auto'), mk(2, 'Honda CR-V', 2014, 95000, 134000, 'Tema', 'Foreign used', 'SUV', 'Auto'),
      mk(3, 'Toyota Hilux', 2018, 245000, 68000, 'Kumasi', 'Locally used', 'Pickup', 'Manual'), mk(4, 'Hyundai Elantra', 2016, 58000, 98000, 'Accra', 'Foreign used', 'Sedan', 'Auto'),
      mk(5, 'Kia Sportage', 2017, 110000, 87000, 'Takoradi', 'Foreign used', 'SUV', 'Auto'), mk(6, 'Toyota HiAce Bus', 2016, 160000, 140000, 'Kumasi', 'Locally used', 'Bus', 'Manual')],
    inquiries: [] };
}
let db = fs.existsSync(DBF) ? JSON.parse(fs.readFileSync(DBF, 'utf8')) : seed();
const save = () => fs.writeFileSync(DBF, JSON.stringify(db, null, 2));
db.buyers = db.buyers || []; db.favs = db.favs || {}; db.seq.buyer = db.seq.buyer || 0;
save();

// ---------- helpers ----------
const clients = new Set();
const emit = (type, extra = {}) => clients.forEach(r => r.write(`data: ${JSON.stringify({ type, ...extra })}\n\n`));
const str = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const num = v => Number(v) || 0;
const sign = (u, role = 'seller') => jwt.sign({ id: u.id, role }, SECRET, { expiresIn: '7d' });
const safeUser = u => ({ id: u.id, name: u.name, business: u.business, email: u.email, phone: u.phone });
const pub = c => { const s = db.users.find(u => u.id === c.sellerId) || {}; return { ...c, seller: { name: s.business || s.name, phone: s.phone } }; };
const auth = (req, res, next) => {
  try { const t = (req.headers.authorization || '').replace('Bearer ', ''); const p = jwt.verify(t, SECRET);
    if (p.role === 'buyer') throw 0; req.user = db.users.find(u => u.id === p.id); if (!req.user) throw 0; next(); }
  catch { res.status(401).json({ error: 'Please log in as a seller.' }); }
};
const safeBuyer = b => ({ id: b.id, name: b.name, email: b.email, phone: b.phone, bio: b.bio || '', avatar: b.avatar || '' });
const buyerAuth = (req, res, next) => {
  try { const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); if (p.role !== 'buyer') throw 0;
    req.buyer = db.buyers.find(b => b.id === p.id); if (!req.buyer) throw 0; next(); }
  catch { res.status(401).json({ error: 'Please log in to continue.', login: true }); }
};
function saveImgs(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, 6).map(d => {
    const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(d || ''); if (!m) return null;
    const f = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    fs.writeFileSync(path.join(UP, f), Buffer.from(m[2], 'base64')); return '/uploads/' + f;
  }).filter(Boolean);
}

app.use(express.json({ limit: '25mb' }));
app.use('/uploads', express.static(UP));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- live updates (Server-Sent Events) ----------
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n'); clients.add(res); req.on('close', () => clients.delete(res));
});

// ---------- seller accounts ----------
app.post('/api/seller/register', (req, res) => {
  const { name, business, email, phone, password } = req.body || {};
  if (!str(name) || !/^\S+@\S+\.\S+$/.test(str(email)) || str(phone).length < 9 || str(password, 100).length < 6)
    return res.status(400).json({ error: 'Enter your name, a valid email, phone number and a password of 6+ characters.' });
  const mail = str(email).toLowerCase();
  if (db.users.some(u => u.email === mail)) return res.status(409).json({ error: 'That email is already registered. Please log in.' });
  const u = { id: ++db.seq.user, name: str(name, 80), business: str(business, 80), email: mail, phone: str(phone, 20), hash: bcrypt.hashSync(String(password), 10) };
  db.users.push(u); save(); res.json({ token: sign(u), user: safeUser(u) });
});
app.post('/api/seller/login', (req, res) => {
  const u = db.users.find(x => x.email === str(req.body?.email).toLowerCase());
  if (!u || !bcrypt.compareSync(String(req.body?.password || ''), u.hash)) return res.status(401).json({ error: 'Wrong email or password.' });
  res.json({ token: sign(u), user: safeUser(u) });
});
app.get('/api/seller/me', auth, (req, res) => res.json(safeUser(req.user)));

// ---------- public car browsing (buyers) ----------
app.get('/api/cars', (req, res) => {
  const { q = '', loc = '', max = '', cond = '', type = '', sort = 'new' } = req.query;
  let list = db.cars.filter(c => (!q || c.name.toLowerCase().includes(String(q).toLowerCase())) && (!loc || c.loc === loc) &&
    (!max || c.price <= +max) && (!cond || c.cond === cond) && (!type || c.type === type));
  const by = { lo: (a, b) => a.price - b.price, hi: (a, b) => b.price - a.price, yr: (a, b) => b.year - a.year, new: (a, b) => b.createdAt - a.createdAt }[sort] || (() => 0);
  list.sort((a, b) => (a.status === 'sold') - (b.status === 'sold') || by(a, b));
  res.json(list.map(pub));
});
app.get('/api/cars/:id', (req, res) => {
  const c = db.cars.find(x => x.id === +req.params.id); if (!c) return res.status(404).json({ error: 'Car not found' });
  c.views++; save(); res.json(pub(c));
});
// ---------- buyer accounts (login needed to message sellers or save cars) ----------
app.post('/api/buyer/register', (req, res) => {
  const { name, email, phone, password } = req.body || {};
  if (!str(name) || !/^\S+@\S+\.\S+$/.test(str(email)) || str(phone).length < 9 || str(password, 100).length < 6)
    return res.status(400).json({ error: 'Enter your name, a valid email, phone number and a password of 6+ characters.' });
  const mail = str(email).toLowerCase();
  if (db.buyers.some(b => b.email === mail)) return res.status(409).json({ error: 'That email is already registered. Please log in.' });
  const b = { id: ++db.seq.buyer, name: str(name, 80), email: mail, phone: str(phone, 20), bio: '', avatar: '', hash: bcrypt.hashSync(String(password), 10) };
  db.buyers.push(b); db.favs[b.id] = []; save(); res.json({ token: sign(b, 'buyer'), user: { ...safeBuyer(b), favs: [] } });
});
app.post('/api/buyer/login', (req, res) => {
  const b = db.buyers.find(x => x.email === str(req.body?.email).toLowerCase());
  if (!b || !bcrypt.compareSync(String(req.body?.password || ''), b.hash)) return res.status(401).json({ error: 'Wrong email or password.' });
  res.json({ token: sign(b, 'buyer'), user: { ...safeBuyer(b), favs: db.favs[b.id] || [] } });
});
app.get('/api/buyer/me', buyerAuth, (req, res) => res.json({ ...safeBuyer(req.buyer), favs: db.favs[req.buyer.id] || [] }));
app.patch('/api/buyer/me', buyerAuth, (req, res) => {
  const b = req.buyer, x = req.body || {};
  if (x.name !== undefined) { if (!str(x.name)) return res.status(400).json({ error: 'Name can’t be empty.' }); b.name = str(x.name, 80); }
  if (x.phone !== undefined && str(x.phone).length >= 9) b.phone = str(x.phone, 20);
  if (x.bio !== undefined) b.bio = str(x.bio, 300);
  if (x.avatar) { const [f] = saveImgs([x.avatar]); if (f) { if (b.avatar) fs.unlink(path.join(__dirname, b.avatar), () => {}); b.avatar = f; } }
  save(); res.json(safeBuyer(b));
});
app.put('/api/buyer/favs/:id', buyerAuth, (req, res) => {
  const id = +req.params.id, l = db.favs[req.buyer.id] = db.favs[req.buyer.id] || [];
  if (!db.cars.some(c => c.id === id)) return res.status(404).json({ error: 'Car not found' });
  if (!l.includes(id)) l.push(id); save(); res.json(l);
});
app.delete('/api/buyer/favs/:id', buyerAuth, (req, res) => {
  db.favs[req.buyer.id] = (db.favs[req.buyer.id] || []).filter(x => x !== +req.params.id); save(); res.json(db.favs[req.buyer.id]);
});
app.get('/api/buyer/inquiries', buyerAuth, (req, res) => res.json(db.inquiries.filter(i => i.buyerId === req.buyer.id).sort((a, b) => b.createdAt - a.createdAt)));
app.post('/api/cars/:id/inquiries', buyerAuth, (req, res) => {
  const c = db.cars.find(x => x.id === +req.params.id); if (!c) return res.status(404).json({ error: 'Car not found' });
  if (c.status === 'sold') return res.status(400).json({ error: 'This car has already been sold.' });
  const msg = str(req.body?.message, 600); if (!msg) return res.status(400).json({ error: 'Please write a short message.' });
  db.inquiries.push({ id: ++db.seq.inq, carId: c.id, sellerId: c.sellerId, buyerId: req.buyer.id, carName: `${c.name} ${c.year}`, name: req.buyer.name, phone: req.buyer.phone, message: msg, createdAt: Date.now() });
  save(); emit('inquiry', { sellerId: c.sellerId }); res.json({ ok: true });
});

// ---------- seller-only actions ----------
app.get('/api/seller/cars', auth, (req, res) => res.json(db.cars.filter(c => c.sellerId === req.user.id).sort((a, b) => b.createdAt - a.createdAt)));
app.get('/api/seller/inquiries', auth, (req, res) => res.json(db.inquiries.filter(i => i.sellerId === req.user.id).sort((a, b) => b.createdAt - a.createdAt)
  .map(i => { const b = db.buyers.find(x => x.id === i.buyerId) || {}; return { ...i, name: b.name || i.name, phone: b.phone || i.phone, avatar: b.avatar || '', bio: b.bio || '' }; })));
app.post('/api/cars', auth, (req, res) => {
  const b = req.body || {};
  if (!str(b.name) || num(b.year) < 1980 || num(b.price) < 1000) return res.status(400).json({ error: 'Add the car name, year and a price.' });
  const c = { id: ++db.seq.car, sellerId: req.user.id, name: str(b.name, 80), year: num(b.year), price: num(b.price), km: num(b.km),
    loc: str(b.loc, 40) || 'Accra', cond: str(b.cond, 30) || 'Foreign used', type: str(b.type, 20) || 'Sedan', trans: str(b.trans, 20) || 'Auto',
    desc: str(b.desc, 1000), images: saveImgs(b.images), status: 'available', views: 0, createdAt: Date.now() };
  db.cars.push(c); save(); emit('cars', { title: `${c.name} ${c.year}` }); res.json(c);
});
app.patch('/api/seller/cars/:id', auth, (req, res) => {
  const c = db.cars.find(x => x.id === +req.params.id && x.sellerId === req.user.id); if (!c) return res.status(404).json({ error: 'Not found' });
  if (['available', 'sold'].includes(req.body?.status)) c.status = req.body.status;
  save(); emit('cars'); res.json(c);
});
app.delete('/api/seller/cars/:id', auth, (req, res) => {
  const i = db.cars.findIndex(x => x.id === +req.params.id && x.sellerId === req.user.id); if (i < 0) return res.status(404).json({ error: 'Not found' });
  (db.cars[i].images || []).forEach(f => fs.unlink(path.join(__dirname, f), () => {}));
  db.cars.splice(i, 1); save(); emit('cars'); res.json({ ok: true });
});

app.listen(PORT, () => console.log(`DriveGH running: buyers http://localhost:${PORT}  |  sellers http://localhost:${PORT}/seller.html`));
