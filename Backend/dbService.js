const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { HttpError, str, num, bool } = require('./util');
dotenv.config();
let instance = null;

const databaseName = process.env.DATABASE || 'dbprj2';
const quoteIdent = name => `\`${name.replace(/`/g, '``')}\``;

// schema.sql carries CREATE DATABASE / USE for manual setup; the service picks
// the database from DATABASE instead, so those two statements are dropped here.
const schemaSql = fs
  .readFileSync(path.join(__dirname, 'schema.sql'), 'utf8')
  .replace(/^\s*(CREATE DATABASE|USE)\b[^;]*;\s*$/gim, '');

const connectionConfig = {
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT)
};

// Create the database/tables once, then hand out a pool bound to the database.
const poolReady = (async () => {
  const connection = await mysql.createConnection({ ...connectionConfig, multipleStatements: true });
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS ${quoteIdent(databaseName)}`);
    await connection.query(`USE ${quoteIdent(databaseName)}`);
    await connection.query(schemaSql);
  } finally {
    await connection.end();
  }
  console.log(`Connected to the database ${databaseName}.`);
  return mysql.createPool({
    ...connectionConfig,
    database: databaseName,
    waitForConnections: true,
    connectionLimit: 10,
    dateStrings: true,     // DATE/DATETIME come back as strings (no timezone shifts)
    decimalNumbers: true   // DECIMAL/SUM come back as numbers, not strings
  });
})();
poolReady.catch(err => console.error('Database initialization failed:', err.message));

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class DBService {
  static getInstance() {
    if (!instance) instance = new DBService();
    return instance;
  }

  // Run one statement and return its rows (or the ResultSetHeader for writes).
  async run(sql, params = []) {
    const pool = await poolReady;
    const [rows] = await pool.execute(sql, params);
    return rows;
  }

  // Run fn(tx) inside a transaction. tx.run has the same shape as db.run.
  async transaction(fn) {
    const pool = await poolReady;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const tx = { run: async (sql, params = []) => (await connection.execute(sql, params))[0] };
      const result = await fn(tx);
      await connection.commit();
      return result;
    } catch (err) {
      await connection.rollback().catch(() => {});
      throw err;
    } finally {
      connection.release();
    }
  }

  async isAdmin(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return false;
    const rows = await this.run('SELECT 1 FROM Admin WHERE user_id = ? LIMIT 1', [Number(userId)]);
    return rows.length > 0;
  }

  async isClient(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return false;
    const rows = await this.run('SELECT 1 FROM Client WHERE user_id = ? LIMIT 1', [Number(userId)]);
    return rows.length > 0;
  }

  async authenticateUser(email, password) {
    const rows = await this.run(
      'SELECT user_id, email, password FROM Users WHERE email = ? LIMIT 1',
      [email]
    );
    const user = rows[0];
    if (!user || typeof user.password !== 'string' ||
        !(await bcrypt.compare(password, user.password))) {
      return null;
    }
    const role = (await this.isAdmin(user.user_id)) ? 'admin' : 'client';
    return { userId: Number(user.user_id), email: user.email, role };
  }

  // ----- Accounts ---------------------------------------------------------

  async registerClient(input) {
    const body = input || {};
    const email = str(body.email, 'Email', { required: true });
    const fname = str(body.fname, 'First name', { required: true });
    const lname = str(body.lname, 'Last name', { required: true });
    const address = str(body.address, 'Address', { required: true });
    const phone = str(body.phone_number, 'Phone number', { required: true, max: 20 });
    const card = this.parseCard(body.credit_card);
    const password = body.password;
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (!/^[0-9+()\-.\s]{7,20}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
      throw new HttpError(400, 'Password must be between 8 and 200 characters.');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    try {
      const userId = await this.transaction(async tx => {
        const user = await tx.run(
          'INSERT INTO Users (email, password, fname, lname) VALUES (?, ?, ?, ?)',
          [email, passwordHash, fname, lname]
        );
        await tx.run(
          'INSERT INTO Client (user_id, address, credit_card, phone_number) VALUES (?, ?, ?, ?)',
          [user.insertId, address, card, phone]
        );
        return user.insertId;
      });
      return { message: 'Client registration successful.', client_id: userId };
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That email is already registered.');
      throw err;
    }
  }

  parseCard(value) {
    const card = str(value, 'Credit card', { required: true, max: 30 }).replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(card)) throw new HttpError(400, 'Credit card must be 13 to 19 digits.');
    return card;
  }

  // Never returns the full card number.
  async getClientProfile(clientId) {
    const rows = await this.run(
      `SELECT u.user_id AS client_id, u.email, u.fname, u.lname, c.address, c.phone_number,
              RIGHT(c.credit_card, 4) AS card_last4, c.registered_at
       FROM Client c JOIN Users u ON u.user_id = c.user_id WHERE c.user_id = ?`,
      [clientId]
    );
    return rows[0] || null;
  }

  async updateClientProfile(clientId, body) {
    const updates = [];
    const values = [];
    if (body.address !== undefined) {
      updates.push('address = ?');
      values.push(str(body.address, 'Address', { required: true }));
    }
    if (body.phone_number !== undefined) {
      const phone = str(body.phone_number, 'Phone number', { required: true, max: 20 });
      if (!/^[0-9+()\-.\s]{7,20}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number.');
      updates.push('phone_number = ?');
      values.push(phone);
    }
    if (body.credit_card !== undefined) {
      updates.push('credit_card = ?');
      values.push(this.parseCard(body.credit_card));
    }
    if (!updates.length) throw new HttpError(400, 'Nothing to update.');
    await this.run(`UPDATE Client SET ${updates.join(', ')} WHERE user_id = ?`, [...values, clientId]);
    return this.getClientProfile(clientId);
  }

  async addAdmin(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
      throw new HttpError(400, 'A valid user ID is required.');
    }
    const users = await this.run('SELECT 1 FROM Users WHERE user_id = ?', [Number(userId)]);
    if (!users.length) throw new HttpError(404, 'User not found.');
    try {
      await this.run('INSERT INTO Admin (user_id) VALUES (?)', [Number(userId)]);
      return { message: 'Admin registration successful.' };
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That user is already an admin.');
      throw err;
    }
  }

  // Creates Anna's account from ADMIN_EMAIL / ADMIN_PASSWORD if it does not exist.
  async seedAdmin() {
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password) return;
    let rows = await this.run('SELECT user_id FROM Users WHERE email = ?', [email]);
    if (!rows.length) {
      const hash = await bcrypt.hash(password, 12);
      await this.run(
        'INSERT INTO Users (email, password, fname, lname) VALUES (?, ?, ?, ?)',
        [email, hash, process.env.ADMIN_FNAME || 'Anna', process.env.ADMIN_LNAME || 'Johnson']
      );
      rows = await this.run('SELECT user_id FROM Users WHERE email = ?', [email]);
      console.log(`Created admin account ${email}.`);
    }
    await this.run('INSERT IGNORE INTO Admin (user_id) VALUES (?)', [rows[0].user_id]);
  }

  // ----- Product catalog --------------------------------------------------

  parseProduct(input, { partial = false } = {}) {
    const body = input || {};
    const out = {};
    const has = key => body[key] !== undefined;
    const text = (key, label, opts = {}) => {
      if (!partial || has(key)) out[key] = str(body[key], label, { required: !partial && opts.required, max: opts.max });
    };
    text('name', 'Product name', { required: true });
    text('type', 'Flooring category', { required: true });
    text('brand', 'Brand');
    text('material', 'Material');
    text('color', 'Color');
    text('dimensions', 'Dimensions');
    text('description', 'Description', { max: 5000 });
    if (partial && has('name') && out.name === null) throw new HttpError(400, 'Product name cannot be empty.');
    if (partial && has('type') && out.type === null) throw new HttpError(400, 'Flooring category cannot be empty.');
    if (!partial || has('unit_price')) {
      out.unit_price = num(body.unit_price, 'Unit price', { required: true, min: 0 });
    }
    if (!partial || has('coverage_per_box')) {
      out.coverage_per_box = num(body.coverage_per_box, 'Coverage per box', { min: 0.01 });
    }
    if (!partial || has('pricing_unit')) {
      out.pricing_unit = str(body.pricing_unit, 'Pricing unit', { max: 50 }) || 'sq ft';
    }
    if (has('is_active')) out.is_active = bool(body.is_active, 'is_active') ? 1 : 0;
    return out;
  }

  async listProducts({ includeInactive = false, type, q } = {}) {
    const where = [];
    const params = [];
    if (!includeInactive) where.push('is_active = TRUE');
    if (type) { where.push('type = ?'); params.push(type); }
    if (q) {
      where.push('(name LIKE ? OR brand LIKE ? OR material LIKE ? OR color LIKE ?)');
      params.push(...Array(4).fill(`%${q}%`));
    }
    return this.run(
      `SELECT * FROM ProductCatalog ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY type, name`,
      params
    );
  }

  async getProductById(materialId) {
    const rows = await this.run('SELECT * FROM ProductCatalog WHERE material_id = ?', [materialId]);
    return rows[0] || null;
  }

  async createProduct(input) {
    const product = this.parseProduct(input);
    const fields = Object.keys(product);
    try {
      const result = await this.run(
        `INSERT INTO ProductCatalog (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`,
        fields.map(f => product[f])
      );
      return this.getProductById(result.insertId);
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'A product with that name already exists.');
      throw err;
    }
  }

  async updateProduct(materialId, input) {
    const product = this.parseProduct(input, { partial: true });
    const fields = Object.keys(product);
    if (!fields.length) throw new HttpError(400, 'Nothing to update.');
    try {
      await this.run(
        `UPDATE ProductCatalog SET ${fields.map(f => `${f} = ?`).join(', ')} WHERE material_id = ?`,
        [...fields.map(f => product[f]), materialId]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'A product with that name already exists.');
      throw err;
    }
    const updated = await this.getProductById(materialId);
    if (!updated) throw new HttpError(404, 'Product not found.');
    return updated;
  }

  // Products referenced by rooms/quotes/orders cannot be deleted, so removal deactivates.
  async removeProduct(materialId) {
    const result = await this.run(
      'UPDATE ProductCatalog SET is_active = 0 WHERE material_id = ?',
      [materialId]
    );
    return result.affectedRows > 0;
  }
}

module.exports = { DBService };
