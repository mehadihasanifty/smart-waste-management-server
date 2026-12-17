import "dotenv/config";
import cors from "cors";
import express from "express";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { toNodeHandler } from "better-auth/node";
import { MongoClient } from "mongodb";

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
