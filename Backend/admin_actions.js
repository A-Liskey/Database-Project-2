// Anna Johnson's API, mounted at /admin. Every route requires an admin account.
const express = require('express');
const workflow = require('./workflow');
const loaders = require('./loaders');
const { queries } = require('./dashboardQueries');
const { HttpError, wrap, id, oneOf, bool } = require('./util');

const PROJECT_STATUSES = ['submitted', 'quoted', 'negotiating', 'accepted', 'rejected', 'canceled'];
const ORDER_STATUSES = ['scheduled', 'in progress', 'completed', 'canceled'];
const BILL_STATUSES = ['open', 'disputed', 'paid'];

module.exports = function adminRouter(db, requireAuth, requireAdmin) {
  const router = express.Router();
  router.use(requireAuth, requireAdmin);

  const adminId = req => req.user.id;
  const found = (value, what) => {
    if (!value) throw new HttpError(404, `${what} not found.`);
    return value;
  };
  const optionalEnum = (value, allowed, field) => (value ? oneOf(value, allowed, field) : undefined);

  router.post('/addAdmin', wrap(async (req, res) => {
    res.json(await db.addAdmin(Number((req.body || {}).user_id)));
  }));

  // ----- Product catalog -----------------------------------------------------

  // Includes deactivated products when ?include_inactive=true.
  router.get('/products', wrap(async (req, res) => {
    console.log("Admin products query:", req.query);
    res.json({
      data: await db.listProducts({
        includeInactive: bool(req.query.include_inactive, 'include_inactive'),
        type: req.query.type,
        q: req.query.q
      })
    });
  }));

  const createProduct = wrap(async (req, res) => {
    res.status(201).json({ message: 'Product created.', data: await db.createProduct(req.body) });
  });
  router.post(['/products/add', '/products'], createProduct);

  // { material_id, ...fields to change }. Send is_active: true to restore a product.
  router.post('/products/update', wrap(async (req, res) => {
    const materialId = id((req.body || {}).material_id, 'material_id');
    res.json({ message: 'Product updated.', data: await db.updateProduct(materialId, req.body) });
  }));

  // Deactivates the product so existing quotes/orders keep their history.
  router.post('/products/remove', wrap(async (req, res) => {
    if (!(await db.removeProduct(id((req.body || {}).material_id, 'material_id')))) {
      throw new HttpError(404, 'Product not found.');
    }
    res.json({ message: 'Product removed from the catalog.' });
  }));

  // ----- Clients ---------------------------------------------------------------

  router.get('/clients', wrap(async (_req, res) => {
    res.json({
      data: await db.run(
        `SELECT u.user_id AS client_id, u.fname, u.lname, u.email, c.phone_number, c.address,
                c.registered_at,
                (SELECT COUNT(*) FROM ProjectRequest p WHERE p.client_id = c.user_id) AS request_count
         FROM Client c JOIN Users u ON u.user_id = c.user_id ORDER BY u.lname, u.fname`
      )
    });
  }));

  router.get('/clients/:id', wrap(async (req, res) => {
    const clientId = id(req.params.id, 'id');
    const profile = found(await db.getClientProfile(clientId), 'Client');
    const [projects, orders, bills] = await Promise.all([
      loaders.listProjects(db, { clientId }),
      loaders.listOrders(db, { clientId }),
      loaders.listBills(db, { clientId })
    ]);
    res.json({ data: { ...profile, projects, orders, bills } });
  }));

  // ----- Project requests, quotes and negotiation ---------------------------------

  router.get('/projects', wrap(async (req, res) => {
    const status = optionalEnum(req.query.status, PROJECT_STATUSES, 'status');
    res.json({ data: await loaders.listProjects(db, { status }) });
  }));

  router.get('/projects/:id', wrap(async (req, res) => {
    res.json({ data: found(await loaders.getProjectDetail(db, id(req.params.id, 'id')), 'Project') });
  }));

  // Material lines (one per room) priced from the catalog, to start a quote from.
  // Optional ?waste_percent=10.
  router.get('/projects/:id/quote-draft', wrap(async (req, res) => {
    res.json({ data: await workflow.draftQuote(db, id(req.params.id, 'id'), req.query.waste_percent) });
  }));

  // Reject the request with an explanation: { reason }.
  router.post('/projects/:id/reject', wrap(async (req, res) => {
    await workflow.rejectProject(db, adminId(req), id(req.params.id, 'id'), (req.body || {}).reason);
    res.json({ message: 'Project request rejected.' });
  }));

  // Create a quote, or a new version answering a counterproposal. Earlier
  // versions are kept (marked superseded). Body:
  // { proposed_start_date, proposed_end_date?, note?, default_waste_percent?,
  //   items: [{ item_type: 'material', room_id, waste_percent?, material_id?, unit_price? },
  //           { item_type: 'labor'|'removal'|'underlayment'|'trim'|'stairs'|'delivery'|'other'|'discount',
  //             description?, room_id?, amount | (quantity & unit_price) }] }
  router.post('/projects/:id/quotes', wrap(async (req, res) => {
    const quoteId = await workflow.createQuote(db, adminId(req), id(req.params.id, 'id'), req.body);
    res.status(201).json({ message: 'Quote created.', data: await loaders.getQuote(db, quoteId) });
  }));

  router.get('/projects/:id/quotes', wrap(async (req, res) => {
    res.json({ data: await loaders.listQuoteHistory(db, { projectId: id(req.params.id, 'id') }) });
  }));

  router.get('/quotes/:id', wrap(async (req, res) => {
    res.json({ data: found(await loaders.getQuote(db, id(req.params.id, 'id')), 'Quote') });
  }));

  // Every quote version across all clients; filter with ?client_id= and/or ?project_id=.
  router.get('/history/quotes', wrap(async (req, res) => {
    res.json({
      data: await loaders.listQuoteHistory(db, {
        clientId: req.query.client_id ? id(req.query.client_id, 'client_id') : undefined,
        projectId: req.query.project_id ? id(req.query.project_id, 'project_id') : undefined
      })
    });
  }));

  // ----- Orders and installation ----------------------------------------------------

  router.get('/orders', wrap(async (req, res) => {
    const status = optionalEnum(req.query.status, ORDER_STATUSES, 'status');
    res.json({ data: await loaders.listOrders(db, { status }) });
  }));

  router.get('/orders/:id', wrap(async (req, res) => {
    res.json({ data: found(await loaders.getOrderDetail(db, id(req.params.id, 'id')), 'Order') });
  }));

  // scheduled -> in progress. Optional { actual_install_date } (defaults to today).
  router.post('/orders/:id/start', wrap(async (req, res) => {
    const orderId = id(req.params.id, 'id');
    await workflow.startOrder(db, orderId, req.body);
    res.json({ message: 'Order started.', data: await loaders.getOrderDetail(db, orderId) });
  }));

  // Project completion. { completion_date?, actual_install_date?, completion_notes?,
  //   items: [{ order_item_id, actual_quantity }] } with every order item listed.
  router.post('/orders/:id/complete', wrap(async (req, res) => {
    const orderId = id(req.params.id, 'id');
    await workflow.completeOrder(db, orderId, req.body);
    res.json({ message: 'Order completed.', data: await loaders.getOrderDetail(db, orderId) });
  }));

  router.post('/orders/:id/cancel', wrap(async (req, res) => {
    const orderId = id(req.params.id, 'id');
    await workflow.cancelOrder(db, orderId, (req.body || {}).reason);
    res.json({ message: 'Order canceled.', data: await loaders.getOrderDetail(db, orderId) });
  }));

  // ----- Billing ------------------------------------------------------------------------

  // Generate the bill for a completed order. The accepted quote total is added
  // automatically; send adjustments as
  // { note?, items: [{ item_type: 'additional_material'|'subfloor_repair'|'additional_labor'|
  //   'upgrade'|'discount'|'credit'|'other', description, amount | (quantity & unit_price) }] }.
  router.post('/orders/:id/bill', wrap(async (req, res) => {
    const billId = await workflow.generateBill(db, adminId(req), id(req.params.id, 'id'), req.body);
    res.status(201).json({ message: 'Bill generated.', data: await loaders.getBillDetail(db, billId) });
  }));

  router.get('/bills', wrap(async (req, res) => {
    const status = optionalEnum(req.query.status, BILL_STATUSES, 'status');
    res.json({ data: await loaders.listBills(db, { status }) });
  }));

  router.get('/bills/:id', wrap(async (req, res) => {
    res.json({ data: found(await loaders.getBillDetail(db, id(req.params.id, 'id')), 'Bill') });
  }));

  // Revised bill: same body as generation (the full adjustment list) plus a required
  // note. Appends a new version; earlier versions are kept.
  router.post('/bills/:id/revise', wrap(async (req, res) => {
    const billId = id(req.params.id, 'id');
    const version = await workflow.reviseBill(db, adminId(req), billId, req.body);
    res.status(201).json({ message: `Bill revised (version ${version}).`, data: await loaders.getBillDetail(db, billId) });
  }));

  // Explain a charge without changing the amount: { message }. Appends a new bill
  // version (same line items, your explanation as its note) and reopens the bill.
  // Only valid while the bill is disputed.
  router.post('/bills/:id/respond', wrap(async (req, res) => {
    const billId = id(req.params.id, 'id');
    await workflow.respondToBill(db, adminId(req), billId, (req.body || {}).message);
    res.status(201).json({ message: 'Response recorded.', data: await loaders.getBillDetail(db, billId) });
  }));

  // Every bill version, with items and dispute/response log; filter with ?client_id=.
  router.get('/history/bills', wrap(async (req, res) => {
    res.json({
      data: await loaders.listBillHistory(db, {
        clientId: req.query.client_id ? id(req.query.client_id, 'client_id') : undefined
      })
    });
  }));

  // ----- Dashboard (Part 3) ----------------------------------------------------------------

  router.get('/reports', (_req, res) => {
    res.json({
      data: queries.map(q => ({
        number: q.number, title: q.title, endpoint: `/admin/reports/${q.path}`,
        parameters: q.params ? ['year', 'month'] : []
      }))
    });
  });

  for (const q of queries) {
    router.get(`/reports/${q.path}`, wrap(async (req, res) => {
      const params = q.params ? q.params(req.query) : [];
      res.json({ query: q.number, title: q.title, data: await db.run(q.sql, params) });
    }));
  }

  return router;
};
