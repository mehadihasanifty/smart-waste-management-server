import mongoose from "mongoose";

const { Schema } = mongoose;

// Existing category records support legacy field-name variants. Keep fields
// flexible so the model reads those records without changing their shape.
const wasteCategorySchema = new Schema({
  name: { type: String },
  categoryName: { type: String },
  slug: { type: String },
  shortDescription: { type: String },
  description: { type: String },
  details: { type: String },
  imageUrl: { type: Schema.Types.Mixed },
  image: { type: Schema.Types.Mixed },
  categoryImage: { type: Schema.Types.Mixed },
  photoUrl: { type: Schema.Types.Mixed },
  isActive: { type: Schema.Types.Mixed },
  active: { type: Schema.Types.Mixed },
  status: { type: Schema.Types.Mixed },
  acceptedWaste: { type: Schema.Types.Mixed },
  acceptedItems: { type: Schema.Types.Mixed },
  acceptedWasteExamples: { type: Schema.Types.Mixed },
  acceptedMaterials: { type: Schema.Types.Mixed },
  examples: { type: Schema.Types.Mixed },
  wasteExamples: { type: Schema.Types.Mixed },
  items: { type: Schema.Types.Mixed },
  pricePerKg: { type: Schema.Types.Mixed },
  pricePerKilogram: { type: Schema.Types.Mixed },
  collectionPricePerKg: { type: Schema.Types.Mixed },
  collectionPrice: { type: Schema.Types.Mixed },
  collectionFeePerKg: { type: Schema.Types.Mixed },
  ratePerKg: { type: Schema.Types.Mixed },
  price: { type: Schema.Types.Mixed },
  priceCurrency: { type: Schema.Types.Mixed },
  currency: { type: Schema.Types.Mixed },
  createdAt: { type: Schema.Types.Mixed },
  updatedAt: { type: Schema.Types.Mixed },
}, {
  collection: "categories",
  strict: false,
  versionKey: false,
  timestamps: false,
  autoIndex: false,
});

export function createWasteCategoryModel(connection) {
  return connection.models.WasteCategory
    ?? connection.model("WasteCategory", wasteCategorySchema, "categories");
}
