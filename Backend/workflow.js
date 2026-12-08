// State-changing business operations. Each one runs in a single transaction,
// locks the rows it depends on (SELECT ... FOR UPDATE) and appends to the
// Negotiation / BillEvent history instead of overwriting earlier versions.
const {
  HttpError, round2, str, num, id, bool, date, today, oneOf, array, demoTimestamp
} = require('./util');

const OPEN_PROJECT = ['submitted', 'quoted', 'negotiating'];
const QUOTE_ITEM_TYPES = ['material', 'removal', 'labor', 'underlayment', 'trim', 'stairs',
  'delivery', 'other', 'discount'];
// How quote line items roll up into the three required quote totals.
const MATERIAL_COST_TYPES = ['material', 'underlayment'];
const LABOR_COST_TYPES = ['removal', 'labor', 'trim', 'stairs'];
const BILL_ADJUSTMENT_TYPES = ['additional_material', 'subfloor_repair', 'additional_labor',
  'upgrade', 'discount', 'credit', 'other'];
const NEGATIVE_BILL_TYPES = ['discount', 'credit'];

const notFound = what => new HttpError(404, `${what} not found.`);

// ----- Project requests ------------------------------------------------------

async function submitProject(db, clientId, body) {
  const input = body || {};
  const startDate = date(input.preferred_start_date, 'preferred_start_date', { required: true });
  const endDate = date(input.preferred_end_date, 'preferred_end_date');
  if (endDate && endDate < startDate) {
    throw new HttpError(400, 'preferred_end_date cannot be before preferred_start_date.');
  }
  const budget = num(input.budget, 'budget', { min: 0 });
  const notes = str(input.notes, 'notes', { max: 5000 });
  const roomInputs = array(input.rooms, 'rooms', { min: 1, max: 50 });

  const rooms = roomInputs.map((r, i) => {
    const label = `rooms[${i}]`;
    const room = r || {};
    const length = num(room.length, `${label}.length`, { min: 0.01 });
    const width = num(room.width, `${label}.width`, { min: 0.01 });
    let area = num(room.area_sqft, `${label}.area_sqft`, { min: 0.01 });
    if (length !== null && width !== null) area = round2(length * width);
    if (area === null) {
      throw new HttpError(400, `${label}: provide length and width, or area_sqft.`);
    }
    return {
      name: str(room.name, `${label}.name`, { required: true }),
      length, width, area,
      material_id: id(room.material_id, `${label}.material_id`),
      current_floor: str(room.current_floor, `${label}.current_floor`),
      removal_required: bool(room.removal_required, `${label}.removal_required`) ? 1 : 0,
      installation_preference: str(room.installation_preference, `${label}.installation_preference`)
    };
  });

  return db.transaction(async tx => {
    const [client] = await tx.run('SELECT address FROM Client WHERE user_id = ?', [clientId]);
    if (!client) throw notFound('Client');
    const serviceAddress = str(input.service_address, 'service_address') || client.address;

    const materialIds = [...new Set(rooms.map(r => r.material_id))];
    const found = await tx.run(
      `SELECT material_id FROM ProductCatalog
       WHERE is_active = TRUE AND material_id IN (${materialIds.map(() => '?').join(', ')})`,
      materialIds
    );
    const foundIds = new Set(found.map(p => p.material_id));
    const missing = materialIds.filter(m => !foundIds.has(m));
    if (missing.length) {
      throw new HttpError(400, `Unknown or inactive flooring product id(s): ${missing.join(', ')}.`);
    }

    const totalArea = round2(rooms.reduce((sum, r) => sum + r.area, 0));
    const project = await tx.run(
      `INSERT INTO ProjectRequest
         (client_id, service_address, preferred_start_date, preferred_end_date, budget, notes, total_area)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [clientId, serviceAddress, startDate, endDate, budget, notes, totalArea]
    );
    for (const r of rooms) {
      await tx.run(
        `INSERT INTO Room (project_id, name, length, width, area_sqft, material_id, current_floor,
                           removal_required, installation_preference)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [project.insertId, r.name, r.length, r.width, r.area, r.material_id, r.current_floor,
         r.removal_required, r.installation_preference]
      );
    }
    await tx.run(
      `INSERT INTO Negotiation (project_id, author_user_id, author_role, event_type, message,
                                proposed_budget, preferred_start_date, preferred_end_date)
       VALUES (?, ?, 'client', 'request', ?, ?, ?, ?)`,
      [project.insertId, clientId, notes, budget, startDate, endDate]
    );
    return project.insertId;
  });
}

