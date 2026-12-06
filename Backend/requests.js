// Create router for handling requests
module.exports = function requestRouter(db, requireAuth) {
    const router = require('express').Router();
    
    router.get('/quotes/all', async (_req, res) => {
        const result = await db.query('SELECT * FROM quote');
        return res.json(result);
    });
    
    router.get('/products/all', async (_req, res) => {
        const result = await db.query('SELECT * FROM ProductCatalog');
        return res.json(result);
    });
    
    // Authenticate user before exposing endpoints
    router.use(requireAuth);

    router.get('/products/get', async (req, res) => {
        try {
        const product = await db.getProductById(Number(req.params.id));
        if (!product) return res.status(404).json({ error: 'Product not found.' });
        return res.json({ data: product });
        } catch (err) {
        console.error('Product lookup error:', err.message);
        return res.status(500).json({ error: 'Unable to retrieve product.' });
        }
    });

    // Manage product catalog
    router.get('/products/get', async (req, res) => {
        // Retrieve a product by its ID from the ProductCatalog table in the database
        db.get
    });

    // project-request submission; 
    // entering multiple rooms/areas; 
    // flooring-product selection; 
    router.post('/projects/submit', async (req, res) => {});

    // quote creation; 
    router.post('/quotes/create', async (req, res) => {});
    // quote negotiation; 
    // quote acceptance/rejection; 
    // order creation; 
    // project completion; 
    // bill generation; 
    // bill revision; 
    // dispute submission; 
    // payment; 
    // and viewing the history of quotes and bills. 

    return router;
}