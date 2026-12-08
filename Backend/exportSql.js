// Writes sql.txt (one labeled statement per dashboard query) from dashboardQueries.js.
// Usage: npm run export-sql
const fs = require('fs');
const path = require('path');
const { queries } = require('./dashboardQueries');

const sections = queries.map(q => {
  let sql = q.sql.trim();
  if (q.sample) {
    const values = [...q.sample];
    sql = sql.replace(/\?/g, () => values.shift());
  }
  const note = q.sample ? ' (example: month 3 of 2026; the website lets the user pick the month and year)' : '';
  return `-- Query ${q.number}: ${q.title}${note}\n${sql};`;
});

const out = path.join(__dirname, '..', 'sql.txt');
fs.writeFileSync(out, `${sections.join('\n\n')}\n`);
console.log(`Wrote ${out}`);
