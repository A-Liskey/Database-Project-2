// Application entry point. Set up db connection and API routes.
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const DBService = require('./dbService').DBService;
const db = DBService.getInstance();
const PORT = Number(process.env.PORT || 5050);

const app = express();
app.use(cors()); // In production, restrict origin to your Apache site's URL.
app.use(express.json({ limit: '20kb' }));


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

// functions to check if a user is an admin
function isAdmin(userId) {
  const [rows] = db.query('SELECT 1 FROM Admin WHERE user_id = ? LIMIT 1', [Number(userId)]);
  return rows.length > 0;
}
function requireAdmin(req, res, next) {
  try {
      if (!(isAdmin(req.user.id))) {
        return res.status(403).json({ error: 'Forbidden: admin access required.' });
      }
      return next();
    } catch (err) {
      console.error('Admin authorization error:', err.message);
      return res.status(500).json({ error: 'Unable to verify admin access.' });
    }
};

// Public endpoints for user registration and sign-in
// Check for endpoint availability
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// Register a user. The password is never stored in plain text.
app.post('/register', (request, response) => {
  console.log('Registering user:', request.body);
  db.registerClient(request.body)
    .then(result => {
      if (result.error) {
        response.status(400).json(result);
      } else {
        response.status(201).json(result);
      }
    })
    .catch(err => {
      console.error('Registration error:', err.message);
      response.status(500).json({ error: 'Unable to register user.' });
    });
});

// Sign in a user and return a JWT token for authentication
app.post('/signin', async (request, response) => {
  const { email, password } = request.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' ||
      !email.trim() || !password) {
    return response.status(400).json({ error: 'Email and password are required.' });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    return response.status(503).json({ error: 'Authentication is not configured.' });
  }

  try {
    const user = await db.authenticateUser(email.trim(), password);
    if (!user) {
      return response.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = jwt.sign({ userId: user.userId }, secret, {
      algorithm: 'HS256',
      expiresIn: '1h'
    });
    return response.json({ message: 'Sign-in successful.', token, userId: user.userId });
  } catch (err) {
    console.error('Sign-in error:', err.message);
    return response.status(500).json({ error: 'Unable to sign in.' });
  }
});

// Route admin actions through admin validation
app.use('/admin', require('./admin_actions')(db, requireAuth, requireAdmin));

// Route requests through request validation
app.use('/requests', require('./requests')(db, requireAuth));

// Connect to database and start the server
app.listen(PORT, () => console.log(`API listening on http://localhost:${PORT}`));