async function addPhotos(db, clientId, projectId, files) {
  return db.transaction(async tx => {
    const [project] = await tx.run(
      'SELECT project_id FROM ProjectRequest WHERE project_id = ? AND client_id = ? FOR UPDATE',
      [projectId, clientId]
    );
    if (!project) throw notFound('Project');
    const [{ total }] = await tx.run('SELECT COUNT(*) AS total FROM Photo WHERE project_id = ?', [projectId]);
    if (total + files.length > 5) {
      throw new HttpError(400, `A project can have at most 5 photos (${total} already uploaded).`);
    }
    for (const file of files) {
      await tx.run(
        'INSERT INTO Photo (project_id, photo_location, name, mime_type) VALUES (?, ?, ?, ?)',
        [projectId, file.filename, String(file.originalname).slice(0, 255), file.mimetype]
      );
    }
  });
}

async function cancelProject(db, clientId, projectId, reason) {
  const message = str(reason, 'reason', { max: 5000 });
  await db.transaction(async tx => {
    const [project] = await tx.run(
      'SELECT status FROM ProjectRequest WHERE project_id = ? AND client_id = ? FOR UPDATE',
      [projectId, clientId]
    );
    if (!project) throw notFound('Project');
    if (!OPEN_PROJECT.includes(project.status)) {
      throw new HttpError(409, `A ${project.status} project cannot be canceled.`);
    }
    await tx.run("UPDATE ProjectRequest SET status = 'canceled' WHERE project_id = ?", [projectId]);
    await tx.run(
      `UPDATE Quote SET status = 'canceled'
       WHERE project_id = ? AND status IN ('pending', 'countered')`,
      [projectId]
    );
    await tx.run(
      `INSERT INTO Negotiation (project_id, author_user_id, author_role, event_type, message)
       VALUES (?, ?, 'client', 'cancel', ?)`,
      [projectId, clientId, message]
    );
  });
}

async function rejectProject(db, adminId, projectId, reason) {
  const message = str(reason, 'reason', { required: true, max: 5000 });
  await db.transaction(async tx => {
    const [project] = await tx.run(
      'SELECT status FROM ProjectRequest WHERE project_id = ? FOR UPDATE',
      [projectId]
    );
    if (!project) throw notFound('Project');
    if (!OPEN_PROJECT.includes(project.status)) {
      throw new HttpError(409, `A ${project.status} project cannot be rejected.`);
    }
    await tx.run(
      "UPDATE ProjectRequest SET status = 'rejected', rejection_reason = ? WHERE project_id = ?",
      [message, projectId]
    );
    await tx.run(
      `UPDATE Quote SET status = 'rejected'
       WHERE project_id = ? AND status IN ('pending', 'countered')`,
      [projectId]
    );
    await tx.run(
      `INSERT INTO Negotiation (project_id, author_user_id, author_role, event_type, message)
       VALUES (?, ?, 'admin', 'reject', ?)`,
      [projectId, adminId, message]
    );
  });
}

// ----- Quotes ----------------------------------------------------------------

// Material line: required quantity includes the waste factor, e.g. 500 sq ft at
// 10% waste -> 550 sq ft. Box-priced products are billed in whole boxes.
function priceMaterial(room, product, wastePercent, unitPriceOverride) {
  const quantity = round2(Number(room.area_sqft) * (1 + wastePercent / 100));
  const unitPrice = unitPriceOverride ?? Number(product.unit_price);
  const boxed = /box|carton|case/i.test(product.pricing_unit || '') && Number(product.coverage_per_box) > 0;
  const billableUnits = boxed ? Math.ceil(quantity / Number(product.coverage_per_box)) : quantity;
  return {
    quantity,
    billable_units: billableUnits,
    unit_price: unitPrice,
    amount: round2(billableUnits * unitPrice)
  };
}

