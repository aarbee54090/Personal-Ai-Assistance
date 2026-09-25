const mongoose = require('mongoose');

// Uploaded product photo bytes, kept in MongoDB rather than on disk: the
// backend's host (Render) has an ephemeral filesystem, so files written
// there would vanish on the next deploy. Kept out of Product itself so
// listing products never drags image bytes along.
const productImageSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    data: { type: Buffer, required: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ProductImage', productImageSchema);
