const express = require('express');
const session = require('express-session');
const { MongoClient } = require('mongodb');
const path = require('path');

const app = express();
const mongoClient = new MongoClient(process.env.MONGODB_URI);
let db;

async function connectDB() {
  await mongoClient.connect();
  db = mongoClient.db('chroto-balance');
  console.log('Connected to MongoDB');
}

// Railway sitzt hinter einem Proxy, damit Cookies über HTTPS sicher gesetzt werden
app.set('trust proxy', 1);

app.use(express.json({ limit: '50kb' }));
app.use(express.urlencoded({ extended: true, limit: '50kb' }));

app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

// Anmeldung (Registrieren, E-Mail bestätigen, Login, Logout)
require('./auth')(app, () => db);

// Chat zwischen Käufern und Besitzer
require('./chat')(app, () => db);

// Bestellungen (erst offen, wenn ORDERS_OPEN=true in Railway gesetzt ist)
require('./orders')(app, () => db);

// Nur die Startseite wird ausgeliefert, NICHT der ganze Ordner
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Alles andere gibt es nicht
app.use((req, res) => {
  res.status(404).send('Nicht gefunden');
});

connectDB().then(() => {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log('Chroto Frags läuft auf Port ' + port));
}).catch(err => {
  console.error('Datenbank-Fehler:', err.message);
  process.exit(1);
});
