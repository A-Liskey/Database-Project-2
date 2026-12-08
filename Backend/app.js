// Application entry point. Set up db connection and API routes.
require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const DBService = require('./dbService').DBService;
const { HttpError, wrap, id } = require('./util');
const db = DBService.getInstance();
const PORT = Number(process.env.PORT || 5050);

const app = express();
app.use(cors()); // In production, restrict origin to your Apache site's URL.
app.use(express.json({ limit: '100kb' }));


// function to handle user authentication and attach user info to the request object
function requireAuth(req, res, next) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    return res.status(503).json({ error: 'Authentication is not configured.' });
  }

  const authorization = req.get('authorization');
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return res.status(401).json({error: "Authentication failed."});
  }

  try {
    const payload = jwt.verify(authorization.slice(7), secret, {
      algorithms: ['HS256']
    });
    if (!payload || typeof payload !== 'object' ||
        !Number.isSafeInteger(Number(payload.userId)) ||
        Number(payload.userId) <= 0) {
      return res.status(401).json({error: "Authentication failed."});
    }

    req.user = { id: Number(payload.userId) };
    return next();
  } catch (err) {
    return res.status(401).json({error: "Authentication failed."});
  }
}

// Role checks (run after requireAuth).
const requireAdmin = wrap(async (req, res, next) => {
  if (!(await db.isAdmin(req.user.id))) {
    return res.status(403).json({ error: 'Forbidden: admin access required.' });
  }
  return next();
});

const requireClient = wrap(async (req, res, next) => {
  if (!(await db.isClient(req.user.id))) {
    return res.status(403).json({ error: 'Forbidden: client access required.' });
  }
  return next();
});

// Public endpoints for user registration and sign-in
// Check for endpoint availability
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// Register a client (name, address, phone, email, credit card, password).
// The password is never stored in plain text.
app.post('/register', wrap(async (request, response) => {
  response.status(201).json(await db.registerClient(request.body));
}));

// Sign in a user and return a JWT token for authentication.
// The response includes the role ("admin" for Anna, otherwise "client") so the
// frontend can pick the right dashboard.
app.post('/signin', wrap(async (request, response) => {
  const { email, password } = request.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' ||
      !email.trim() || !password) {
    return response.status(400).json({ error: 'Email and password are required.' });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    return response.status(503).json({ error: 'Authentication is not configured.' });
  }

  const user = await db.authenticateUser(email.trim(), password);
  if (!user) {
    return response.status(401).json({ error: 'Invalid email or password.' });
  }

  const token = jwt.sign({ userId: user.userId }, secret, {
    algorithm: 'HS256',
    expiresIn: '1h'
  });
  return response.json({
    message: 'Sign-in successful.', token, userId: user.userId, role: user.role
  });
}));

// Who am I? Useful for the frontend after a page reload.
app.get('/me', requireAuth, wrap(async (req, res) => {
  const rows = await db.run('SELECT user_id, email, fname, lname FROM Users WHERE user_id = ?', [req.user.id]);
  if (!rows.length) return res.status(401).json({ error: 'Authentication failed.' });
  const role = (await db.isAdmin(req.user.id)) ? 'admin' : 'client';
  return res.json({ data: { ...rows[0], role } });
}));

// Flooring catalog: public so prospective clients can browse before registering.
// Optional filters: ?type=hardwood&q=oak
app.get('/products', wrap(async (req, res) => {
  res.json({ data: await db.listProducts({ type: req.query.type, q: req.query.q }) });
}));

app.get('/products/:id', wrap(async (req, res) => {
  const product = await db.getProductById(id(req.params.id, 'id'));
  if (!product || !product.is_active) return res.status(404).json({ error: 'Product not found.' });
  return res.json({ data: product });
}));

// Project photos: only the owning client and admins may view them. The frontend
// should fetch this with the Authorization header (e.g. as a blob for <img>).
app.get('/photos/:id', requireAuth, wrap(async (req, res) => {
  const rows = await db.run(
    `SELECT ph.photo_location, ph.mime_type, p.client_id
     FROM Photo ph JOIN ProjectRequest p ON p.project_id = ph.project_id
     WHERE ph.photo_id = ?`,
    [id(req.params.id, 'id')]
  );
  const photo = rows[0];
  if (!photo || (photo.client_id !== req.user.id && !(await db.isAdmin(req.user.id)))) {
    throw new HttpError(404, 'Photo not found.');
  }
  res.type(photo.mime_type);
  res.set('X-Content-Type-Options', 'nosniff');
  return res.sendFile(path.join(__dirname, 'uploads', photo.photo_location));
}));

// Route admin actions (Anna Johnson) through admin validation
app.use('/admin', require('./admin_actions')(db, requireAuth, requireAdmin));

// Route client actions through client validation
app.use('/client', require('./client_actions')(db, requireAuth, requireClient));

app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));

// Central error handler: turns thrown errors into JSON responses.
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.name === 'MulterError') return res.status(400).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body is not valid JSON.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large.' });
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That record already exists.' });
  if (err.code === 'ER_NO_REFERENCED_ROW_2') {
    return res.status(400).json({ error: 'A referenced record does not exist.' });
  }
  if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    return res.status(400).json({ error: 'A value violates a database constraint.' });
  }
  console.error('Unhandled error:', err.message);
  return res.status(500).json({ error: 'Internal server error.' });
});

// Connect to database and start the server
db.seedAdmin().catch(err => console.error('Admin seeding failed:', err.message));
app.listen(PORT, () => console.log(`API listening on http://localhost:${PORT}`));
