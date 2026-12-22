const express = require("express");
const cors = require("cors");
const Stripe = require("stripe");

const app = express();
const PORT = process.env.PORT || 3000;
const SITE_ORIGINS = (process.env.SITE_ORIGINS || "https://illaresellez.onrender.com,https://illarsellez.onrender.com").split(",").map(x => x.trim()).filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || SITE_ORIGINS.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed"));
  }
}));
app.use(express.json({ limit: "20kb" }));

const CATALOG = {
  "0": { name: "Moissanite Tennis Bracelet", amount: 79990 },
  "1": { name: "Moissanite Square Halo Ring", amount: 29990 },
  "2": { name: "Cross Style Bracelet", amount: 79990 },
  "3": { name: "Cross Ring", amount: 119990 },
  "4": { name: "Moissanite Cuban Bracelet", amount: 99990 },
  "5": { name: "Star Moissanite Ring", amount: 99990 },
  "6": { name: "Cuban Ring", amount: 69990 },
  "7": { name: "Stud X Star Bracelet", amount: 69990 }
};

app.get("/healthz", (_req, res) => res.json({ ok: true, service: "illaresellez-checkout" }));

app.post("/create-checkout-session", async (req, res) => {
  try {
    if (!process.env.STRIPE_SECRET_KEY) {
      return res.status(503).json({ error: "Checkout is not configured yet. Add the Stripe secret key in Render environment settings." });
    }
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const ids = req.body && req.body.items;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 160) {
      return res.status(400).json({ error: "Your bag is empty or contains too many items." });
    }

    const quantities = new Map();
    for (const id of ids) {
      const key = String(id);
      if (!Object.prototype.hasOwnProperty.call(CATALOG, key)) {
        return res.status(400).json({ error: "An item in your bag is not recognized." });
      }
      quantities.set(key, (quantities.get(key) || 0) + 1);
    }

    const line_items = [...quantities.entries()].map(([id, quantity]) => ({
      quantity,
      price_data: {
        currency: "usd",
        unit_amount: CATALOG[id].amount,
        product_data: { name: CATALOG[id].name }
      }
    }));

    const baseUrl = process.env.STORE_URL || "https://illaresellez.onrender.com";
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items,
      success_url: baseUrl + "/?checkout=success&session_id={CHECKOUT_SESSION_ID}",
      cancel_url: baseUrl + "/?checkout=cancelled"
    });
    return res.json({ url: session.url });
  } catch (error) {
    console.error("Stripe Checkout error:", error.message);
    return res.status(500).json({ error: "Unable to start secure checkout. Please try again." });
  }
});


app.get("/verify-session", async (req, res) => {
  try {
    if (!process.env.STRIPE_SECRET_KEY) {
      return res.status(503).json({ error: "Checkout is not configured." });
    }
    const sessionId = String(req.query.session_id || "");
    if (!sessionId.startsWith("cs_") || sessionId.length > 255) {
      return res.status(400).json({ error: "A valid checkout session is required." });
    }
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    return res.json({
      payment_status: session.payment_status,
      status: session.status
    });
  } catch (error) {
    console.error("Stripe session verification error:", error.message);
    return res.status(400).json({ error: "Unable to verify this payment. Please contact the store before placing another order." });
  }
});

app.listen(PORT, () => console.log("ILLARSELLEZ Checkout API listening on " + PORT));
