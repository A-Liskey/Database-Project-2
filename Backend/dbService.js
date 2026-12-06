const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
dotenv.config();
let instance = null;

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT),
  multipleStatements: true,
  waitForConnections: true
});

const databaseName = process.env.DATABASE || 'dbprj2';
const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

const initialized = (async () => {
  const connection = await pool.getConnection();
  try {
    // Set up schema
    await connection.query(schemaSql);
    console.log(`Connected to the database ${databaseName}.`);
  } finally {
    connection.release();
  }
})();


class DBService {
  static getInstance() {
    if (!instance) instance = new DBService();
    return instance;
  }

  async query(sql, params = []) {
    let connection;
    try {
      await initialized;
      connection = await pool.getConnection();
      await connection.query(`USE \`${databaseName.replace(/`/g, '``')}\``);
      const [rows] = await connection.execute(sql, params);
      return { status: 200, data: rows };
    } catch (err) {
      console.error('Database query error:', err.message);
      return { status: 500, error: err.message };
    } finally {
      if (connection) connection.release();
    }
  };

  async isAdmin(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
      return false;
    }
    const [rows] = await execute(
      'SELECT 1 FROM Admin WHERE user_id = ? LIMIT 1',
      [Number(userId)]
    );
    return rows.length > 0;
  }

  async authenticateUser(email, password) {
    const result = await this.query(
      'SELECT user_id, email, password FROM Users WHERE email = ? LIMIT 1',
      [email]
    );
    if (result.error) {
      throw new Error(result.error);
    }

    const user = result.data[0];
    if (!user || typeof user.password !== 'string' ||
        !(await bcrypt.compare(password, user.password))) {
      return null;
    }
    return { userId: Number(user.user_id), email: user.email };
  }

  async createProduct(product) {
    const fields = [
      'material_id', 'name', 'material', 'dimensions', 'color', 'description',
      'type', 'coverage_per_box', 'unit_price', 'pricing_unit', 'brand'
    ];
    const values = fields.map(field => product[field] === undefined ? null : product[field]);
    const placeholders = fields.map(() => '?').join(', ');
    const [result] = await execute(
      `INSERT INTO ProductCatalog (${fields.join(', ')}) VALUES (${placeholders})`,
      values
    );
    return this.getProductById(result.insertId || product.material_id);
  }

  async updateProduct(product) {
    const fields = [
      'name', 'material', 'dimensions', 'color', 'description', 'type',
      'coverage_per_box', 'unit_price', 'pricing_unit', 'brand'
    ].filter(field => Object.prototype.hasOwnProperty.call(product, field));
    const values = fields.map(field => product[field]);
    const [result] = await execute(
      `UPDATE ProductCatalog SET ${fields.map(field => `${field} = ?`).join(', ')} WHERE material_id = ?`,
      [...values, product.material_id]
    );
    if (result.affectedRows > 0) return true;
    return (await this.getProductById(product.material_id)) !== null;
  }

  async removeProduct(materialId) {
    const [result] = await execute(
      'DELETE FROM ProductCatalog WHERE material_id = ?',
      [materialId]
    );
    return result.affectedRows > 0;
  }

  async registerUser(email, fname, lname, password) {
    try {
        if (![email, password, fname, lname].every(v => typeof v === 'string' && v.trim())) {
          return { error: 'Email, password, first name, and last name are required.' };
        }
        if (email.trim().length > 255 || fname.trim().length > 255 || lname.trim().length > 255) {
          return { error: 'Email and names must be 255 characters or fewer.' };
        }
        if (password.length < 8 || password.length > 200) {
          return { error: 'Password must be between 8 and 200 characters.' };
        }
    
        const passwordHash = await bcrypt.hash(password, 12);
        const result = await this.query(
          `INSERT INTO Users (email, password, fname, lname)
           VALUES (?, ?, ?, ?)`,
          [email.trim(), passwordHash, fname.trim(), lname.trim()]
        );
        if (result.error) {
          return { error: 'Unable to register user.' };
        }
        return { message: 'Registration successful. You can now sign in.' };
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') return { error: 'That email is already registered.' };
        console.error('Registration error:', err.message);
        return { error: 'Unable to register user.' };
      }
  }

  async registerClient(input) {
    const { email, fname, lname, password, address, credit_card, phone_number } = input;
    const registration = await this.registerUser(email, fname, lname, password);
    if (registration.error) return registration;

    const userResult = await this.query(
      'SELECT user_id FROM Users WHERE email = ? LIMIT 1',
      [email.trim()]
    );
    if (userResult.error) {
      return { error: 'Unable to register client.' };
    }

    const user = userResult.data[0];
    if (!user) {
      return { error: 'Unable to register client.' };
    }

    const clientResult = await this.query(
      'INSERT INTO Client (user_id, address, credit_card, phone_number) VALUES (?, ?, ?, ?)',
      [user.user_id, address || null, credit_card || null, phone_number || null]
    );
    if (clientResult.error) {
      return { error: 'Unable to register client.' };
    }
    return { message: 'Client registration successful.' };
  }

  async addAdmin(userId) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) {
      return { error: 'A valid user ID is required.' };
    }
    try {
      await execute('INSERT INTO Admin (user_id) VALUES (?)', [Number(userId)]);
      return { message: 'Admin registration successful.' };
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return { error: 'That user is already an admin.' };
      console.error('Admin registration error:', err.message);
      return { error: 'Unable to register admin.' };
    }
  }
}

module.exports = { DBService };
