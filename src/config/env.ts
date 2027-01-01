import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_BASE_URL: z.string().url(),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  ENCRYPTION_KEY: z.string().min(1),
  // TODO: Add real Amazon app credentials in .env before connecting live seller accounts.
  AMAZON_LWA_CLIENT_ID: z.string().min(1),
  AMAZON_LWA_CLIENT_SECRET: z.string().min(1),
  AMAZON_APP_ID: z.string().min(1),
  AMAZON_AUTH_BASE_URL: z.string().url().default("https://sellercentral.amazon.com"),
  AMAZON_LWA_TOKEN_URL: z.string().url().default("https://api.amazon.com/auth/o2/token"),
  AMAZON_SP_API_REGION: z.enum(["NA", "EU", "FE"]).default("NA"),
  AMAZON_ADS_CLIENT_ID: z.string().optional(),
  AMAZON_ADS_CLIENT_SECRET: z.string().optional(),
  AMAZON_ADS_REDIRECT_URI: z.string().optional(),
  AMAZON_ADS_REGION: z.enum(["NA", "EU", "FE"]).default("NA"),
  SP_API_LWA_CLIENT_ID: z.string().optional(),
  SP_API_LWA_CLIENT_SECRET: z.string().optional(),
  SP_API_APPLICATION_ID: z.string().optional(),
  SP_API_REGION: z.enum(["NA", "EU", "FE"]).optional(),
  SP_API_MARKETPLACE_ID: z.string().default("A21TJRUUN4KGV"),
  SP_API_REDIRECT_URI: z.string().optional(),
  SP_API_REFRESH_TOKEN: z.string().optional(),
  SP_API_AMAZON_SELLER_ID: z.string().optional(),
  SP_API_TOKEN_ENCRYPTION_KEY: z.string().optional(),
  SP_API_AWS_ACCESS_KEY_ID: z.string().optional(),
  SP_API_AWS_SECRET_ACCESS_KEY: z.string().optional(),
  SP_API_AWS_SESSION_TOKEN: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  // Founder login. Login stays OFF until APP_PASSWORD is set. AUTH_SECRET is an optional extra
  // random string mixed into the token signing key.
  APP_PASSWORD: z.string().optional(),
  AUTH_SECRET: z.string().optional(),
  // AI Gateway: only used when a seller explicitly enables AI calls in settings (default OFF).
  // Provider: OpenAI (Chat Completions API). If OpenAI ever rejects OPENAI_MODEL with
  // "model not found," check the exact current model id at platform.openai.com and update this.
  OPENAI_API_KEY: z.string().optional(),
  // Image generation uses a different OpenAI endpoint (Images API) and model family than the chat/
  // vision models above -- added 2026-10-15 for the Competitor Benchmark Tool's Stage 2 AI image
  // mockups (see ai-gateway.service.ts's generateAiImageResponse). "gpt-image-1" is OpenAI's current
  // general-purpose image model; override here if the account uses a different one.
  OPENAI_IMAGE_MODEL: z.string().min(1).default("gpt-image-1"),
  OPENAI_MODEL: z.string().min(1).default("gpt-5.6-luna"),
  // Vision (image-input) judging added 2026-10-05 for the Listing Optimizer's automatic
  // lifestyle-photo / image-quality rubric. Defaults to OPENAI_MODEL itself (most current chat
  // models accept image content parts under the same model id) -- set this separately only if
  // OPENAI_MODEL ever stops accepting image input and a dedicated vision model id is needed.
  OPENAI_VISION_MODEL: z.string().min(1).optional(),
  // --- Optional vars used by specific modules (safe to omit) ---
  DB_CACHE_MS: z.coerce.number().int().nonnegative().optional(),
  FONTCONFIG_FILE: z.string().optional(),
  INSTAGRAM_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_GRAPH_VERSION: z.string().optional(),
  INSTAGRAM_PUBLISH_ENABLED: z.string().optional(),
  INSTAGRAM_USER_ID: z.string().optional(),
  SETTLEMENT_FEE_LEARNING: z.string().optional(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error("Invalid environment variables:");
  console.error(parsedEnv.error.flatten().fieldErrors);
  throw new Error("Environment validation failed. Check your .env file.");
}

export const env = parsedEnv.data;
