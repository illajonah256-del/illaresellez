const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({
  origin: process.env.SITE_ORIGIN || 'https://jjme.onrender.com',
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type']
}));
app.use(express.json({ limit: '20kb' }));

if (!process.env.DATABASE_URL || !process.env.SESSION_SECRET || !process.env.ADMIN_EMAIL) {
  console.error('Missing required DATABASE_URL, SESSION_SECRET or ADMIN_EMAIL environment variable.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  max: 5
});

app.use(session({
  store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  name: 'jjme_admin_session',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'none',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false });
const orderLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
const trackingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });
const adminEmail = String(process.env.ADMIN_EMAIL).trim().toLowerCase();

const mailConfigured = Boolean(process.env.BREVO_API_KEY && process.env.BREVO_FROM_EMAIL);

async function sendPasswordResetEmail({ to, link }) {
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      sender: { name: 'JJME', email: process.env.BREVO_FROM_EMAIL },
      to: [{ email: to }],
      subject: 'Reset your JJME customer password',
      textContent: 'Use this one-time link within 30 minutes to reset your JJME password: ' + link + '\\nIf you did not request this, ignore this email.',
      htmlContent: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:36px 16px;background:#f5f6fa;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#171923"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e8eaf1;border-radius:16px;overflow:hidden"><tr><td style="padding:30px 36px 22px;border-bottom:1px solid #eef0f5"><div style="font-size:24px;font-weight:800;letter-spacing:-1.5px;color:#171923">JJME<span style="color:#7667ff">.</span></div><div style="margin-top:5px;font-size:10px;letter-spacing:2px;color:#858b9a;font-weight:700">BUILD BEYOND</div></td></tr><tr><td style="padding:36px"><div style="display:inline-block;padding:6px 10px;background:#f1efff;color:#6252e8;border-radius:20px;font-size:11px;font-weight:700;letter-spacing:.4px">ACCOUNT SECURITY</div><h1 style="margin:20px 0 12px;font-size:27px;line-height:1.2;letter-spacing:-1px;color:#171923">Reset your password</h1><p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#626a79">We received a request to reset the password for your JJME customer account. Use the secure button below to choose a new password.</p><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#7667ff" style="border-radius:9px"><a href="${link}" style="display:inline-block;padding:14px 22px;color:#fff;text-decoration:none;font-size:14px;font-weight:700">Reset password&nbsp; →</a></td></tr></table><p style="margin:26px 0 8px;font-size:12px;line-height:1.7;color:#858b9a">This one-time link expires in <strong style="color:#505767">30 minutes</strong> and can only be used once.</p><p style="margin:0;font-size:12px;line-height:1.7;color:#858b9a">If the button does not work, copy and paste this link into your browser:</p><p style="margin:8px 0 0;word-break:break-all;font-size:11px;line-height:1.6;color:#6252e8">${link}</p></td></tr><tr><td style="padding:20px 36px;background:#fafbfc;border-top:1px solid #eef0f5"><p style="margin:0;font-size:11px;line-height:1.7;color:#9298a5">If you did not request this change, you can safely ignore this email. Your password will remain unchanged.</p><p style="margin:12px 0 0;font-size:11px;color:#a0a5b0">JJME · Customer support</p></td></tr></table></body></html>`
    }),
    signal: AbortSignal.timeout(10000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = result.message || result.code || ('HTTP ' + response.status);
    throw new Error('Email provider rejected the message: ' + detail);
  }
  return result;
}


