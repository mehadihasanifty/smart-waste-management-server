import "dotenv/config";
import { Readable } from "node:stream";
import cors from "cors";
import express from "express";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { toNodeHandler } from "better-auth/node";
import { GridFSBucket, MongoClient, ObjectId } from "mongodb";
import multer from "multer";

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set in the server environment.`);
  return value;
}

const activeCategoryFilter = {
  $or: [
    { isActive: true },
    { isActive: { $exists: false }, active: true },
    {
      isActive: { $exists: false },
      active: { $exists: false },
      status: { $regex: /^active$/i },
    },
  ],
};

const activeServiceAreaFilter = {
  $or: [
    { isActive: true },
    { isActive: { $exists: false }, active: true },
    { isActive: { $exists: false }, active: { $exists: false }, status: { $regex: /^active$/i } },
  ],
};

function firstText(...values) {
  return values.find((value) => typeof value === "string" && value.trim())?.trim() ?? "";
}

function categoryImageUrl(category) {
  const image = category.imageUrl ?? category.image ?? category.categoryImage ?? category.photoUrl;
  const candidate = typeof image === "string"
    ? image
    : image && typeof image === "object"
      ? firstText(image.url, image.secure_url)
      : "";

  if (candidate.startsWith("/")) return candidate;

  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function categoryExamples(category) {
  const raw = category.acceptedWaste
    ?? category.acceptedItems
    ?? category.acceptedWasteExamples
    ?? category.acceptedMaterials
    ?? category.examples
    ?? category.wasteExamples
    ?? category.items;
  const values = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,;\n]+/) : [];

  return [...new Set(values
    .map((item) => typeof item === "string" ? item.trim() : item && typeof item === "object"
      ? firstText(item.name, item.label, item.title, item.example)
      : "")
    .filter(Boolean))];
}

function categoryPrice(category) {
  const raw = category.pricePerKg
    ?? category.pricePerKilogram
    ?? category.collectionPricePerKg
    ?? category.collectionPrice
    ?? category.collectionFeePerKg
    ?? category.ratePerKg
    ?? category.price;
  const value = raw && typeof raw === "object" ? raw.amount ?? raw.value : raw;
  const price = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim()
      ? Number(value.trim().replace(/,/g, "").match(/-?\d+(?:\.\d+)?/)?.[0])
      : null;

  return typeof price === "number" && Number.isFinite(price) && price >= 0 ? price : null;
}

function numericAmount(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const candidate = value && typeof value === "object"
      ? value.amount ?? value.value ?? value.kg ?? value.toString?.()
      : value;
    const parsed = typeof candidate === "number" ? candidate : Number(candidate);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 0;
}

function requestStatus(request) {
  return firstText(request.status, request.requestStatus, request.collectionStatus)
    .toLowerCase()
    .replace(/[_-]+/g, " ");
}

function requestBucket(status) {
  if (["pending", "requested", "awaiting approval", "pending approval"].includes(status)) return "pending";
  if (["scheduled", "pickup scheduled", "confirmed", "assigned", "approved", "in progress"].includes(status)) return "scheduled";
  if (["completed", "collected", "done"].includes(status)) return "completed";
  return "other";
}

function requestCategoryName(request) {
  const category = request.categoryName ?? request.wasteCategory ?? request.category ?? request.wasteType;
  if (Array.isArray(category)) {
    return category.map((item) => typeof item === "string" ? item : firstText(item?.name, item?.categoryName)).filter(Boolean).join(", ");
  }
  if (typeof category === "string") return category;
  const directName = firstText(category?.name, category?.categoryName);
  if (directName) return directName;
  return Array.isArray(request.items)
    ? request.items.map((item) => firstText(item?.categoryName, item?.name)).filter(Boolean).join(", ")
    : "";
}

function requestDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toCustomerRequest(request) {
  const createdAt = requestDate(request.createdAt);
  const pickupDate = requestDate(request.scheduledDate ?? request.pickupDate ?? request.collectionDate ?? request.preferredDate ?? request.pickup?.preferredDate);
  return {
    id: String(request._id),
    reference: firstText(request.referenceNumber, request.requestNumber, request.trackingId),
    category: requestCategoryName(request),
    status: firstText(request.status, request.requestStatus, request.collectionStatus) || "Unknown",
    createdAt,
    pickupDate,
  };
}

function toPublicCategory(category) {
  const name = firstText(category.name, category.categoryName);
  if (!name) return null;

  return {
    id: category._id.toString(),
    slug: firstText(category.slug) || category._id.toString(),
    name,
    description: firstText(category.shortDescription, category.description, category.details),
    imageUrl: categoryImageUrl(category),
    acceptedWaste: categoryExamples(category),
    pricePerKg: categoryPrice(category),
    priceCurrency: firstText(
      category.priceCurrency,
      category.currency,
      category.price?.currency,
      category.collectionPrice?.currency,
    ) || null,
  };
}

function toPublicServiceArea(area) {
  const name = firstText(area.name, area.areaName, area.title, area.label);
  if (!name) return null;
  return {
    id: String(area._id),
    name,
    city: firstText(area.city, area.cityName, area.district, area.region),
  };
}

function hasValidImageSignature(file) {
  const buffer = file.buffer;
  if (file.mimetype === "image/jpeg") return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (file.mimetype === "image/png") return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (file.mimetype === "image/webp") return buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
  return false;
}

function numericInput(value) {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const mongoClient = new MongoClient(requiredEnv("MONGODB_URI"));
const betterAuthUrl = requiredEnv("BETTER_AUTH_URL").replace(/\/+$/, "");
const apiJwtAudience = "greenloop-api";
const googleClientId = process.env.GOOGLE_CLIENT_ID;
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
const frontendUrl = process.env.FRONTEND_URL ?? "http://localhost:3000";

const auth = betterAuth({
  appName: "Greenloop",
  baseURL: betterAuthUrl,
  secret: requiredEnv("BETTER_AUTH_SECRET"),
  trustedOrigins: [frontendUrl],
  database: mongodbAdapter(mongoClient.db(), { client: mongoClient, transaction: false }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
  },
  plugins: [
    jwt({
      jwt: {
        issuer: betterAuthUrl,
        audience: apiJwtAudience,
        expirationTime: "10m",
        definePayload: ({ user }) => ({
          role: typeof user.role === "string" ? user.role.toLowerCase() : "customer",
          name: typeof user.name === "string" ? user.name : "",
          email: typeof user.email === "string" ? user.email : "",
          phoneNumber: typeof user.phoneNumber === "string" ? user.phoneNumber : "",
        }),
      },
    }),
  ],
  user: {
    additionalFields: {
      phoneNumber: {
        type: "string",
        required: false,
        input: true,
      },
      role: {
        type: "string",
        required: false,
        defaultValue: "customer",
        input: false,
      },
    },
  },
  ...(googleClientId && googleClientSecret
    ? {
        socialProviders: {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
          },
        },
      }
    : {}),
});

const app = express();
const port = Number(process.env.PORT ?? 5000);
const wasteImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 12, fields: 4, parts: 16 },
  fileFilter: (_request, file, callback) => {
    const supportedTypes = ["image/jpeg", "image/png", "image/webp"];
    if (!supportedTypes.includes(file.mimetype)) {
      callback(new Error("Waste images must be JPEG, PNG, or WebP files."));
      return;
    }
    callback(null, true);
  },
});

function parseWasteRequestUploads(request, response, next) {
  wasteImageUpload.array("categoryImages", 12)(request, response, (error) => {
    if (!error) return next();
    const message = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
      ? "Each waste image must be 3 MB or smaller."
      : error.message || "The uploaded files could not be processed.";
    return response.status(400).json({ message });
  });
}

async function requireAuth(request, response, next) {
  const authorization = request.get("authorization");
  const match = authorization?.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return response.status(401).json({ message: "A valid Bearer token is required." });
  }

  try {
    const { payload } = await auth.api.verifyJWT({
      body: { token: match[1], issuer: betterAuthUrl },
    });
    const role = typeof payload.role === "string" ? payload.role.toLowerCase() : "";
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];

    if (
      !payload.sub
      || !audiences.includes(apiJwtAudience)
      || !["admin", "operator", "customer"].includes(role)
    ) {
      return response.status(403).json({ message: "This account has no permitted platform role." });
    }

    request.authUser = {
      id: payload.sub,
      role,
      name: typeof payload.name === "string" ? payload.name : "",
      email: typeof payload.email === "string" ? payload.email : "",
      phoneNumber: typeof payload.phoneNumber === "string" ? payload.phoneNumber : "",
    };
    return next();
  } catch {
    return response.status(401).json({ message: "The authentication token is invalid or expired." });
  }
}

function requireRole(...allowedRoles) {
  return (request, response, next) => {
    requireAuth(request, response, (error) => {
      if (error) return next(error);
      if (!allowedRoles.includes(request.authUser.role)) {
        return response.status(403).json({ message: "You do not have access to this resource." });
      }
      return next();
    });
  };
}

app.use(
  cors({
    origin: frontendUrl,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// Better Auth must receive the untouched request body before express.json().
app.all("/api/auth/*splat", toNodeHandler(auth));

app.use(express.json());

app.get("/api/categories", async (_request, response) => {
  response.set("Cache-Control", "no-store");

  try {
    const records = await mongoClient
      .db()
      .collection("categories")
      .find(activeCategoryFilter)
      .project({
        name: 1,
        categoryName: 1,
        slug: 1,
        shortDescription: 1,
        description: 1,
        details: 1,
        imageUrl: 1,
        image: 1,
        categoryImage: 1,
        photoUrl: 1,
        isActive: 1,
        active: 1,
        status: 1,
        acceptedWaste: 1,
        acceptedItems: 1,
        acceptedWasteExamples: 1,
        acceptedMaterials: 1,
        examples: 1,
        wasteExamples: 1,
        items: 1,
        pricePerKg: 1,
        pricePerKilogram: 1,
        collectionPricePerKg: 1,
        collectionPrice: 1,
        collectionFeePerKg: 1,
        ratePerKg: 1,
        price: 1,
        priceCurrency: 1,
        currency: 1,
      })
      .sort({ name: 1, categoryName: 1 })
      .toArray();

    response.json({ categories: records.map(toPublicCategory).filter(Boolean) });
  } catch (error) {
    console.error("Failed to load active waste categories.", error);
    response.status(503).json({ message: "Waste categories are temporarily unavailable." });
  }
});

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.get("/api/customer/service-areas", requireRole("customer"), async (_request, response) => {
  response.set("Cache-Control", "no-store");

  try {
    const areas = await mongoClient
      .db()
      .collection("serviceAreas")
      .find(activeServiceAreaFilter)
      .project({ name: 1, areaName: 1, title: 1, label: 1, city: 1, cityName: 1, district: 1, region: 1, isActive: 1, active: 1, status: 1 })
      .sort({ name: 1, areaName: 1 })
      .toArray();
    response.json({ serviceAreas: areas.map(toPublicServiceArea).filter(Boolean) });
  } catch (error) {
    console.error("Failed to load active service areas.", error);
    response.status(503).json({ message: "Service areas are temporarily unavailable." });
  }
});

app.post(
  "/api/customer/collection-requests",
  requireRole("customer"),
  parseWasteRequestUploads,
  async (request, response) => {
    response.set("Cache-Control", "no-store");
    const uploadedImageIds = [];
    const imageFiles = Array.isArray(request.files) ? request.files : [];

    try {
      let payload;
      try {
        payload = JSON.parse(request.body?.payload ?? "");
      } catch {
        return response.status(400).json({ message: "The pickup request details are invalid." });
      }

      const items = payload?.items;
      const pickupInput = payload?.pickup;
      if (!Array.isArray(items) || items.length < 1 || items.length > 12) {
        return response.status(400).json({ message: "Select between 1 and 12 waste categories." });
      }
      if (!pickupInput || typeof pickupInput !== "object") {
        return response.status(400).json({ message: "Complete the pickup information before submitting." });
      }

      const pickupAddress = typeof pickupInput.address === "string" ? pickupInput.address.trim() : "";
      const serviceAreaId = typeof pickupInput.serviceAreaId === "string" ? pickupInput.serviceAreaId.trim() : "";
      const preferredDate = typeof pickupInput.preferredDate === "string" ? pickupInput.preferredDate : "";
      const preferredTimeSlot = typeof pickupInput.preferredTimeSlot === "string" ? pickupInput.preferredTimeSlot : "";
      const additionalInstructions = typeof pickupInput.instructions === "string" ? pickupInput.instructions.trim() : "";
      const allowedTimeSlots = new Set(["morning", "midday", "afternoon", "evening"]);
      const parsedPickupDate = /^\d{4}-\d{2}-\d{2}$/.test(preferredDate)
        ? new Date(`${preferredDate}T00:00:00.000Z`)
        : null;
      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);

      if (pickupAddress.length < 8 || pickupAddress.length > 500) {
        return response.status(400).json({ message: "Enter a pickup address between 8 and 500 characters." });
      }
      if (!ObjectId.isValid(serviceAreaId)) {
        return response.status(400).json({ message: "Choose an active service area." });
      }
      if (!parsedPickupDate || Number.isNaN(parsedPickupDate.getTime()) || parsedPickupDate.toISOString().slice(0, 10) !== preferredDate || parsedPickupDate < today) {
        return response.status(400).json({ message: "Choose a valid pickup date that is not in the past." });
      }
      if (!allowedTimeSlots.has(preferredTimeSlot)) {
        return response.status(400).json({ message: "Choose one of the available preferred time slots." });
      }
      if (additionalInstructions.length > 1000) {
        return response.status(400).json({ message: "Additional instructions must be 1,000 characters or fewer." });
      }

      const seenCategoryIds = new Set();
      const itemInputs = [];
      const imageIndexes = new Set();
      for (const item of items) {
        const categoryId = typeof item?.categoryId === "string" ? item.categoryId.trim() : "";
        const estimatedWeightKg = numericInput(item?.estimatedWeightKg);
        const description = typeof item?.description === "string" ? item.description.trim() : "";
        const imageIndex = item?.imageIndex;

        if (!ObjectId.isValid(categoryId) || seenCategoryIds.has(categoryId)) {
          return response.status(400).json({ message: "Each selected waste category must be valid and unique." });
        }
        if (estimatedWeightKg === null || estimatedWeightKg <= 0 || estimatedWeightKg > 10000) {
          return response.status(400).json({ message: "Enter an estimated weight greater than 0 and no more than 10,000 kg for each category." });
        }
        if (description.length > 500) {
          return response.status(400).json({ message: "Each category description must be 500 characters or fewer." });
        }
        if (imageIndex !== null && imageIndex !== undefined) {
          if (!Number.isInteger(imageIndex) || imageIndex < 0 || imageIndex >= imageFiles.length || imageIndexes.has(imageIndex)) {
            return response.status(400).json({ message: "A waste image reference is invalid." });
          }
          imageIndexes.add(imageIndex);
        }

        seenCategoryIds.add(categoryId);
        itemInputs.push({
          categoryId,
          categoryObjectId: new ObjectId(categoryId),
          estimatedWeightKg,
          description,
          imageIndex: imageIndex ?? null,
          reviewedUnitPricePerKg: numericInput(item?.reviewedUnitPricePerKg),
          reviewedCurrency: typeof item?.reviewedCurrency === "string" ? item.reviewedCurrency : null,
        });
      }

      if (imageIndexes.size !== imageFiles.length) {
        return response.status(400).json({ message: "Every uploaded image must belong to one selected category." });
      }
      if (imageFiles.some((file) => !hasValidImageSignature(file))) {
        return response.status(400).json({ message: "One or more files are not valid JPEG, PNG, or WebP images." });
      }

      const database = mongoClient.db();
      const areaId = new ObjectId(serviceAreaId);
      const serviceArea = await database.collection("serviceAreas").findOne({
        $and: [activeServiceAreaFilter, { _id: areaId }],
      });
      if (!serviceArea) {
        return response.status(400).json({ message: "The selected service area is no longer active. Choose another area." });
      }

      const categoryRecords = await database
        .collection("categories")
        .find({ $and: [activeCategoryFilter, { _id: { $in: itemInputs.map((item) => item.categoryObjectId) } }] })
        .toArray();
      const activeCategories = new Map(categoryRecords.map((category) => [String(category._id), category]));
      if (activeCategories.size !== itemInputs.length) {
        return response.status(400).json({ message: "One or more selected categories are no longer active. Refresh and try again." });
      }

      const pricedItems = itemInputs.map((item) => {
        const category = activeCategories.get(item.categoryId);
        const unitPricePerKg = categoryPrice(category);
        const priceCurrency = firstText(category.priceCurrency, category.currency, category.price?.currency, category.collectionPrice?.currency) || null;
        return { ...item, category, unitPricePerKg, priceCurrency };
      });
      if (pricedItems.some((item) => item.unitPricePerKg === null)) {
        return response.status(409).json({ message: "An active category has no current Admin-defined price. Remove it or ask an Admin to add its price." });
      }
      if (pricedItems.some((item) => item.reviewedUnitPricePerKg !== null
        && (item.reviewedUnitPricePerKg !== item.unitPricePerKg || item.reviewedCurrency !== item.priceCurrency))) {
        return response.status(409).json({ message: "A category price changed after review. Go back to Step 3, refresh the estimate, and review again." });
      }

      const feeTotals = new Map();
      const requestId = new ObjectId();
      const gridFsBucket = new GridFSBucket(database, { bucketName: "wasteRequestImages" });
      const savedItems = [];

      for (const item of pricedItems) {
        const estimatedFee = Math.round(item.estimatedWeightKg * item.unitPricePerKg * 100) / 100;
        const currencyKey = item.priceCurrency ?? "";
        feeTotals.set(currencyKey, Math.round(((feeTotals.get(currencyKey) ?? 0) + estimatedFee) * 100) / 100);
        let imageFileId = null;

        if (item.imageIndex !== null) {
          const file = imageFiles[item.imageIndex];
          const uploadStream = gridFsBucket.openUploadStream(`${requestId}-${item.categoryId}`, {
            contentType: file.mimetype,
            metadata: {
              ownerId: request.authUser.id,
              requestId: requestId.toString(),
              categoryId: item.categoryId,
              purpose: "customer-waste-collection-request",
            },
          });
          imageFileId = uploadStream.id.toString();
          uploadedImageIds.push(imageFileId);
          await new Promise((resolve, reject) => {
            uploadStream.once("error", reject);
            uploadStream.once("finish", resolve);
            Readable.from([file.buffer]).pipe(uploadStream);
          });
        }

        savedItems.push({
          categoryId: item.categoryId,
          categoryName: firstText(item.category.name, item.category.categoryName),
          estimatedWeightKg: item.estimatedWeightKg,
          actualWeightKg: null,
          description: item.description,
          imageFileId,
          unitPricePerKg: item.unitPricePerKg,
          priceCurrency: item.priceCurrency,
          estimatedFee,
        });
      }

      const currencyEntries = [...feeTotals.entries()];
      const singleCurrency = currencyEntries.length === 1;
      const estimatedTotalFee = singleCurrency ? currencyEntries[0][1] : null;
      // The request number includes the MongoDB primary key, so it is unique with the request record.
      const requestNumber = `GL-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${requestId.toHexString().toUpperCase()}`;
      const serviceAreaName = firstText(serviceArea.name, serviceArea.areaName, serviceArea.title, serviceArea.label);
      const city = firstText(serviceArea.city, serviceArea.cityName, serviceArea.district, serviceArea.region);
      const now = new Date();

      const collectionRequest = {
        _id: requestId,
        requestNumber,
        customerId: request.authUser.id,
        customer: {
          userId: request.authUser.id,
          name: request.authUser.name,
          email: request.authUser.email,
          phoneNumber: request.authUser.phoneNumber,
        },
        items: savedItems,
        estimatedTotalFee,
        estimatedTotalFeeByCurrency: Object.fromEntries(currencyEntries.map(([currency, amount]) => [currency || "UNSPECIFIED", amount])),
        estimatedTotalFeeCurrency: singleCurrency ? currencyEntries[0][0] || null : null,
        pickup: {
          address: pickupAddress,
          serviceAreaId,
          serviceAreaName,
          city,
          preferredDate,
          preferredTimeSlot,
          additionalInstructions,
        },
        status: "REQUESTED",
        paymentStatus: "UNPAID",
        operatorId: null,
        approvedBy: null,
        actualTotalWeightKg: null,
        createdAt: now,
        updatedAt: now,
      };

      await database.collection("collectionRequests").insertOne(collectionRequest);
      return response.status(201).json({
        message: "Your collection request has been submitted for Admin review.",
        request: {
          id: requestId.toString(),
          requestNumber,
          status: collectionRequest.status,
          paymentStatus: collectionRequest.paymentStatus,
          estimatedTotalFee,
          currency: collectionRequest.estimatedTotalFeeCurrency,
        },
      });
    } catch (error) {
      if (uploadedImageIds.length > 0) {
        const gridFsBucket = new GridFSBucket(mongoClient.db(), { bucketName: "wasteRequestImages" });
        await Promise.allSettled(uploadedImageIds.map((id) => gridFsBucket.delete(new ObjectId(id))));
      }
      console.error("Failed to create customer collection request.", error);
      response.status(503).json({ message: "Your collection request could not be saved. Please try again." });
    }
  },
);

app.get("/api/customer/dashboard/overview", requireRole("customer"), async (request, response) => {
  response.set("Cache-Control", "no-store");

  try {
    const customerId = request.authUser.id;
    const ownerIds = [customerId];
    if (ObjectId.isValid(customerId)) ownerIds.push(new ObjectId(customerId));

    const customerFilter = {
      $or: [
        { customerId: { $in: ownerIds } },
        { userId: { $in: ownerIds } },
        { customer_id: { $in: ownerIds } },
        { "customer.id": { $in: ownerIds } },
        { "customer._id": { $in: ownerIds } },
      ],
    };
    // Customer requests use the shared collectionRequests collection; the owner filter comes only from the verified JWT.
    const records = await mongoClient
      .db()
      .collection("collectionRequests")
      .find(customerFilter)
      .project({
        referenceNumber: 1,
        requestNumber: 1,
        trackingId: 1,
        items: 1,
        pickup: 1,
        categoryName: 1,
        wasteCategory: 1,
        category: 1,
        wasteType: 1,
        status: 1,
        requestStatus: 1,
        collectionStatus: 1,
        createdAt: 1,
        scheduledDate: 1,
        pickupDate: 1,
        collectionDate: 1,
        preferredDate: 1,
        collectedWeightKg: 1,
        actualWeightKg: 1,
        totalWeightKg: 1,
        weightKg: 1,
        wasteWeightKg: 1,
        collectedWeight: 1,
        weight: 1,
        paymentStatus: 1,
        isPaid: 1,
        amountPaid: 1,
        paidAmount: 1,
        totalAmountPaid: 1,
        paymentAmount: 1,
        feePaid: 1,
        amount: 1,
        payment: 1,
        paymentCurrency: 1,
        currency: 1,
      })
      .sort({ createdAt: -1 })
      .toArray();

    const statusOverview = { pending: 0, scheduled: 0, completed: 0, other: 0 };
    let totalWasteCollectedKg = 0;
    let totalAmountPaid = 0;
    const paidCurrencies = new Set();

    for (const record of records) {
      const bucket = requestBucket(requestStatus(record));
      statusOverview[bucket] += 1;

      if (bucket === "completed") {
        totalWasteCollectedKg += numericAmount(
          record.collectedWeightKg,
          record.actualWeightKg,
          record.totalWeightKg,
          record.weightKg,
          record.wasteWeightKg,
          record.collectedWeight,
          record.weight,
        );
      }

      const paymentStatus = firstText(record.paymentStatus, record.payment?.status).toLowerCase();
      if (record.isPaid === true || ["paid", "succeeded", "captured", "complete", "completed"].includes(paymentStatus)) {
        totalAmountPaid += numericAmount(
          record.amountPaid,
          record.paidAmount,
          record.totalAmountPaid,
          record.paymentAmount,
          record.feePaid,
          record.payment?.amount,
          record.amount,
        );
        const currency = firstText(record.paymentCurrency, record.currency, record.payment?.currency);
        if (currency) paidCurrencies.add(currency);
      }
    }

    response.json({
      stats: {
        totalRequests: records.length,
        pendingRequests: statusOverview.pending,
        scheduledPickups: statusOverview.scheduled,
        completedCollections: statusOverview.completed,
        totalWasteCollectedKg,
        totalAmountPaid,
        currency: paidCurrencies.size === 1 ? [...paidCurrencies][0] : null,
      },
      statusOverview,
      recentRequests: records.slice(0, 6).map(toCustomerRequest),
    });
  } catch (error) {
    console.error("Failed to load customer dashboard overview.", error);
    response.status(503).json({ message: "Your dashboard is temporarily unavailable." });
  }
});

app.get("/api/private/me", requireAuth, (request, response) => {
  response.set("Cache-Control", "no-store");
  response.json({ user: request.authUser });
});

// Keep private API namespaces protected as domain routes are added.
app.use("/api/customer", requireRole("customer"));
app.use("/api/operator", requireRole("operator"));
app.use("/api/admin", requireRole("admin"));

await mongoClient.connect();

app.listen(port, () => {
  console.log(`Greenloop API listening on port ${port}`);
});
