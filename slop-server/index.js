// Slop Clicker payment server — all-in-one file.
// Storage here uses a flat JSON file for simplicity — fine for testing,
// swap for a real database before taking real money at scale.

require('dotenv').config();
const express = require('express');
const Stripe = require('stripe');
const fs = require('fs');
const path = require('path');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();

const DB_PATH = path.join(__dirname, 'data.json');
function loadDb() {
  if (!fs.existsSync(DB_PATH)) return { balances: {}, processedSessions: {} };
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}
function saveDb(data) { fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2)); }
function getBalance(playerId) { return loadDb().balances[playerId] || 0; }
function credit(playerId, amount) {
  const data = loadDb();
  data.balances[playerId] = (data.balances[playerId] || 0) + amount;
  saveDb(data);
}
function hasProcessed(sessionId) { return !!loadDb().processedSessions[sessionId]; }
function markProcessed(sessionId) {
  const data = loadDb();
  data.processedSessions[sessionId] = true;
  saveDb(data);
}

// Server-side source of truth for what each pack costs / grants.
const PACKS = {
  pack1: { priceId: process.env.STRIPE_PRICE_PACK1, gems: 50 },
  pack2: { priceId: process.env.STRIPE_PRICE_PACK2, gems: 300 },
  pack3: { priceId: process.env.STRIPE_PRICE_PACK3, gems: 1200 },
  pack4: { priceId: process.env.STRIPE_PRICE_PACK4, gems: 3000 },
};

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:8080';

// Webhook route needs the RAW body for signature verification — must be
// registered BEFORE express.json().
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const sessionId = session.id;
    const playerId = session.client_reference_id;
    const packId = session.metadata && session.metadata.packId;

    if (hasProcessed(sessionId)) return res.json({ received: true, duplicate: true });

    const pack = PACKS[packId];
    if (playerId && pack && session.payment_status === 'paid') {
      credit(playerId, pack.gems);
      markProcessed(sessionId);
      console.log(`Credited ${pack.gems} gems to ${playerId}`);
    } else {
      console.warn('Could not credit:', { playerId, packId, status: session.payment_status });
    }
  }
  res.json({ received: true });
});

app.use(express.json());

app.post('/create-checkout-session', async (req, res) => {
  try {
    const { packId, playerId } = req.body;
    const pack = PACKS[packId];
    if (!pack || !pack.priceId) return res.status(400).json({ error: 'Unknown pack' });
    if (!playerId) return res.status(400).json({ error: 'Missing playerId' });

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price: pack.priceId, quantity: 1 }],
      client_reference_id: playerId,
      metadata: { packId },
      success_url: `${FRONTEND_URL}/?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${FRONTEND_URL}/`,
    });
    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not create checkout session' });
  }
});

app.get('/balance/:playerId', (req, res) => {
  res.json({ gems: getBalance(req.params.playerId) });
});

const PORT = process.env.PORT || 4242;
app.listen(PORT, () => console.log(`Slop Clicker payment server running on :${PORT}`));