async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS customers (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS admins (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS customer_password_reset_tokens (
      token_hash TEXT PRIMARY KEY,
      customer_id BIGINT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS customer_password_reset_customer_idx ON customer_password_reset_tokens(customer_id);
    CREATE TABLE IF NOT EXISTS admin_password_reset_tokens (
      token_hash TEXT PRIMARY KEY,
      consumed_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS product_inventory (
      product_type TEXT PRIMARY KEY CHECK (product_type IN ('solid','hollow')),
      stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO product_inventory (product_type, stock_quantity) VALUES ('solid',0),('hollow',0)
      ON CONFLICT (product_type) DO NOTHING;
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      product_type TEXT NOT NULL DEFAULT 'solid' CHECK (product_type IN ('solid','hollow')),
      order_items JSONB NOT NULL DEFAULT '[]'::jsonb,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      estimated_total NUMERIC(12,2) NOT NULL,
      fulfilment TEXT NOT NULL CHECK (fulfilment IN ('Cash on delivery','Cash at agreed collection')),
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method = 'cash'),
      cash_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (cash_status IN ('unpaid','paid')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','fulfilled','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_id BIGINT REFERENCES customers(id) ON DELETE SET NULL;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS product_type TEXT NOT NULL DEFAULT 'solid' CHECK (product_type IN ('solid','hollow'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_items JSONB NOT NULL DEFAULT '[]'::jsonb;
    CREATE INDEX IF NOT EXISTS orders_customer_id_idx ON orders(customer_id);
    CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders(created_at DESC);
  `);
  if (process.env.ADMIN_PASSWORD_RESET_TOKEN) {
    const resetHash = crypto.createHash('sha256').update(process.env.ADMIN_PASSWORD_RESET_TOKEN).digest('hex');
    await pool.query('INSERT INTO admin_password_reset_tokens (token_hash) VALUES ($1) ON CONFLICT (token_hash) DO NOTHING', [resetHash]);
  }
}

function requireAdmin(req, res, next) {
  if (!req.session || req.session.adminEmail !== adminEmail) return res.status(401).json({ error: 'Please sign in as JJME management.' });
  next();
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

app.get('/healthz', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, service: 'jjme-api' }); }
  catch { res.status(503).json({ ok: false }); }
});

app.get('/api/products', async (_req, res) => {
  try {
    const result = await pool.query('SELECT product_type, stock_quantity, updated_at FROM product_inventory ORDER BY product_type');
    res.set('Cache-Control', 'no-store');
    res.json({ products: result.rows });
  } catch (err) {
    console.error('Product inventory lookup failed:', err.message);
    res.status(500).json({ error: 'Product availability is temporarily unavailable.' });
  }
});

app.post('/api/orders', orderLimiter, requireCustomer, async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const customerResult = await pool.query('SELECT full_name,email,phone FROM customers WHERE id=$1', [req.session.customerId]);
    if (!customerResult.rowCount) return res.status(401).json({ error: 'Please sign in again to place your order.' });
    const customer = customerResult.rows[0];
    const name = customer.full_name;
    const email = customer.email;
    const phone = String(req.body.phone || customer.phone || '').trim().slice(0, 50);
    const fulfilment = String(req.body.fulfilment || '');
    const address = String(req.body.address || '').trim().slice(0, 500);
    const notes = String(req.body.notes || '').trim().slice(0, 2000);
    let items = req.body.items;
    if (!Array.isArray(items)) items = [{ productType: String(req.body.productType || 'solid').toLowerCase(), quantity: Number(req.body.quantity) }];
    if (items.length < 1 || items.length > 2) return res.status(400).json({ error: 'Choose solid blocks, hollow blocks, or both.' });
    const seen = new Set();
    const cleanItems = items.map(item => {
      const productType = String(item.productType || '').toLowerCase(), quantity = Number(item.quantity);
      if (!['solid','hollow'].includes(productType) || seen.has(productType) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000) throw new Error('Each block type needs a whole quantity of at least 1.');
      seen.add(productType);
      return { productType, quantity, unitPrice: 1.5, lineTotal: Number((quantity * 1.5).toFixed(2)) };
    });
    const quantity = cleanItems.reduce((sum,item)=>sum+item.quantity,0);
    const total = cleanItems.reduce((sum,item)=>sum+item.lineTotal,0).toFixed(2);
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !phone || quantity > 1000000 || !['Cash on delivery','Cash at agreed collection'].includes(fulfilment)) return res.status(400).json({ error: 'Please check your name, email, phone, quantities and cash fulfilment option.' });
    await client.query('BEGIN');
    for (const item of cleanItems) {
      const stock = await client.query(
        'UPDATE product_inventory SET stock_quantity=stock_quantity-$1,updated_at=NOW() WHERE product_type=$2 AND stock_quantity >= $1 RETURNING stock_quantity',
        [item.quantity,item.productType]
      );
      if (!stock.rowCount) {
        const current = await client.query('SELECT stock_quantity FROM product_inventory WHERE product_type=$1', [item.productType]);
        const available = current.rowCount ? Number(current.rows[0].stock_quantity) : 0;
        throw new Error('INSUFFICIENT_STOCK:' + item.productType + ':' + available);
      }
    }
    const result = await client.query(
      `INSERT INTO orders (customer_id,customer_name,customer_email,customer_phone,product_type,order_items,quantity,estimated_total,fulfilment,address,notes)
       VALUES ($1,$2,$3,$4,'solid',$5::jsonb,$6,$7,$8,$9,$10)
       RETURNING id,order_items,quantity,estimated_total,status,created_at`,
      [req.session.customerId || null,name,email,phone,JSON.stringify(cleanItems),quantity,total,fulfilment,address,notes]
    );
    await client.query('COMMIT');
    res.status(201).json({ message: 'Order request saved. JJME must confirm it with you.', order: result.rows[0] });
  } catch(err) {
    if (client) await client.query('ROLLBACK').catch(()=>{});
    if (err.message.includes('whole quantity')) return res.status(400).json({ error: err.message });
    if (err.message.startsWith('INSUFFICIENT_STOCK:')) {
      const [,type,available] = err.message.split(':');
      return res.status(409).json({ error: 'Only ' + available + ' ' + type + ' blocks are currently in stock. Update your cart and try again.' });
    }
    console.error('Order save failed:',err.message);
    res.status(500).json({ error: 'We could not save your order. Please try again or contact JJME by WhatsApp.' });
  } finally { if (client) client.release(); }
});

app.post('/api/orders/track', trackingLimiter, async (req, res) => {
  const id = Number(req.body.orderId);
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
  const phoneDigits = String(req.body.phone || '').replace(/\D/g, '').slice(0, 30);
  if (!Number.isSafeInteger(id) || id < 1 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phoneDigits.length < 6) {
    return res.status(400).json({ error: 'Enter your order number, order email and phone number.' });
  }
  try {
    const result = await pool.query(
      `SELECT id, order_items, product_type, quantity, estimated_total, fulfilment, status, created_at, updated_at
       FROM orders
       WHERE id=$1 AND lower(customer_email)=$2
         AND regexp_replace(customer_phone, '[^0-9]', '', 'g')=$3
       LIMIT 1`,
      [id, email, phoneDigits]
    );
    res.set('Cache-Control', 'no-store');
    if (!result.rowCount) return res.status(404).json({ error: 'We could not match those details to an order. Check them and try again.' });
    const order = result.rows[0];
    res.json({ order });
  } catch (err) {
    console.error('Order tracking lookup failed:', err.message);
    res.status(500).json({ error: 'Order tracking is temporarily unavailable. Please contact JJME.' });
  }
});

function requireCustomer(req, res, next) {
  if (!req.session || !Number.isSafeInteger(req.session.customerId)) return res.status(401).json({ error: 'Please sign in to your JJME customer account.' });
  next();
}

app.post('/api/customer/signup', authLimiter, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 120);
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
    const phone = String(req.body.phone || '').trim().slice(0, 50);
    const password = String(req.body.password || '');
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 128) return res.status(400).json({ error: 'Enter your name, a valid email and a password between 12 and 128 characters.' });
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query('INSERT INTO customers (full_name,email,phone,password_hash) VALUES ($1,$2,$3,$4) RETURNING id,full_name,email', [name,email,phone,hash]);
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Account created. Please sign in.' });
      req.session.customerId = Number(result.rows[0].id);
      req.session.customerEmail = result.rows[0].email;
      req.session.save(saveErr => saveErr ? res.status(500).json({ error: 'Account created. Please sign in.' }) : res.status(201).json({ customer: result.rows[0] }));
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    console.error('Customer signup failed:', err.message);
    res.status(500).json({ error: 'Could not create your account.' });
  }
});

app.post('/api/customer/forgot-password', authLimiter, async (req, res) => {
  if (!mailConfigured) return res.status(503).json({ error: 'Customer email recovery is not configured yet. Please contact JJME support.' });
  const email = String(req.body.email || '').trim().toLowerCase().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  try {
    const found = await pool.query('SELECT id,email FROM customers WHERE email=$1', [email]);
    if (found.rowCount) {
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      await pool.query('INSERT INTO customer_password_reset_tokens (token_hash,customer_id,expires_at) VALUES ($1,$2,NOW()+INTERVAL \'30 minutes\')', [tokenHash,found.rows[0].id]);
      const link = String(process.env.SITE_ORIGIN || 'https://jjme.onrender.com').replace(/\/+$/,'') + '/reset-password.html?token=' + encodeURIComponent(token);
      await sendPasswordResetEmail({ to: found.rows[0].email, link });
    }
    res.json({ message: 'If an account exists for that email, a password reset link has been sent. Check your inbox and spam folder.' });
  } catch (err) {
    console.error('Customer password recovery request failed:', err.message);
    res.status(500).json({ error: 'Could not send a recovery email. Please contact JJME support.' });
  }
});

app.post('/api/customer/reset-password', authLimiter, async (req, res) => {
  const token = String(req.body.token || '');
  const newPassword = String(req.body.newPassword || '');
  if (!/^[a-f0-9]{64}$/i.test(token) || newPassword.length < 12 || newPassword.length > 128) {
    return res.status(400).json({ error: 'Use a valid reset link and a password between 12 and 128 characters.' });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const found = await client.query('SELECT token_hash,customer_id FROM customer_password_reset_tokens WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>NOW() FOR UPDATE', [tokenHash]);
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This reset link is invalid, expired or already used. Request a new one.' });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    const customerId = String(found.rows[0].customer_id);
    await client.query('UPDATE customers SET password_hash=$1 WHERE id=$2', [hash,customerId]);
    await client.query('UPDATE customer_password_reset_tokens SET consumed_at=NOW() WHERE token_hash=$1', [tokenHash]);
    await client.query("DELETE FROM user_sessions WHERE sess->>'customerId'=$1", [customerId]);
    await client.query('COMMIT');
    res.json({ message: 'Your password has been reset. Sign in using your new password.' });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Customer password reset failed:', err.message);
    res.status(500).json({ error: 'Could not reset your password. Please contact JJME support.' });
  } finally {
    if (client) client.release();
  }
});

app.post('/api/customer/login', authLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const result = await pool.query('SELECT id,full_name,email,password_hash FROM customers WHERE email=$1', [email]);
    if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) return res.status(401).json({ error: 'Invalid email or password.' });
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Could not start a secure session.' });
      req.session.customerId = Number(result.rows[0].id);
      req.session.customerEmail = result.rows[0].email;
      req.session.save(saveErr => saveErr ? res.status(500).json({ error: 'Could not save your session.' }) : res.json({ customer: { id: result.rows[0].id, full_name: result.rows[0].full_name, email: result.rows[0].email } }));
    });
  } catch (err) {
    console.error('Customer login failed:', err.message);
    res.status(500).json({ error: 'Could not sign in.' });
  }
});

app.get('/api/customer/me', requireCustomer, async (req, res) => {
  try {
    const result = await pool.query('SELECT id,full_name,email,phone FROM customers WHERE id=$1', [req.session.customerId]);
    if (!result.rowCount) return res.status(401).json({ error: 'Customer account not found.' });
    res.set('Cache-Control', 'no-store');
    res.json({ customer: result.rows[0] });
  } catch (err) {
    console.error('Customer profile lookup failed:', err.message);
    res.status(500).json({ error: 'Could not load your customer account.' });
  }
});
app.post('/api/customer/logout', requireCustomer, (req, res) => {
  req.session.destroy(() => res.json({ message: 'Signed out.' }));
});

app.get('/api/customer/orders', requireCustomer, async (req, res) => {
  try {
    const result = await pool.query('SELECT id,product_type,order_items,quantity,estimated_total,fulfilment,status,cash_status,created_at FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100', [req.session.customerId]);
    res.set('Cache-Control', 'no-store');
    res.json({ orders: result.rows });
  } catch (err) {
    console.error('Customer order listing failed:', err.message);
    res.status(500).json({ error: 'Could not load your orders.' });
  }
});

app.post('/api/customer/orders/:id/cancel', requireCustomer, orderLimiter, async (req,res)=>{
 const id=Number(req.params.id); if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid order number.'});
 let client;
 try{
  client=await pool.connect();
  await client.query('BEGIN');
  const found=await client.query('SELECT id,status,cash_status,product_type,order_items,quantity FROM orders WHERE id=$1 AND customer_id=$2 FOR UPDATE',[id,req.session.customerId]);
  if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'That order was not found in your account.'});}
  const o=found.rows[0]; if(o.status!=='pending'){await client.query('ROLLBACK');return res.status(409).json({error:'Only pending orders can be cancelled from your account. Please contact JJME for help.'});} if(o.cash_status==='paid'){await client.query('ROLLBACK');return res.status(409).json({error:'This order is marked as paid. Please contact JJME to arrange cancellation and resolve the cash record.'});}
  let items=Array.isArray(o.order_items)?o.order_items:[];if(!items.length)items=[{productType:o.product_type||'solid',quantity:Number(o.quantity)}];
  for(const item of items){const type=String(item.productType||'').toLowerCase(),qty=Number(item.quantity);if(!['solid','hollow'].includes(type)||!Number.isSafeInteger(qty)||qty<1)throw new Error('Invalid saved order items.');const restored=await client.query('UPDATE product_inventory SET stock_quantity=stock_quantity+$1,updated_at=NOW() WHERE product_type=$2 RETURNING product_type',[qty,type]);if(!restored.rowCount)throw new Error('Inventory record missing for '+type+' blocks.');}
  const updated=await client.query("UPDATE orders SET status='cancelled',updated_at=NOW() WHERE id=$1 AND customer_id=$2 AND status='pending' RETURNING id,status,updated_at",[id,req.session.customerId]);
  if(!updated.rowCount)throw new Error('Order status changed. Refresh your account and try again.');
  await client.query('COMMIT');res.json({message:'Your pending order has been cancelled.',order:updated.rows[0]});
 }catch(err){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Customer order cancellation failed:',err.message);if(!res.headersSent)res.status(500).json({error:'Could not cancel this order. Please contact JJME.'});}
 finally{if(client)client.release();}
});

app.get('/api/admin/setup-status', async (_req, res) => {
  try {    const result = await pool.query('SELECT EXISTS (SELECT 1 FROM admins WHERE email=$1) AS configured', [adminEmail]);
    res.json({ configured: result.rows[0].configured });
  } catch { res.status(500).json({ error: 'Could not check management setup.' }); }
});

app.post('/api/admin/setup', authLimiter, async (req, res) => {
  try {
    const token = String(req.body.token || '');
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!process.env.ADMIN_SETUP_TOKEN || !safeEqual(token, process.env.ADMIN_SETUP_TOKEN)) return res.status(403).json({ error: 'Invalid one-time setup token.' });
    if (email !== adminEmail) return res.status(403).json({ error: 'Only the configured JJME management email can be registered.' });
    if (password.length < 12 || password.length > 128) return res.status(400).json({ error: 'Use a password between 12 and 128 characters.' });
    const exists = await pool.query('SELECT 1 FROM admins WHERE email=$1', [adminEmail]);
    if (exists.rowCount) return res.status(409).json({ error: 'Management account is already set up. Please sign in.' });
    const hash = await bcrypt.hash(password, 12);
    await pool.query('INSERT INTO admins (email,password_hash) VALUES ($1,$2)', [adminEmail,hash]);
    req.session.adminEmail = adminEmail;
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Account created. Please sign in.' });
      req.session.adminEmail = adminEmail;
      req.session.save(saveErr => saveErr ? res.status(500).json({ error: 'Account created. Please sign in.' }) : res.json({ message: 'Management account created.' }));
    });
  } catch (err) {
    console.error('Admin setup failed:', err.message);
    res.status(500).json({ error: 'Could not create the management account.' });
  }
});

app.post('/api/admin/login', authLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (email !== adminEmail) return res.status(401).json({ error: 'Invalid management email or password.' });
    const result = await pool.query('SELECT password_hash FROM admins WHERE email=$1', [adminEmail]);
    if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) return res.status(401).json({ error: 'Invalid management email or password.' });
    req.session.regenerate(err => {
      if (err) return res.status(500).json({ error: 'Could not start a secure session.' });
      req.session.adminEmail = adminEmail;
      req.session.save(saveErr => saveErr ? res.status(500).json({ error: 'Could not save your session.' }) : res.json({ message: 'Signed in.' }));
    });
  } catch (err) {
    console.error('Admin login failed:', err.message);
    res.status(500).json({ error: 'Could not sign in.' });
  }
});

app.post('/api/admin/reset-password', authLimiter, async (req, res) => {
  const token = String(req.body.token || '');
  const newPassword = String(req.body.newPassword || '');
  if (newPassword.length < 12 || newPassword.length > 128) {
    return res.status(400).json({ error: 'Use a new password between 12 and 128 characters.' });
  }
  if (!process.env.ADMIN_PASSWORD_RESET_TOKEN || !token) {
    return res.status(403).json({ error: 'Password reset is not available or the reset token is invalid.' });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const tokenRow = await client.query('SELECT token_hash FROM admin_password_reset_tokens WHERE token_hash=$1 AND consumed_at IS NULL FOR UPDATE', [tokenHash]);
    if (!tokenRow.rowCount || !safeEqual(token, process.env.ADMIN_PASSWORD_RESET_TOKEN)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Invalid or already-used reset token.' });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    await client.query('UPDATE admins SET password_hash=$1 WHERE email=$2', [hash, adminEmail]);
    await client.query('UPDATE admin_password_reset_tokens SET consumed_at=NOW() WHERE token_hash=$1', [tokenHash]);
    await client.query('COMMIT');
    res.json({ message: 'Management password reset successfully. Sign in with your new password.' });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Admin password reset failed:', err.message);
    res.status(500).json({ error: 'Could not reset the management password.' });
  } finally {
    if (client) client.release();
  }
});

app.post('/api/admin/change-password', authLimiter, requireAdmin, async (req, res) => {
  try {
    const currentPassword = String(req.body.currentPassword || '');
    const newPassword = String(req.body.newPassword || '');
    if (newPassword.length < 12 || newPassword.length > 128) {
      return res.status(400).json({ error: 'Use a new password between 12 and 128 characters.' });
    }
    const result = await pool.query('SELECT password_hash FROM admins WHERE email=$1', [adminEmail]);
    if (!result.rowCount || !(await bcrypt.compare(currentPassword, result.rows[0].password_hash))) {
      return res.status(401).json({ error: 'Your current password is incorrect.' });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    await pool.query('UPDATE admins SET password_hash=$1 WHERE email=$2', [hash, adminEmail]);
    res.json({ message: 'Management password updated successfully.' });
  } catch (err) {
    console.error('Admin password change failed:', err.message);
    res.status(500).json({ error: 'Could not update the management password.' });
  }
});

app.get('/api/admin/me', requireAdmin, (_req, res) => res.json({ email: adminEmail }));
app.post('/api/admin/logout', requireAdmin, (req, res) => req.session.destroy(() => res.json({ message: 'Signed out.' })));

app.get('/api/admin/backup', requireAdmin, async (_req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    const [customers,admins,orders,inventory] = await Promise.all([
      client.query('SELECT id,full_name,email,phone,password_hash,created_at FROM customers ORDER BY id'),
      client.query('SELECT id,email,password_hash,created_at FROM admins ORDER BY id'),
      client.query('SELECT * FROM orders ORDER BY id'),
      client.query('SELECT * FROM product_inventory ORDER BY product_type')
    ]);
    await client.query('COMMIT');
    res.set('Cache-Control', 'no-store');
    res.set('Content-Disposition', 'attachment; filename="jjme-backup-' + new Date().toISOString().slice(0,10) + '.json"');
    res.json({format:'jjme-backup-v1',createdAt:new Date().toISOString(),warning:'Contains password hashes and customer personal data. Store securely.',data:{customers:customers.rows,admins:admins.rows,orders:orders.rows,inventory:inventory.rows}});
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('JJME backup export failed:', err.message);
    res.status(500).json({error:'Could not create the database backup.'});
  } finally { if (client) client.release(); }
});

app.get('/api/admin/inventory', requireAdmin, async (_req, res) => {
  try {
    const result = await pool.query('SELECT product_type,stock_quantity,updated_at FROM product_inventory ORDER BY product_type');
    res.json({ products: result.rows });
  } catch (err) {
    console.error('Inventory admin lookup failed:', err.message);
    res.status(500).json({ error: 'Could not load inventory.' });
  }
});

app.patch('/api/admin/inventory/:type', requireAdmin, async (req, res) => {
  const type = String(req.params.type || '').toLowerCase();
  const quantity = Number(req.body.stock_quantity);
  if (!['solid','hollow'].includes(type) || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 10000000) {
    return res.status(400).json({ error: 'Enter a whole stock quantity from 0 to 10,000,000.' });
  }
  try {
    const result = await pool.query(
      'INSERT INTO product_inventory (product_type,stock_quantity,updated_at) VALUES ($1,$2,NOW()) ON CONFLICT (product_type) DO UPDATE SET stock_quantity=EXCLUDED.stock_quantity,updated_at=NOW() RETURNING product_type,stock_quantity,updated_at',
      [type,quantity]
    );
    res.json({ product: result.rows[0] });
  } catch (err) {
    console.error('Inventory update failed:', err.message);
    res.status(500).json({ error: 'Could not update stock.' });
  }
});

app.get('/api/admin/orders', requireAdmin, async (_req, res) => {
  try {
    const result = await pool.query('SELECT id, customer_name, customer_email, customer_phone, product_type, order_items, quantity, estimated_total, fulfilment, address, notes, payment_method, cash_status, status, created_at FROM orders ORDER BY created_at DESC LIMIT 500');
    res.json({ orders: result.rows });
  } catch (err) {
    console.error('Order listing failed:', err.message);
    res.status(500).json({ error: 'Could not load orders.' });
  }
});

app.patch('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body.status || '');
  const cashStatus = String(req.body.cash_status || '');
  if (!Number.isSafeInteger(id) || id < 1 || !['pending','confirmed','fulfilled','cancelled'].includes(status) || !['unpaid','paid'].includes(cashStatus)) {
    return res.status(400).json({ error: 'Invalid order update.' });
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const found = await client.query('SELECT id,status,cash_status,product_type,order_items,quantity FROM orders WHERE id=$1 FOR UPDATE', [id]);
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Order not found.' });
    }
    const order = found.rows[0];
    const allowed = {
      pending: ['pending','confirmed','cancelled'],
      confirmed: ['confirmed','fulfilled','cancelled'],
      fulfilled: ['fulfilled'],
      cancelled: ['cancelled']
    };
    if (!allowed[order.status]?.includes(status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'That status change is not allowed. Orders must move forward; cancelled and fulfilled orders cannot be reopened.' });
    }
    if (order.status === 'cancelled' && cashStatus !== order.cash_status) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A cancelled order is locked. Contact JJME if its cash record needs correction.' });
    }
    if (status === 'cancelled' && order.cash_status === 'paid') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'A paid order cannot be cancelled here. Resolve the cash record first.' });
    }
    if (status === 'cancelled' && order.status !== 'cancelled') {
      let items = Array.isArray(order.order_items) ? order.order_items : [];
      if (!items.length) items = [{ productType: order.product_type || 'solid', quantity: Number(order.quantity) }];
      for (const item of items) {
        const type = String(item.productType || '').toLowerCase(), quantity = Number(item.quantity);
        if (!['solid','hollow'].includes(type) || !Number.isSafeInteger(quantity) || quantity < 1) throw new Error('Invalid saved order items; inventory was not changed.');
        const restored = await client.query('UPDATE product_inventory SET stock_quantity=stock_quantity+$1,updated_at=NOW() WHERE product_type=$2 RETURNING product_type', [quantity,type]);
        if (!restored.rowCount) throw new Error('Inventory record missing for ' + type + ' blocks.');
      }
    }
    const updated = await client.query(
      'UPDATE orders SET status=$1,cash_status=$2,updated_at=NOW() WHERE id=$3 RETURNING id,status,cash_status',
      [status,cashStatus,id]
    );
    await client.query('COMMIT');
    res.json({ order: updated.rows[0], stockRestored: status === 'cancelled' && order.status !== 'cancelled' });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Order update failed:', err.message);
    res.status(500).json({ error: 'Could not update the order. No partial inventory change was saved.' });
  } finally {
    if (client) client.release();
  }
});

const port = Number(process.env.PORT || 3000);
initDb().then(() => app.listen(port, () => console.log('JJME API listening on', port))).catch(err => {
  console.error('Database initialization failed:', err.message);
  process.exit(1);
});