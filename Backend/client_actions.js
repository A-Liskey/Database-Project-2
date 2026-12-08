// Client-facing API, mounted at /client. Every route requires a signed-in
// client and only ever returns that client's own records.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const workflow = require('./workflow');
const loaders = require('./loaders');
const { HttpError, wrap, id, oneOf } = require('./util');

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

module.exports = function clientRouter(db, requireAuth, requireClient) {
  const router = express.Router();
  router.use(requireAuth, requireClient);

  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({
      destination: UPLOAD_DIR,
      filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + IMAGE_TYPES[file.mimetype])
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: 5 },
    fileFilter: (_req, file, cb) =>
      cb(IMAGE_TYPES[file.mimetype] ? null : new HttpError(400, 'Photos must be JPEG, PNG, WebP or GIF images.'),
        Boolean(IMAGE_TYPES[file.mimetype]))
  });

  const clientId = req => req.user.id;
  const found = (value, what) => {
    if (!value) throw new HttpError(404, `${what} not found.`);
    return value;
  };

  // ----- Profile ------------------------------------------------------------

  router.get('/profile', wrap(async (req, res) => {
    res.json({ data: found(await db.getClientProfile(clientId(req)), 'Client') });
  }));

  // Update address, phone number and/or credit card.
  router.put('/profile', wrap(async (req, res) => {
    res.json({ message: 'Profile updated.', data: await db.updateClientProfile(clientId(req), req.body || {}) });
  }));

  // ----- Flooring project requests -----------------------------------------

  // Submit a request with all of its rooms/areas. Photos are uploaded separately.
  router.post('/projects', wrap(async (req, res) => {
    const projectId = await workflow.submitProject(db, clientId(req), req.body);
    res.status(201).json({
      message: 'Project request submitted.',
      data: await loaders.getProjectDetail(db, projectId, { clientId: clientId(req) })
    });
  }));

  router.get('/projects', wrap(async (req, res) => {
    const status = req.query.status
      ? oneOf(req.query.status, ['submitted', 'quoted', 'negotiating', 'accepted', 'rejected', 'canceled'], 'status')
      : undefined;
    res.json({ data: await loaders.listProjects(db, { clientId: clientId(req), status }) });
  }));

  // Project with rooms, photos, every quote version (client responses and counterproposals
  // are fields on each version) and its order.
  router.get('/projects/:id', wrap(async (req, res) => {
    const project = await loaders.getProjectDetail(db, id(req.params.id, 'id'), { clientId: clientId(req) });
    res.json({ data: found(project, 'Project') });
  }));

  // Multipart upload, field name "photos" (up to 5 photos per project in total).
  router.post('/projects/:id/photos', upload.array('photos', 5), wrap(async (req, res) => {
    const files = req.files || [];
    try {
      if (!files.length) throw new HttpError(400, 'Attach at least one image in the "photos" field.');
      await workflow.addPhotos(db, clientId(req), id(req.params.id, 'id'), files);
    } catch (err) {
      await Promise.all(files.map(f => fs.promises.unlink(f.path).catch(() => {})));
      throw err;
    }
    res.status(201).json({
      message: 'Photos uploaded.',
      data: (await loaders.getProjectDetail(db, Number(req.params.id), { clientId: clientId(req) })).photos
    });
  }));

  // Cancel the whole request while it is still being negotiated.
  router.post('/projects/:id/cancel', wrap(async (req, res) => {
    await workflow.cancelProject(db, clientId(req), id(req.params.id, 'id'), (req.body || {}).reason);
    res.json({ message: 'Project request canceled.' });
  }));

  // ----- Quotes and negotiation --------------------------------------------

  router.get('/projects/:id/quotes', wrap(async (req, res) => {
    const projectId = id(req.params.id, 'id');
    found(await loaders.getProjectDetail(db, projectId, { clientId: clientId(req) }), 'Project');
    res.json({ data: await loaders.listQuoteHistory(db, { clientId: clientId(req), projectId }) });
  }));

  router.get('/quotes/:id', wrap(async (req, res) => {
    const quote = await loaders.getQuote(db, id(req.params.id, 'id'), { clientId: clientId(req) });
    res.json({ data: found(quote, 'Quote') });
  }));

  // Accepting creates the installation order.
  router.post('/quotes/:id/accept', wrap(async (req, res) => {
    const orderId = await workflow.acceptQuote(db, clientId(req), id(req.params.id, 'id'), req.body);
    res.status(201).json({
      message: 'Quote accepted; installation order created.',
      data: await loaders.getOrderDetail(db, orderId, { clientId: clientId(req) })
    });
  }));

  router.post('/quotes/:id/reject', wrap(async (req, res) => {
    await workflow.rejectQuote(db, clientId(req), id(req.params.id, 'id'), (req.body || {}).reason);
    res.json({ message: 'Quote rejected.' });
  }));

  // Renegotiate: { message, proposed_budget?, preferred_start_date?, preferred_end_date? }.
  router.post('/quotes/:id/counter', wrap(async (req, res) => {
    await workflow.counterQuote(db, clientId(req), id(req.params.id, 'id'), req.body);
    res.status(201).json({ message: 'Counterproposal sent.' });
  }));

  // Full history of every quote version across all of the client's projects.
  router.get('/history/quotes', wrap(async (req, res) => {
    res.json({ data: await loaders.listQuoteHistory(db, { clientId: clientId(req) }) });
  }));

  // ----- Orders --------------------------------------------------------------

  router.get('/orders', wrap(async (req, res) => {
    res.json({ data: await loaders.listOrders(db, { clientId: clientId(req) }) });
  }));

  router.get('/orders/:id', wrap(async (req, res) => {
    const order = await loaders.getOrderDetail(db, id(req.params.id, 'id'), { clientId: clientId(req) });
    res.json({ data: found(order, 'Order') });
  }));

  // ----- Bills ---------------------------------------------------------------

  router.get('/bills', wrap(async (req, res) => {
    const status = req.query.status ? oneOf(req.query.status, ['open', 'disputed', 'paid'], 'status') : undefined;
    res.json({ data: await loaders.listBills(db, { clientId: clientId(req), status }) });
  }));

  // Bill with every version (and its line items and any dispute), plus payments.
  router.get('/bills/:id', wrap(async (req, res) => {
    const bill = await loaders.getBillDetail(db, id(req.params.id, 'id'), { clientId: clientId(req) });
    res.json({ data: found(bill, 'Bill') });
  }));

  router.post('/bills/:id/pay', wrap(async (req, res) => {
    const billId = id(req.params.id, 'id');
    await workflow.payBill(db, clientId(req), billId, req.body);
    res.json({
      message: 'Payment successful.',
      data: await loaders.getBillDetail(db, billId, { clientId: clientId(req) })
    });
  }));

  router.post('/bills/:id/dispute', wrap(async (req, res) => {
    const billId = id(req.params.id, 'id');
    await workflow.disputeBill(db, clientId(req), billId, (req.body || {}).note);
    res.status(201).json({
      message: 'Dispute submitted.',
      data: await loaders.getBillDetail(db, billId, { clientId: clientId(req) })
    });
  }));

  router.get('/history/bills', wrap(async (req, res) => {
    res.json({ data: await loaders.listBillHistory(db, { clientId: clientId(req) }) });
  }));

  return router;
};
