const express = require('express');
const multer = require('multer');
const router = express.Router();
const productController = require('../controllers/productController');

// Photos are kept in MongoDB (see models/ProductImage.js), so they're capped
// well under its 16 MB document limit.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get('/', productController.listProducts);
router.post('/', productController.createProduct);
router.get('/:id', productController.getProduct);
router.patch('/:id', productController.updateProduct);
router.delete('/:id', productController.deleteProduct);
router.post('/:id/images', upload.single('image'), productController.addImage);
router.get('/:id/images/:imageId', productController.serveImage);
router.patch('/:id/images/:entryId', productController.updateImage);
router.delete('/:id/images/:entryId', productController.deleteImage);
router.post('/:id/seo', productController.generateSeo);
router.post('/:id/task', productController.createSeoTask);

module.exports = router;