function materialItem(room, product, wastePercent, unitPriceOverride = null, description = null) {
  return {
    room_id: room.room_id,
    material_id: product.material_id,
    item_type: 'material',
    description: description || `${product.name} for ${room.name}`,
    waste_percent: wastePercent,
    pricing_unit: product.pricing_unit,
    ...priceMaterial(room, product, wastePercent, unitPriceOverride)
  };
}

async function loadProjectRooms(runner, projectId) {
  return runner.run('SELECT * FROM Room WHERE project_id = ? ORDER BY room_id', [projectId]);
}

// Pre-computed material lines (one per room) the admin can use as a starting point.
async function draftQuote(db, projectId, wastePercent) {
  const waste = num(wastePercent, 'waste_percent', { min: 0, max: 100 }) ?? 0;
  const [project] = await db.run('SELECT project_id FROM ProjectRequest WHERE project_id = ?', [projectId]);
  if (!project) throw notFound('Project');
  const rooms = await loadProjectRooms(db, projectId);
  const products = await db.run('SELECT * FROM ProductCatalog');
  const byId = new Map(products.map(p => [p.material_id, p]));
  const items = rooms.map(r => materialItem(r, byId.get(r.material_id), waste));
  return {
    project_id: projectId,
    waste_percent: waste,
    items,
    material_cost: round2(items.reduce((s, i) => s + i.amount, 0))
  };
}

