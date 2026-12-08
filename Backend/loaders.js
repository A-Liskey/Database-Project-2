// Read-side loaders shared by the client and admin routers. Passing clientId
// restricts results to that client's own records (returns null / [] otherwise).
const { placeholders } = require('./util');

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

// ----- Quotes / projects ---------------------------------------------------

async function loadQuotes(db, where, params) {
  const quotes = await db.run(
    `SELECT q.*, p.client_id, p.service_address, p.status AS project_status
     FROM Quote q JOIN ProjectRequest p ON p.project_id = q.project_id
     WHERE ${where} ORDER BY q.project_id, q.version_no`,
    params
  );
  if (!quotes.length) return [];
  const ids = quotes.map(q => q.quote_id);
  const items = await db.run(
    `SELECT qi.*, r.name AS room_name, pc.name AS product_name
     FROM QuoteItem qi
     LEFT JOIN Room r ON r.room_id = qi.room_id
     LEFT JOIN ProductCatalog pc ON pc.material_id = qi.material_id
     WHERE qi.quote_id IN (${placeholders(ids)}) ORDER BY qi.quote_item_id`,
    ids
  );
  const byQuote = groupBy(items, 'quote_id');
  return quotes.map(q => ({ ...q, items: byQuote.get(q.quote_id) || [] }));
}

async function getQuote(db, quoteId, { clientId } = {}) {
  const [quote] = await loadQuotes(
    db,
    `q.quote_id = ?${clientId ? ' AND p.client_id = ?' : ''}`,
    clientId ? [quoteId, clientId] : [quoteId]
  );
  return quote || null;
}

// Every quote version (with line items) for a project or client.
function listQuoteHistory(db, { clientId, projectId } = {}) {
  const where = ['1 = 1'];
  const params = [];
  if (clientId) { where.push('p.client_id = ?'); params.push(clientId); }
  if (projectId) { where.push('q.project_id = ?'); params.push(projectId); }
  return loadQuotes(db, where.join(' AND '), params);
}

async function listProjects(db, { clientId, status } = {}) {
  const where = ['1 = 1'];
  const params = [];
  if (clientId) { where.push('p.client_id = ?'); params.push(clientId); }
  if (status) { where.push('p.status = ?'); params.push(status); }
  return db.run(
    `SELECT p.*, u.fname, u.lname, u.email,
            (SELECT COUNT(*) FROM Room r WHERE r.project_id = p.project_id) AS room_count,
            (SELECT COUNT(*) FROM Quote q WHERE q.project_id = p.project_id) AS quote_count
     FROM ProjectRequest p JOIN Users u ON u.user_id = p.client_id
     WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC, p.project_id DESC`,
    params
  );
}

async function getProjectDetail(db, projectId, { clientId } = {}) {
  const rows = await db.run(
    `SELECT p.*, u.fname, u.lname, u.email, c.phone_number
     FROM ProjectRequest p
     JOIN Client c ON c.user_id = p.client_id
     JOIN Users u ON u.user_id = c.user_id
     WHERE p.project_id = ?${clientId ? ' AND p.client_id = ?' : ''}`,
    clientId ? [projectId, clientId] : [projectId]
  );
  if (!rows.length) return null;
  const project = rows[0];

  const [rooms, photos, negotiation, quotes, orders] = await Promise.all([
    db.run(
      `SELECT r.*, pc.name AS product_name, pc.type AS product_type,
              pc.unit_price AS product_unit_price, pc.pricing_unit AS product_pricing_unit
       FROM Room r JOIN ProductCatalog pc ON pc.material_id = r.material_id
       WHERE r.project_id = ? ORDER BY r.room_id`,
      [projectId]
    ),
    db.run(
      'SELECT photo_id, name, mime_type, uploaded_at FROM Photo WHERE project_id = ? ORDER BY photo_id',
      [projectId]
    ),
    db.run(
      `SELECT n.*, u.fname, u.lname FROM Negotiation n
       JOIN Users u ON u.user_id = n.author_user_id
       WHERE n.project_id = ? ORDER BY n.negotiation_id`,
      [projectId]
    ),
    loadQuotes(db, 'q.project_id = ?', [projectId]),
    db.run(
      'SELECT installation_order_id, status FROM InstallationOrder WHERE project_id = ?',
      [projectId]
    )
  ]);

  return {
    ...project,
    rooms,
    photos: photos.map(p => ({ ...p, url: `/photos/${p.photo_id}` })),
    negotiation,
    quotes,
    order: orders[0] || null
  };
}

// ----- Orders --------------------------------------------------------------

