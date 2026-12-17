import "dotenv/config";
import cors from "cors";
import express from "express";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { toNodeHandler } from "better-auth/node";
import { MongoClient, ObjectId } from "mongodb";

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
  return typeof category === "string" ? category : firstText(category?.name, category?.categoryName);
}

function requestDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toCustomerRequest(request) {
  const createdAt = requestDate(request.createdAt);
  const pickupDate = requestDate(request.scheduledDate ?? request.pickupDate ?? request.collectionDate ?? request.preferredDate);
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

    request.authUser = { id: payload.sub, role };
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
