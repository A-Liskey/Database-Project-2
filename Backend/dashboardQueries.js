// The ten dashboard queries from Part 3. This module is the single source of
// truth: the admin API runs these statements and exportSql.js writes the same
// text to sql.txt (with `sample` values substituted for the ? placeholders).
const { num } = require('./util');

const queries = [
  {
    number: 1,
    path: 'best-customers',
    title: 'Best Customers',
    sql: `
SELECT u.user_id AS client_id,
       CONCAT(u.fname, ' ', u.lname) AS client_name,
       COUNT(DISTINCT o.installation_order_id) AS completed_projects,
       SUM(p.amount) AS total_paid
FROM Bill b
JOIN InstallationOrder o ON o.installation_order_id = b.installation_order_id
JOIN Payment p ON p.bill_id = b.bill_id
JOIN Users u ON u.user_id = b.client_id
WHERE o.status = 'completed' AND b.status = 'paid'
GROUP BY u.user_id, u.fname, u.lname
ORDER BY total_paid DESC, client_name`
  },
  {
    number: 2,
    path: 'window-shoppers',
    title: 'Window Shoppers',
    sql: `
SELECT u.user_id AS client_id,
       CONCAT(u.fname, ' ', u.lname) AS client_name,
       u.email,
       COUNT(pr.project_id) AS request_count
FROM Client c
JOIN Users u ON u.user_id = c.user_id
JOIN ProjectRequest pr ON pr.client_id = c.user_id
WHERE NOT EXISTS (
  SELECT 1
  FROM Quote q
  JOIN ProjectRequest pr2 ON pr2.project_id = q.project_id
  WHERE pr2.client_id = c.user_id AND q.status = 'accepted'
)
GROUP BY u.user_id, u.fname, u.lname, u.email
HAVING COUNT(pr.project_id) >= 3
ORDER BY request_count DESC, client_name`
  },
  {
    number: 3,
    path: 'monthly-sales',
    title: "This Month's Flooring Sales",
    sql: `
SELECT CONCAT(u.fname, ' ', u.lname) AS client_name,
       pr.project_id,
       pr.service_address,
       q.quote_id,
       q.version_no,
       q.responded_at AS accepted_date,
       q.total_price AS quoted_amount,
       o.scheduled_start_date AS scheduled_installation_date
FROM Quote q
JOIN ProjectRequest pr ON pr.project_id = q.project_id
JOIN Users u ON u.user_id = pr.client_id
LEFT JOIN InstallationOrder o ON o.quote_id = q.quote_id
WHERE q.status = 'accepted'
  AND YEAR(q.responded_at) = ? AND MONTH(q.responded_at) = ?
ORDER BY q.responded_at`,
    sample: [2026, 3],
    // Accepts ?year=2026&month=3 (defaults to the current month).
    params(query) {
      const now = new Date();
      const year = num(query.year, 'year', { integer: true, min: 2000, max: 2100 }) ?? now.getFullYear();
      const month = num(query.month, 'month', { integer: true, min: 1, max: 12 }) ?? now.getMonth() + 1;
      return [year, month];
    }
  },
  {
    number: 4,
    path: 'inactive-clients',
    title: 'Registered but Inactive Clients',
    sql: `
SELECT u.user_id AS client_id,
       CONCAT(u.fname, ' ', u.lname) AS client_name,
       u.email,
       c.registered_at
FROM Client c
JOIN Users u ON u.user_id = c.user_id
WHERE NOT EXISTS (SELECT 1 FROM ProjectRequest pr WHERE pr.client_id = c.user_id)
ORDER BY c.registered_at`
  },
  {
    number: 5,
    path: 'largest-projects',
    title: 'Largest Flooring Project',
    sql: `
WITH order_area AS (
  SELECT o.installation_order_id, o.project_id, o.client_id, o.completion_date, o.agreed_price,
         SUM(oi.area_sqft) AS total_sqft
  FROM InstallationOrder o
  JOIN OrderItem oi ON oi.installation_order_id = o.installation_order_id
  WHERE o.status = 'completed'
  GROUP BY o.installation_order_id, o.project_id, o.client_id, o.completion_date, o.agreed_price
)
SELECT CONCAT(u.fname, ' ', u.lname) AS client_name,
       a.project_id,
       a.installation_order_id AS order_id,
       a.total_sqft,
       a.completion_date,
       a.agreed_price,
       bv.total_amount AS final_billed_amount
FROM order_area a
JOIN Users u ON u.user_id = a.client_id
LEFT JOIN Bill b ON b.installation_order_id = a.installation_order_id
LEFT JOIN BillVersion bv ON bv.bill_id = b.bill_id AND bv.version_no = b.current_version
WHERE a.total_sqft = (SELECT MAX(total_sqft) FROM order_area)
ORDER BY a.installation_order_id`
  },
  {
    number: 6,
    path: 'popular-materials',
    title: 'Most Popular Flooring Materials',
    sql: `
SELECT pc.material_id,
       pc.name,
       pc.type,
       pc.brand,
       COALESCE(SUM(CASE WHEN o.status = 'completed' THEN oi.area_sqft END), 0) AS installed_sqft
FROM ProductCatalog pc
LEFT JOIN OrderItem oi ON oi.material_id = pc.material_id
LEFT JOIN InstallationOrder o ON o.installation_order_id = oi.installation_order_id
GROUP BY pc.material_id, pc.name, pc.type, pc.brand
ORDER BY installed_sqft DESC, pc.name`
  },
  {
    number: 7,
    path: 'material-cost-analysis',
    title: 'Material Cost Analysis',
    sql: `
SELECT CONCAT(u.fname, ' ', u.lname) AS client_name,
       o.project_id,
       o.installation_order_id AS order_id,
       pc.name AS product,
       SUM(oi.expected_quantity) AS estimated_quantity,
       SUM(oi.actual_quantity) AS actual_quantity,
       ROUND((SUM(oi.actual_quantity) - SUM(oi.expected_quantity)) * 100
             / SUM(oi.expected_quantity), 2) AS percent_difference,
       ROUND(SUM((oi.actual_quantity - oi.expected_quantity) * oi.unit_price), 2)
         AS additional_material_cost
FROM InstallationOrder o
JOIN OrderItem oi ON oi.installation_order_id = o.installation_order_id
JOIN ProductCatalog pc ON pc.material_id = oi.material_id
JOIN Users u ON u.user_id = o.client_id
WHERE o.status = 'completed' AND oi.actual_quantity IS NOT NULL
GROUP BY o.installation_order_id, o.project_id, u.user_id, u.fname, u.lname, pc.material_id, pc.name
HAVING SUM(oi.expected_quantity) > 0
   AND SUM(oi.actual_quantity) * 100 >= SUM(oi.expected_quantity) * 110
ORDER BY percent_difference DESC`
  },
  {
    number: 8,
    path: 'overdue-bills',
    title: 'Overdue Bills',
    sql: `
SELECT CONCAT(u.fname, ' ', u.lname) AS client_name,
       b.bill_id AS bill_number,
       b.created_at AS bill_date,
       bv.total_amount AS amount_due,
       TIMESTAMPDIFF(DAY, b.created_at, NOW()) AS days_outstanding
FROM Bill b
JOIN BillVersion bv ON bv.bill_id = b.bill_id AND bv.version_no = b.current_version
JOIN Users u ON u.user_id = b.client_id
WHERE b.status <> 'paid'
  AND b.created_at < NOW() - INTERVAL 7 DAY
ORDER BY days_outstanding DESC, b.bill_id`
  },
  {
    number: 9,
    path: 'problem-customers',
    title: 'Problem Customers',
    // A bill becomes overdue 7 days after it is generated. It counts as overdue
    // if it is still unpaid past that point, or was paid after it. The client
    // qualifies if they have 2+ overdue bills and none was paid within 7 days
    // of becoming overdue (i.e. within 14 days of generation).
    sql: `
SELECT CONCAT(u.fname, ' ', u.lname) AS client_name,
       u.email,
       COUNT(*) AS overdue_bills,
       SUM(b.status <> 'paid') AS still_unpaid
FROM Bill b
JOIN Users u ON u.user_id = b.client_id
WHERE (b.status <> 'paid' AND b.created_at < NOW() - INTERVAL 7 DAY)
   OR (b.status = 'paid' AND b.paid_at > b.created_at + INTERVAL 7 DAY)
GROUP BY u.user_id, u.fname, u.lname, u.email
HAVING COUNT(*) >= 2
   AND SUM(b.status = 'paid' AND b.paid_at <= b.created_at + INTERVAL 14 DAY) = 0
ORDER BY overdue_bills DESC, client_name`
  },
  {
    number: 10,
    path: 'excellent-customers',
    title: 'Excellent Customers',
    // Every bill must have been paid within 24 hours of generation (an unpaid
    // bill older than 24 hours disqualifies), and at least one bill is paid.
    sql: `
SELECT CONCAT(u.fname, ' ', u.lname) AS client_name,
       COUNT(*) AS number_of_bills,
       SUM(CASE WHEN b.status = 'paid' THEN p.amount ELSE 0 END) AS total_paid,
       ROUND(AVG(TIMESTAMPDIFF(MINUTE, b.created_at, b.paid_at)), 1) AS avg_payment_minutes
FROM Bill b
JOIN Users u ON u.user_id = b.client_id
LEFT JOIN Payment p ON p.bill_id = b.bill_id
GROUP BY u.user_id, u.fname, u.lname
HAVING SUM(b.status = 'paid') >= 1
   AND SUM(b.status = 'paid' AND b.paid_at > b.created_at + INTERVAL 1 DAY) = 0
   AND SUM(b.status <> 'paid' AND NOW() > b.created_at + INTERVAL 1 DAY) = 0
ORDER BY total_paid DESC, client_name`
  }
];

module.exports = { queries };