async function listOrders(db, { clientId, status } = {}) {
  const where = ['1 = 1'];
  const params = [];
  if (clientId) { where.push('o.client_id = ?'); params.push(clientId); }
  if (status) { where.push('o.status = ?'); params.push(status); }
  return db.run(
    `SELECT o.*, u.fname, u.lname, b.bill_id,
            (SELECT COALESCE(SUM(oi.area_sqft), 0) FROM OrderItem oi
             WHERE oi.installation_order_id = o.installation_order_id) AS total_area
     FROM InstallationOrder o
     JOIN Users u ON u.user_id = o.client_id
     LEFT JOIN Bill b ON b.installation_order_id = o.installation_order_id
     WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC, o.installation_order_id DESC`,
    params
  );
}

async function getOrderDetail(db, orderId, { clientId } = {}) {
  const rows = await db.run(
    `SELECT o.*, u.fname, u.lname, u.email, b.bill_id, b.status AS bill_status
     FROM InstallationOrder o
     JOIN Users u ON u.user_id = o.client_id
     LEFT JOIN Bill b ON b.installation_order_id = o.installation_order_id
     WHERE o.installation_order_id = ?${clientId ? ' AND o.client_id = ?' : ''}`,
    clientId ? [orderId, clientId] : [orderId]
  );
  if (!rows.length) return null;
  const items = await db.run(
    `SELECT oi.*, pc.name AS product_name, pc.type AS product_type
     FROM OrderItem oi JOIN ProductCatalog pc ON pc.material_id = oi.material_id
     WHERE oi.installation_order_id = ? ORDER BY oi.order_item_id`,
    [orderId]
  );
  const quote = await getQuote(db, rows[0].quote_id);
  return { ...rows[0], items, quote };
}

// ----- Bills ---------------------------------------------------------------

async function listBills(db, { clientId, status, orderId, billId } = {}) {
  const where = ['1 = 1'];
  const params = [];
  if (billId) { where.push('b.bill_id = ?'); params.push(billId); }
  if (clientId) { where.push('b.client_id = ?'); params.push(clientId); }
  if (status) { where.push('b.status = ?'); params.push(status); }
  if (orderId) { where.push('b.installation_order_id = ?'); params.push(orderId); }
  return db.run(
    `SELECT b.bill_id, b.installation_order_id, b.client_id, u.fname, u.lname,
            b.created_at, b.status, b.paid_at, b.current_version,
            bv.total_amount, bv.note,
            TIMESTAMPDIFF(DAY, b.created_at, COALESCE(b.paid_at, NOW())) AS days_outstanding
     FROM Bill b
     JOIN BillVersion bv ON bv.bill_id = b.bill_id AND bv.version_no = b.current_version
     JOIN Users u ON u.user_id = b.client_id
     WHERE ${where.join(' AND ')} ORDER BY b.created_at DESC, b.bill_id DESC`,
    params
  );
}

// Attach every version (with items), event and payment to each bill header.
async function loadBillsDetail(db, bills) {
  if (!bills.length) return [];
  const ids = bills.map(b => b.bill_id);
  const [versions, events, payments] = await Promise.all([
    db.run(
      `SELECT bv.*, u.fname AS author_fname, u.lname AS author_lname
       FROM BillVersion bv JOIN Users u ON u.user_id = bv.created_by
       WHERE bv.bill_id IN (${placeholders(ids)}) ORDER BY bv.bill_id, bv.version_no`,
      ids
    ),
    db.run(
      `SELECT e.*, u.fname, u.lname FROM BillEvent e
       JOIN Users u ON u.user_id = e.author_user_id
       WHERE e.bill_id IN (${placeholders(ids)}) ORDER BY e.bill_event_id`,
      ids
    ),
    db.run(
      `SELECT * FROM Payment WHERE bill_id IN (${placeholders(ids)}) ORDER BY payment_id`,
      ids
    )
  ]);
  const versionIds = versions.map(v => v.bill_version_id);
  const items = versionIds.length
    ? await db.run(
        `SELECT * FROM BillItem WHERE bill_version_id IN (${placeholders(versionIds)})
         ORDER BY bill_item_id`,
        versionIds
      )
    : [];
  const itemsByVersion = groupBy(items, 'bill_version_id');
  const versionsByBill = groupBy(
    versions.map(v => ({ ...v, items: itemsByVersion.get(v.bill_version_id) || [] })),
    'bill_id'
  );
  const eventsByBill = groupBy(events, 'bill_id');
  const paymentsByBill = groupBy(payments, 'bill_id');
  return bills.map(b => ({
    ...b,
    versions: versionsByBill.get(b.bill_id) || [],
    events: eventsByBill.get(b.bill_id) || [],
    payments: paymentsByBill.get(b.bill_id) || []
  }));
}

async function getBillDetail(db, billId, { clientId } = {}) {
  const bills = await listBills(db, { clientId, billId });
  if (!bills.length) return null;
  return (await loadBillsDetail(db, bills))[0];
}

async function listBillHistory(db, filters = {}) {
  return loadBillsDetail(db, await listBills(db, filters));
}

module.exports = {
  getQuote, listQuoteHistory, listProjects, getProjectDetail,
  listOrders, getOrderDetail,
  listBills, getBillDetail, listBillHistory
};
