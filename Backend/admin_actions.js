// Create Router for handling admin actions 
module.exports = function adminRouter(db, requireAuth, requireAdmin) {
  const router = require('express').Router();

  // Authenticate user before exposing endpoints
  //router.use(requireAuth);

  // Check if user is admin before exposing endpoints
  router.use(requireAdmin);

  router.post('/addAdmin', async (req, res) => {
    const userId = req.body && req.body.user_id;
    try {
      const result = await db.addAdmin(Number(userId));
      return res.json(result);
    }
    catch (err) {
      console.error('Add admin error:', err.message);
      return res.status(500).json({ error: 'Unable to add admin.' });
    }
  });

  router.post('/products/add', async (req, res) => {
    if (typeof req.body.name !== 'string' || !req.body.name.trim()) {
      return res.status(400).json({ error: 'Product name is required.' });
    }

    try {
      const product = { ...req.body, material_id: Number(req.body.material_id) };
      product.name = product.name.trim();
      const created = await db.createProduct(product);
      return res.status(201).json({ message: 'Product created.', data: created });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'A product with that ID or name already exists.' });
      }
      console.error('Product creation error:', err.message);
      return res.status(500).json({ error: 'Unable to create product.' });
    }
  });

  router.post('/products/update', async (req, res) => {
    if (req.body.name !== undefined &&
        (typeof req.body.name !== 'string' || !req.body.name.trim())) {
      return res.status(400).json({ error: 'Product name cannot be empty.' });
    }

    try {
      const product = { ...req.body, material_id: Number(req.body.material_id) };
      if (product.name !== undefined) product.name = product.name.trim();
      if (!(await db.updateProduct(product))) {
        return res.status(404).json({ error: 'Product not found.' });
      }
      return res.json({ message: 'Product updated.' });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'A product with that name already exists.' });
      }
      console.error('Product update error:', err.message);
      return res.status(500).json({ error: 'Unable to update product.' });
    }
  });

  router.post('/products/remove', async (req, res) => {
    const materialId = req.body && req.body.material_id;
    try {
      if (!(await db.removeProduct(Number(materialId)))) {
        return res.status(404).json({ error: 'Product not found.' });
      }
      return res.json({ message: 'Product removed.' });
    } catch (err) {
      console.error('Product removal error:', err.message);
      return res.status(500).json({ error: 'Unable to remove product.' });
    }
  });

  return router;
};