async function createQuote(db, adminId, projectId, body) {
  const input = body || {};
  const startDate = date(input.proposed_start_date, 'proposed_start_date', { required: true });
  const endDate = date(input.proposed_end_date, 'proposed_end_date');
  if (endDate && endDate < startDate) {
    throw new HttpError(400, 'proposed_end_date cannot be before proposed_start_date.');
  }
  const note = str(input.note, 'note', { max: 5000 });
  const defaultWaste = num(input.default_waste_percent, 'default_waste_percent', { min: 0, max: 100 }) ?? 0;
  const itemInputs = array(input.items, 'items', { min: 1, max: 200 });
  const quoteDate = demoTimestamp(input.quote_date, 'quote_date');

  return db.transaction(async tx => {
    const [project] = await tx.run(
      'SELECT status FROM ProjectRequest WHERE project_id = ? FOR UPDATE',
      [projectId]
    );
    if (!project) throw notFound('Project');
    if (!OPEN_PROJECT.includes(project.status)) {
      throw new HttpError(409, `Cannot quote a ${project.status} project.`);
    }

    const rooms = new Map((await loadProjectRooms(tx, projectId)).map(r => [r.room_id, r]));
    const products = new Map((await tx.run('SELECT * FROM ProductCatalog')).map(p => [p.material_id, p]));

    const items = itemInputs.map((raw, i) => {
      const label = `items[${i}]`;
      const item = raw || {};
      const type = oneOf(item.item_type, QUOTE_ITEM_TYPES, `${label}.item_type`);
      const roomId = item.room_id === undefined || item.room_id === null || item.room_id === ''
        ? null : id(item.room_id, `${label}.room_id`);
      const room = roomId === null ? null : rooms.get(roomId);
      if (roomId !== null && !room) {
        throw new HttpError(400, `${label}.room_id does not belong to this project.`);
      }

      if (type === 'material') {
        if (!room) throw new HttpError(400, `${label}.room_id is required for material items.`);
        const materialId = item.material_id ? id(item.material_id, `${label}.material_id`) : room.material_id;
        const product = products.get(materialId);
        if (!product) throw new HttpError(400, `${label}.material_id is not a known product.`);
        const waste = num(item.waste_percent, `${label}.waste_percent`, { min: 0, max: 100 }) ?? defaultWaste;
        const override = num(item.unit_price, `${label}.unit_price`, { min: 0 });
        return materialItem(room, product, waste, override, str(item.description, `${label}.description`));
      }

      const quantity = num(item.quantity, `${label}.quantity`, { min: 0 });
      const unitPrice = num(item.unit_price, `${label}.unit_price`, { min: 0 });
      let amount = num(item.amount, `${label}.amount`);
      if (amount === null) {
        if (quantity === null || unitPrice === null) {
          throw new HttpError(400, `${label}: provide amount, or quantity and unit_price.`);
        }
        amount = round2(quantity * unitPrice);
      }
      if (type === 'discount') amount = -Math.abs(amount);
      else if (amount < 0) throw new HttpError(400, `${label}: only discount items can be negative.`);
      return {
        room_id: roomId, material_id: null, item_type: type,
        description: str(item.description, `${label}.description`) || type,
        waste_percent: null, pricing_unit: null, billable_units: null,
        quantity, unit_price: unitPrice, amount: round2(amount)
      };
    });

    const sum = types => round2(items.filter(i => types.includes(i.item_type))
      .reduce((s, i) => s + i.amount, 0));
    const materialCost = sum(MATERIAL_COST_TYPES);
    const laborCost = sum(LABOR_COST_TYPES);
    const otherCharges = round2(items
      .filter(i => ![...MATERIAL_COST_TYPES, ...LABOR_COST_TYPES].includes(i.item_type))
      .reduce((s, i) => s + i.amount, 0));
    const total = round2(materialCost + laborCost + otherCharges);
    if (total < 0) throw new HttpError(400, 'Quote total cannot be negative.');

    // Earlier versions stay in the table; they are only marked superseded.
    await tx.run(
      `UPDATE Quote SET status = 'superseded'
       WHERE project_id = ? AND status IN ('pending', 'countered')`,
      [projectId]
    );
    const [{ next }] = await tx.run(
      'SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM Quote WHERE project_id = ?',
      [projectId]
    );
    const quote = await tx.run(
      `INSERT INTO Quote (project_id, version_no, quote_date, material_cost, labor_cost,
                          other_charges, total_price, proposed_start_date, proposed_end_date, note)
       VALUES (?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?, ?, ?, ?, ?, ?, ?)`,
      [projectId, next, quoteDate, materialCost, laborCost, otherCharges, total, startDate, endDate, note]
    );
    for (const it of items) {
      await tx.run(
        `INSERT INTO QuoteItem (quote_id, room_id, material_id, item_type, description, quantity,
                                waste_percent, pricing_unit, billable_units, unit_price, amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [quote.insertId, it.room_id, it.material_id, it.item_type, it.description, it.quantity,
         it.waste_percent, it.pricing_unit, it.billable_units, it.unit_price, it.amount]
      );
    }
    await tx.run("UPDATE ProjectRequest SET status = 'quoted' WHERE project_id = ?", [projectId]);
    await tx.run(
      `INSERT INTO Negotiation (project_id, quote_id, author_user_id, author_role, event_type,
                                message, created_at)
       VALUES (?, ?, ?, 'admin', 'quote', ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [projectId, quote.insertId, adminId, note, quoteDate]
    );
    return quote.insertId;
  });
}

// Locks a client's quote together with its project.
async function lockClientQuote(tx, clientId, quoteId) {
  const [quote] = await tx.run(
    `SELECT q.*, p.status AS project_status, p.service_address
     FROM Quote q JOIN ProjectRequest p ON p.project_id = q.project_id
     WHERE q.quote_id = ? AND p.client_id = ? FOR UPDATE`,
    [quoteId, clientId]
  );
  if (!quote) throw notFound('Quote');
  return quote;
}

async function rejectQuote(db, clientId, quoteId, reason) {
  const message = str(reason, 'reason', { max: 5000 });
  await db.transaction(async tx => {
    const quote = await lockClientQuote(tx, clientId, quoteId);
    if (!['pending', 'countered'].includes(quote.status) || !OPEN_PROJECT.includes(quote.project_status)) {
      throw new HttpError(409, 'This quote can no longer be rejected.');
    }
    await tx.run("UPDATE Quote SET status = 'rejected' WHERE quote_id = ?", [quoteId]);
    await tx.run(
      "UPDATE ProjectRequest SET status = 'rejected', rejection_reason = ? WHERE project_id = ?",
      [message, quote.project_id]
    );
    await tx.run(
      `INSERT INTO Negotiation (project_id, quote_id, author_user_id, author_role, event_type, message)
       VALUES (?, ?, ?, 'client', 'reject', ?)`,
      [quote.project_id, quoteId, clientId, message]
    );
  });
}

async function counterQuote(db, clientId, quoteId, body) {
  const input = body || {};
  const message = str(input.message, 'message', { required: true, max: 5000 });
  const budget = num(input.proposed_budget, 'proposed_budget', { min: 0 });
  const startDate = date(input.preferred_start_date, 'preferred_start_date');
  const endDate = date(input.preferred_end_date, 'preferred_end_date');
  if (startDate && endDate && endDate < startDate) {
    throw new HttpError(400, 'preferred_end_date cannot be before preferred_start_date.');
  }
  await db.transaction(async tx => {
    const quote = await lockClientQuote(tx, clientId, quoteId);
    if (quote.status !== 'pending' || quote.project_status !== 'quoted') {
      throw new HttpError(409, 'This quote is no longer awaiting your response.');
    }
    await tx.run("UPDATE Quote SET status = 'countered' WHERE quote_id = ?", [quoteId]);
    await tx.run("UPDATE ProjectRequest SET status = 'negotiating' WHERE project_id = ?", [quote.project_id]);
    await tx.run(
      `INSERT INTO Negotiation (project_id, quote_id, author_user_id, author_role, event_type, message,
                                proposed_budget, preferred_start_date, preferred_end_date)
       VALUES (?, ?, ?, 'client', 'counterproposal', ?, ?, ?, ?)`,
      [quote.project_id, quoteId, clientId, message, budget, startDate, endDate]
    );
  });
}

// Accepting a quote creates the installation order and snapshots its rooms/products.
async function acceptQuote(db, clientId, quoteId, body) {
  const input = body || {};
  const message = str(input.note, 'note', { max: 5000 });
  const acceptedAt = demoTimestamp(input.accepted_at, 'accepted_at');
  return db.transaction(async tx => {
    const quote = await lockClientQuote(tx, clientId, quoteId);
    if (quote.status !== 'pending' || quote.project_status !== 'quoted') {
      throw new HttpError(409, 'Only the latest pending quote can be accepted.');
    }
    await tx.run(
      "UPDATE Quote SET status = 'accepted', accepted_at = COALESCE(?, CURRENT_TIMESTAMP) WHERE quote_id = ?",
      [acceptedAt, quoteId]
    );
    await tx.run("UPDATE ProjectRequest SET status = 'accepted' WHERE project_id = ?", [quote.project_id]);
    await tx.run(
      `INSERT INTO Negotiation (project_id, quote_id, author_user_id, author_role, event_type, message,
                                created_at)
       VALUES (?, ?, ?, 'client', 'accept', ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [quote.project_id, quoteId, clientId, message, acceptedAt]
    );

    const order = await tx.run(
      `INSERT INTO InstallationOrder (quote_id, project_id, client_id, service_address, agreed_price,
                                      scheduled_start_date, scheduled_end_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [quoteId, quote.project_id, clientId, quote.service_address, quote.total_price,
       quote.proposed_start_date, quote.proposed_end_date]
    );
    const materialLines = await tx.run(
      `SELECT qi.room_id, qi.material_id, qi.quantity, qi.amount, r.name AS room_name, r.area_sqft
       FROM QuoteItem qi JOIN Room r ON r.room_id = qi.room_id
       WHERE qi.quote_id = ? AND qi.item_type = 'material' ORDER BY qi.quote_item_id`,
      [quoteId]
    );
    for (const line of materialLines) {
      const effectivePrice = line.quantity > 0 ? line.amount / line.quantity : 0;
      await tx.run(
        `INSERT INTO OrderItem (installation_order_id, room_id, room_name, material_id, area_sqft,
                                expected_quantity, unit_price)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [order.insertId, line.room_id, line.room_name, line.material_id, line.area_sqft,
         line.quantity, Math.round(effectivePrice * 10000) / 10000]
      );
    }
    return order.insertId;
  });
}

// ----- Orders ----------------------------------------------------------------

async function lockOrder(tx, orderId) {
  const [order] = await tx.run(
    'SELECT * FROM InstallationOrder WHERE installation_order_id = ? FOR UPDATE',
    [orderId]
  );
  if (!order) throw notFound('Order');
  return order;
}

async function startOrder(db, orderId, body) {
  const actualDate = date((body || {}).actual_install_date, 'actual_install_date') || today();
  await db.transaction(async tx => {
    const order = await lockOrder(tx, orderId);
    if (order.status !== 'scheduled') {
      throw new HttpError(409, `A ${order.status} order cannot be started.`);
    }
    await tx.run(
      "UPDATE InstallationOrder SET status = 'in progress', actual_install_date = ? WHERE installation_order_id = ?",
      [actualDate, orderId]
    );
  });
}

async function completeOrder(db, orderId, body) {
  const input = body || {};
  const completionDate = date(input.completion_date, 'completion_date') || today();
  const requestedInstallDate = date(input.actual_install_date, 'actual_install_date');
  const notes = str(input.completion_notes, 'completion_notes', { max: 5000 });
  const usage = array(input.items, 'items', { min: 1, max: 200 }).map((raw, i) => ({
    order_item_id: id((raw || {}).order_item_id, `items[${i}].order_item_id`),
    actual_quantity: num((raw || {}).actual_quantity, `items[${i}].actual_quantity`, { required: true, min: 0 })
  }));

  await db.transaction(async tx => {
    const order = await lockOrder(tx, orderId);
    if (!['scheduled', 'in progress'].includes(order.status)) {
      throw new HttpError(409, `A ${order.status} order cannot be completed.`);
    }
    const installDate = requestedInstallDate || order.actual_install_date || completionDate;
    if (installDate > completionDate) {
      throw new HttpError(400, 'actual_install_date cannot be after completion_date.');
    }

    const orderItems = await tx.run(
      'SELECT order_item_id FROM OrderItem WHERE installation_order_id = ?',
      [orderId]
    );
    const valid = new Set(orderItems.map(i => i.order_item_id));
    const seen = new Set();
    for (const u of usage) {
      if (!valid.has(u.order_item_id)) {
        throw new HttpError(400, `order_item_id ${u.order_item_id} does not belong to this order.`);
      }
      if (seen.has(u.order_item_id)) {
        throw new HttpError(400, `order_item_id ${u.order_item_id} was listed more than once.`);
      }
      seen.add(u.order_item_id);
    }
    const missing = [...valid].filter(v => !seen.has(v));
    if (missing.length) {
      throw new HttpError(400, `actual_quantity is required for every order item (missing: ${missing.join(', ')}).`);
    }

    for (const u of usage) {
      await tx.run('UPDATE OrderItem SET actual_quantity = ? WHERE order_item_id = ?',
        [u.actual_quantity, u.order_item_id]);
    }
    await tx.run(
      `UPDATE InstallationOrder
       SET status = 'completed', actual_install_date = ?, completion_date = ?, completion_notes = ?
       WHERE installation_order_id = ?`,
      [installDate, completionDate, notes, orderId]
    );
  });
}

async function cancelOrder(db, orderId, reason) {
  const notes = str(reason, 'reason', { max: 5000 });
  await db.transaction(async tx => {
    const order = await lockOrder(tx, orderId);
    if (!['scheduled', 'in progress'].includes(order.status)) {
      throw new HttpError(409, `A ${order.status} order cannot be canceled.`);
    }
    await tx.run(
      "UPDATE InstallationOrder SET status = 'canceled', completion_notes = ? WHERE installation_order_id = ?",
      [notes, orderId]
    );
  });
}

// ----- Bills -----------------------------------------------------------------

// A bill version is the accepted quote total plus the adjustment lines supplied.
function buildBillItems(agreedPrice, adjustmentInputs) {
  const adjustments = array(adjustmentInputs, 'items', { max: 100 }).map((raw, i) => {
    const label = `items[${i}]`;
    const item = raw || {};
    const type = oneOf(item.item_type, BILL_ADJUSTMENT_TYPES, `${label}.item_type`);
    const quantity = num(item.quantity, `${label}.quantity`, { min: 0 });
    const unitPrice = num(item.unit_price, `${label}.unit_price`, { min: 0 });
    let amount = num(item.amount, `${label}.amount`);
    if (amount === null) {
      if (quantity === null || unitPrice === null) {
        throw new HttpError(400, `${label}: provide amount, or quantity and unit_price.`);
      }
      amount = round2(quantity * unitPrice);
    }
    if (NEGATIVE_BILL_TYPES.includes(type)) amount = -Math.abs(amount);
    else if (amount < 0) throw new HttpError(400, `${label}: only discount/credit items can be negative.`);
    return {
      item_type: type,
      description: str(item.description, `${label}.description`, { required: true }),
      quantity, unit_price: unitPrice, amount: round2(amount)
    };
  });
  const items = [
    { item_type: 'quote_total', description: 'Accepted quote total', quantity: null, unit_price: null,
      amount: round2(agreedPrice) },
    ...adjustments
  ];
  const total = round2(items.reduce((s, i) => s + i.amount, 0));
  if (total < 0) throw new HttpError(400, 'Bill total cannot be negative.');
  return { items, total };
}

async function insertBillVersion(tx, bill, versionNo, authorId, items, total, note, createdAt) {
  const version = await tx.run(
    `INSERT INTO BillVersion (bill_id, version_no, total_amount, note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
    [bill, versionNo, total, note, authorId, createdAt]
  );
  for (const it of items) {
    await tx.run(
      `INSERT INTO BillItem (bill_version_id, item_type, description, quantity, unit_price, amount)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [version.insertId, it.item_type, it.description, it.quantity, it.unit_price, it.amount]
    );
  }
  return version.insertId;
}

async function generateBill(db, adminId, orderId, body) {
  const input = body || {};
  const note = str(input.note, 'note', { max: 5000 });
  const billDate = demoTimestamp(input.bill_date, 'bill_date');
  return db.transaction(async tx => {
    const order = await lockOrder(tx, orderId);
    if (order.status !== 'completed') {
      throw new HttpError(409, 'A bill can only be generated for a completed order.');
    }
    const [existing] = await tx.run(
      'SELECT bill_id FROM Bill WHERE installation_order_id = ?', [orderId]);
    if (existing) {
      throw new HttpError(409, `This order already has bill ${existing.bill_id}; revise it instead.`);
    }
    const { items, total } = buildBillItems(order.agreed_price, input.items);
    const bill = await tx.run(
      `INSERT INTO Bill (installation_order_id, client_id, created_at)
       VALUES (?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [orderId, order.client_id, billDate]
    );
    await insertBillVersion(tx, bill.insertId, 1, adminId, items, total, note, billDate);
    await tx.run(
      `INSERT INTO BillEvent (bill_id, version_no, author_user_id, author_role, event_type, message,
                              created_at)
       VALUES (?, 1, ?, 'admin', 'generated', ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [bill.insertId, adminId, note, billDate]
    );
    return bill.insertId;
  });
}

async function lockBill(tx, billId, clientId) {
  const [bill] = await tx.run(
    `SELECT b.*, o.agreed_price FROM Bill b
     JOIN InstallationOrder o ON o.installation_order_id = b.installation_order_id
     WHERE b.bill_id = ?${clientId ? ' AND b.client_id = ?' : ''} FOR UPDATE`,
    clientId ? [billId, clientId] : [billId]
  );
  if (!bill) throw notFound('Bill');
  return bill;
}

// Revising never edits an earlier version: it appends a new one and reopens the bill.
async function reviseBill(db, adminId, billId, body) {
  const input = body || {};
  const note = str(input.note, 'note', { required: true, max: 5000 });
  return db.transaction(async tx => {
    const bill = await lockBill(tx, billId);
    if (bill.status === 'paid') throw new HttpError(409, 'A paid bill cannot be revised.');
    const { items, total } = buildBillItems(bill.agreed_price, input.items);
    const versionNo = bill.current_version + 1;
    await insertBillVersion(tx, billId, versionNo, adminId, items, total, note, null);
    await tx.run("UPDATE Bill SET current_version = ?, status = 'open' WHERE bill_id = ?", [versionNo, billId]);
    await tx.run(
      `INSERT INTO BillEvent (bill_id, version_no, author_user_id, author_role, event_type, message)
       VALUES (?, ?, ?, 'admin', 'revised', ?)`,
      [billId, versionNo, adminId, note]
    );
    return versionNo;
  });
}

// Anna explains a charge without changing the amount; the dispute stays open.
async function respondToBill(db, adminId, billId, message) {
  const text = str(message, 'message', { required: true, max: 5000 });
  await db.transaction(async tx => {
    const bill = await lockBill(tx, billId);
    if (bill.status === 'paid') throw new HttpError(409, 'This bill has already been paid.');
    await tx.run(
      `INSERT INTO BillEvent (bill_id, version_no, author_user_id, author_role, event_type, message)
       VALUES (?, ?, ?, 'admin', 'response', ?)`,
      [billId, bill.current_version, adminId, text]
    );
  });
}

async function disputeBill(db, clientId, billId, note) {
  const text = str(note, 'note', { required: true, max: 5000 });
  await db.transaction(async tx => {
    const bill = await lockBill(tx, billId, clientId);
    if (bill.status === 'paid') throw new HttpError(409, 'A paid bill cannot be disputed.');
    await tx.run("UPDATE Bill SET status = 'disputed' WHERE bill_id = ?", [billId]);
    await tx.run(
      `INSERT INTO BillEvent (bill_id, version_no, author_user_id, author_role, event_type, message)
       VALUES (?, ?, ?, 'client', 'dispute', ?)`,
      [billId, bill.current_version, clientId, text]
    );
  });
}

// Pays the current bill version with the card registered on the account.
async function payBill(db, clientId, billId, body) {
  const paidAt = demoTimestamp((body || {}).paid_at, 'paid_at');
  return db.transaction(async tx => {
    const bill = await lockBill(tx, billId, clientId);
    if (bill.status === 'paid') throw new HttpError(409, 'This bill has already been paid.');
    if (paidAt && paidAt < bill.created_at) {
      throw new HttpError(400, 'paid_at cannot be before the bill date.');
    }
    const [client] = await tx.run('SELECT credit_card FROM Client WHERE user_id = ?', [clientId]);
    if (!client || !client.credit_card) {
      throw new HttpError(400, 'No credit card is registered for this account.');
    }
    const [version] = await tx.run(
      'SELECT bill_version_id, total_amount FROM BillVersion WHERE bill_id = ? AND version_no = ?',
      [billId, bill.current_version]
    );
    const payment = await tx.run(
      `INSERT INTO Payment (bill_id, bill_version_id, amount, card_last4, paid_at)
       VALUES (?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [billId, version.bill_version_id, version.total_amount, client.credit_card.slice(-4), paidAt]
    );
    await tx.run(
      `UPDATE Bill SET status = 'paid',
         paid_at = (SELECT paid_at FROM Payment WHERE payment_id = ?)
       WHERE bill_id = ?`,
      [payment.insertId, billId]
    );
    await tx.run(
      `INSERT INTO BillEvent (bill_id, version_no, author_user_id, author_role, event_type, message,
                              created_at)
       VALUES (?, ?, ?, 'client', 'payment', ?, COALESCE(?, CURRENT_TIMESTAMP))`,
      [billId, bill.current_version, clientId,
       `Paid ${version.total_amount.toFixed(2)} with card ending ${client.credit_card.slice(-4)}.`, paidAt]
    );
    return payment.insertId;
  });
}

module.exports = {
  submitProject, addPhotos, cancelProject, rejectProject,
  draftQuote, createQuote, rejectQuote, counterQuote, acceptQuote,
  startOrder, completeOrder, cancelOrder,
  generateBill, reviseBill, respondToBill, disputeBill, payBill
};
