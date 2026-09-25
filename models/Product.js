const mongoose = require('mongoose');

// Real product photos are the source of truth -- nothing here is generated
// imagery. An image is either uploaded (bytes live in ProductImage, served
// from /api/products/:id/images/:imageId) or an external URL.
const imageSchema = new mongoose.Schema({
  imageId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProductImage', default: null },
  url: { type: String, default: '' },
  alt: { type: String, default: '' },
});

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    sport: { type: String, default: '' },
    category: { type: String, default: '' }, // jersey, shorts, full kit, tracksuit...
    description: { type: String, default: '' },
    price: { type: Number, min: 0, default: null },
    sizes: { type: [String], default: [] },
    colors: { type: [String], default: [] },
    status: { type: String, enum: ['draft', 'active'], default: 'draft' },
    images: { type: [imageSchema], default: [] },
    // Written by services/gts/seoService.js as a draft for review, then
    // editable by hand. 'approved' is the user's sign-off, never set by AI.
    seo: {
      title: { type: String, default: '' },
      metaDescription: { type: String, default: '' },
      slug: { type: String, default: '' },
      keywords: { type: [String], default: [] },
      faq: { type: [{ question: String, answer: String }], default: [] },
      productDescription: { type: String, default: '' },
      socialCaption: { type: String, default: '' },
      status: { type: String, enum: ['none', 'draft', 'approved'], default: 'none' },
      generatedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Product', productSchema);
