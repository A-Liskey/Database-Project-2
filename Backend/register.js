
// Register a user. The password is never stored in plain text.
app.post('/api/register', async (req, res) => {
  try {
    const { username, password, firstname, lastname, salary, age } = req.body || {};
    if (![username, password, firstname, lastname].every(v => typeof v === 'string' && v.trim())) {
      return res.status(400).json({ error: 'Username, password, first name, and last name are required.' });
    }
    if (username.trim().length > 50 || firstname.trim().length > 50 || lastname.trim().length > 50) {
      return res.status(400).json({ error: 'Username and names must be 50 characters or fewer.' });
    }
    if (password.length < 8 || password.length > 200) {
      return res.status(400).json({ error: 'Password must be between 8 and 200 characters.' });
    }
    const parsedAge = age === '' || age == null ? null : Number(age);
    const parsedSalary = salary === '' || salary == null ? null : Number(salary);
    if (parsedAge !== null && (!Number.isInteger(parsedAge) || parsedAge < 0 || parsedAge > 130)) {
      return res.status(400).json({ error: 'Enter a valid age.' });
    }
    if (parsedSalary !== null && (!Number.isFinite(parsedSalary) || parsedSalary < 0)) {
      return res.status(400).json({ error: 'Enter a valid non-negative salary.' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await db.execute(
      `INSERT INTO Users (username, password, firstname, lastname, salary, age, registerday)
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_DATE)`,
      [username.trim(), passwordHash, firstname.trim(), lastname.trim(),
       parsedSalary, parsedAge]
    );
    return res.status(201).json({ message: 'Registration successful. You can now sign in.' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That username is already registered.' });
    console.error('Registration error:', err.message);
    return res.status(500).json({ error: 'Unable to register user.' });
  }
});

// Sign in and update the most recent sign-in time.
app.post('/api/signin', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const [rows] = await db.execute(
      'SELECT username, password FROM Users WHERE username = ? LIMIT 1',
      [username.trim()]
    );
    if (!rows.length) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    if (!(await bcrypt.compare(password, rows[0].password))) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    await db.execute('UPDATE Users SET signintime = CURRENT_TIMESTAMP WHERE username = ?', [rows[0].username]);
    const token = makeToken(rows[0].username);
    return res.json({ message: 'Sign-in successful.', token, username: rows[0].username });
  } catch (err) {
    console.error('Sign-in error:', err.message);
    return res.status(500).json({ error: 'Unable to sign in.' });
  }
});