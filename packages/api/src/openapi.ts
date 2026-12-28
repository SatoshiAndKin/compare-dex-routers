import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV3,
} from "@asteasolutions/zod-to-openapi";
import type { OpenAPIObject } from "openapi3-ts/oas30";
import { z } from "zod";
import { CoinbaseEstimateSchema, TakerFeePercentSchema } from "./coinbase.js";
import { QuoteResponseSchema } from "./quote-response.js";
import { BlockDetailsSchema, BlockedTokenlistSchema } from "./blocked-tokenlist.js";

import { MAX_FLASHPROFITS_QUOTE_HOPS } from "./quote.js";

extendZodWithOpenApi(z);

const registry = new OpenAPIRegistry();

// --- Reusable parameter schemas ---

const ChainIdParam = z.coerce
  .number()
  .int()
  .openapi({
    param: { name: "chainId", in: "query" },
    description: "Chain ID (1, 8453, 42161, 10, 137, 56, 43114)",
    example: 1,
  });

const AddressSchema = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/)
  .openapi({
    description: "EVM address (0x-prefixed, 40 hex chars)",
    example: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  });

const SlippageBpsParam = z.coerce
  .number()
  .int()
  .min(0)
  .max(10000)
  .default(50)
  .openapi({
    param: { name: "slippageBps", in: "query" },
    description: "Slippage tolerance in basis points",
    example: 50,
  });

const ModeParam = z
  .enum(["exactIn", "exactOut"])
  .default("exactIn")
  .openapi({
    param: { name: "mode", in: "query" },
    description:
      "Quote mode. exactIn: specify input amount, get output amount. exactOut: specify desired output amount, get required input amount.",
  });

const TokenSafetyFilterParam = z.boolean().optional().openapi({
  description: "Set false to include listed tokens and return warnings for affected quotes.",
});

const QuoteQuerySchema = z.object({
  chainId: ChainIdParam,
  from: AddressSchema.openapi({
    param: { name: "from", in: "query" },
    description: "Input token address",
  }),
  to: AddressSchema.openapi({
    param: { name: "to", in: "query" },
    description: "Output token address",
  }),
  amount: z.string().openapi({
    param: { name: "amount", in: "query" },
    description:
      "Human-readable amount. For exactIn: input amount. For exactOut: desired output amount.",
  }),
  slippageBps: SlippageBpsParam,
  reserveAtoms: z.boolean().optional().openapi({
    description:
      "Opt in to retaining one atom of each newly acquired ERC-20 in the Flashprofits execution account. The default is false.",
  }),
  maxHops: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_FLASHPROFITS_QUOTE_HOPS)
    .optional()
    .openapi({
      param: { name: "maxHops", in: "query" },
      description: "Maximum swaps per Flashprofits route on Ethereum. Defaults to 3 when omitted.",
      example: 3,
    }),
  sender: AddressSchema.optional().openapi({
    param: { name: "sender", in: "query" },
    description: "Account bound to execution data. Omit for a preview with no execution data.",
  }),
  approvalOnly: z.boolean().optional().openapi({
    description:
      "With sender, check route allowances and estimate required approval gas without simulating the swap or returning execution data.",
  }),
  approvalSpender: AddressSchema.optional().openapi({
    description: "Keep an existing approval spender for the Flashprofits wallet workflow.",
  }),
  mode: ModeParam,
  provider: z.string().optional().openapi({
    description: "Return and simulate only the named provider.",
  }),
  tokenSafetyFilter: TokenSafetyFilterParam,
});

const TokenMetadataQuerySchema = z.object({
  tokenSafetyFilter: TokenSafetyFilterParam,
  chainId: ChainIdParam,
  address: AddressSchema.openapi({
    param: { name: "address", in: "query" },
    description: "Token contract address",
  }),
});

// --- Response schemas ---

const ErrorSchema = z
  .object({
    error: z.string(),
    code: z.enum(["INVALID_REQUEST", "NOT_FOUND", "UPSTREAM_ERROR", "SHUTTING_DOWN"]),
    requestId: z.string(),
  })
  .openapi("Error");

const UnifiedQuoteSchema = QuoteResponseSchema.openapi("QuoteResponse");

const TokenMetadataSchema = z
  .object({
    name: z.string().openapi({ description: "Token name from ERC-20 name() function" }),
    symbol: z.string().openapi({ description: "Token symbol from ERC-20 symbol() function" }),
    decimals: z
      .number()
      .int()
      .openapi({ description: "Token decimals from ERC-20 decimals() function" }),
  })
  .openapi("TokenMetadata");

const TokenEntrySchema = z
  .object({
    chainId: z.number().int(),
    address: z.string(),
    name: z.string(),
    symbol: z.string(),
    decimals: z.number().int(),
    logoURI: z.string().optional(),
  })
  .openapi("TokenEntry");

const TokenListEntrySchema = z
  .object({
    name: z.string(),
    tokens: z.array(TokenEntrySchema),
    error: z.string().optional().openapi({
      description: "Refresh failure; tokens retain the last valid data when available",
    }),
  })
  .openapi("TokenListEntry");

const TokenListResponseSchema = z
  .object({
    name: z
      .string()
      .openapi({ description: 'Name of the token list (or "Default Tokenlists" if multiple)' }),
    tokenlists: z.array(TokenListEntrySchema),
    tokens: z
      .array(TokenEntrySchema)
      .openapi({ description: "Merged array of all tokens from all default token lists" }),
  })
  .openapi("TokenListResponse");

const BlockedTokenErrorSchema = z
  .object({
    error: z.string(),
    code: z.literal("TOKEN_BLOCKED"),
    requestId: z.string(),
    block: BlockDetailsSchema,
  })
  .openapi("BlockedTokenError");

const AnalyticsSummarySchema = z
  .object({
    totalQuotes: z
      .number()
      .int()
      .openapi({ description: "Total number of quotes tracked since server start" }),
    successRate: z
      .number()
      .openapi({ description: "Fraction of quotes that succeeded (0.0 to 1.0)" }),
    avgDurationMs: z
      .number()
      .int()
      .openapi({ description: "Average quote duration in milliseconds" }),
    topPairs: z.array(z.object({ pair: z.string(), count: z.number().int() })),
    topChains: z.array(z.object({ chainId: z.number().int(), count: z.number().int() })),
  })
  .openapi("AnalyticsSummary");

const ErrorPatternSchema = z.object({
  message: z.string(),
  count: z.number().int(),
  firstSeen: z.string().datetime(),
  lastSeen: z.string().datetime(),
  contexts: z.array(z.string()),
});

const ErrorInsightsSchema = z
  .object({
    patterns: z.array(ErrorPatternSchema),
    totalPatterns: z.number().int(),
    recurringPatterns: z.number().int(),
  })
  .openapi("ErrorInsights");

const DefaultTokenPairSchema = z
  .object({
    from: z.string().openapi({ description: "Default input token address" }),
    to: z.string().openapi({ description: "Default output token address" }),
  })
  .openapi("DefaultTokenPair");

const ConfigSchema = z
  .object({
    flags: z.record(z.string(), z.boolean()),
    nativeAssets: z.record(
      z.string(),
      z.object({
        chainId: z.number().int(),
        address: z.string(),
        name: z.string(),
        symbol: z.string(),
        decimals: z.number().int(),
        wrapped: z.string(),
      })
    ),
    defaultTokens: z
      .record(z.string(), DefaultTokenPairSchema)
      .openapi({ description: "Map of chainId to default token pair" }),
    defillamaWarningBps: z
      .number()
      .int()
      .min(0)
      .max(10000)
      .openapi({ description: "Default DeFiLlama warning threshold in basis points before gas" }),
    walletConnectProjectId: z
      .string()
      .openapi({ description: "WalletConnect project ID (empty string if not configured)" }),
  })
  .openapi("Config");

// --- Helper for JSON responses ---

function jsonContent(schema: z.ZodTypeAny, description: string) {
  return {
    description,
    content: { "application/json": { schema } },
  };
}

function errorResponse(description: string) {
  return jsonContent(ErrorSchema, description);
}

// --- Path registrations ---

registry.registerPath({
  method: "get",
  path: "/health",
  operationId: "getHealth",
  summary: "Health check",
  responses: {
    200: jsonContent(
      z.object({
        status: z.literal("ok"),
        requestId: z.string(),
        flags: z.record(z.string(), z.boolean()),
      }),
      "Server is healthy"
    ),
  },
});

registry.registerPath({
  method: "get",
  path: "/chains",
  operationId: "getChains",
  summary: "List supported chains",
  responses: {
    200: jsonContent(
      z.record(z.string(), z.object({ name: z.string(), alchemySubdomain: z.string() })),
      "Map of chain IDs to chain metadata"
    ),
  },
});

registry.registerPath({
  method: "get",
  path: "/coinbase-estimate",
  operationId: "getCoinbaseEstimate",
  summary: "Estimate a direct Coinbase Advanced trade from public order-book depth",
  request: {
    query: QuoteQuerySchema.omit({
      sender: true,
      slippageBps: true,
      maxHops: true,
      reserveAtoms: true,
      tokenSafetyFilter: true,
    }).extend({
      takerFeePercent: TakerFeePercentSchema.optional().openapi({
        param: { name: "takerFeePercent", in: "query" },
        description:
          "Assumed taker fee as a percentage, e.g. 0.6 means 0.6%. Omit for a before-fee estimate. No Coinbase One rebate is assumed.",
      }),
    }),
  },
  responses: {
    200: jsonContent(
      CoinbaseEstimateSchema.openapi("CoinbaseEstimate"),
      "Indicative exchange estimate or an unavailable reason; excludes transfers and network costs"
    ),
    400: errorResponse("Invalid parameters"),
  },
});

registry.registerPath({
  method: "get",
  path: "/quote",
  operationId: "getQuote",
  summary: "Get provider prices and a recommendation",
  request: { query: QuoteQuerySchema },
  responses: {
    200: jsonContent(
      UnifiedQuoteSchema,
      "Provider price simulations, failures, and recommendation"
    ),
    400: errorResponse("Invalid parameters"),
    403: jsonContent(BlockedTokenErrorSchema, "Input or output token is blocked"),
    500: errorResponse("Quote failed"),
  },
});

registry.registerPath({
  method: "get",
  path: "/tokenlist",
  operationId: "getTokenlist",
  request: { query: z.object({ tokenSafetyFilter: TokenSafetyFilterParam }) },
  summary: "Get the default token list(s)",
  description: "Returns all configured default token lists merged into a single response.",
  responses: {
    200: jsonContent(TokenListResponseSchema, "Token list response"),
    500: errorResponse("Failed to load token list"),
  },
});

registry.registerPath({
  method: "get",
  path: "/flashprofits/flash-accounts",
  operationId: "getFlashAccounts",
  summary: "List Ethereum FlashAccount implementations, current first",
  responses: {
    200: jsonContent(
      z.array(
        z.object({
          version: z.string(),
          address: AddressSchema,
          codeHash: z.string(),
        })
      ),
      "FlashAccount implementations"
    ),
    503: errorResponse("Flashprofits wallet contracts are unavailable"),
  },
});

registry.registerPath({
  method: "post",
  path: "/flashprofits/wallet-contracts/refresh",
  operationId: "refreshFlashprofitsWalletContracts",
  summary: "Refresh the Flashprofits wallet contracts",
  description:
    "Fetches and validates the current deployment data before replacing the one-hour cache.",
  responses: {
    204: { description: "The wallet contracts are up to date" },
    503: errorResponse("Flashprofits wallet contracts are unavailable"),
  },
});

registry.registerPath({
  method: "get",
  path: "/allowed-tokenlist.json",
  operationId: "getAllowedTokenlist",
  summary: "Get the Flashprofits allowed token list",
  description: "Returns eligible assets from the Flashprofits routing graph with token metadata.",
  responses: {
    200: jsonContent(TokenListEntrySchema, "Flashprofits allowed token list"),
    503: errorResponse("No Flashprofits allowed token list is available"),
  },
});

registry.registerPath({
  method: "get",
  path: "/blocked-tokenlist.json",
  operationId: "getBlockedTokenlist",
  summary: "Get the public Flashprofits blocked token list",
  description: "A Token Lists document. Every listed address is blocked on its listed chain.",
  responses: {
    200: jsonContent(BlockedTokenlistSchema, "Flashprofits blocked token list"),
    503: errorResponse("No Flashprofits blocked token list is available"),
  },
});

registry.registerPath({
  method: "get",
  path: "/token-metadata",
  operationId: "getTokenMetadata",
  summary: "Get ERC-20 token metadata from blockchain",
  request: { query: TokenMetadataQuerySchema },
  responses: {
    200: jsonContent(TokenMetadataSchema, "Token metadata retrieved successfully"),
    400: errorResponse(
      "Invalid parameters (missing/invalid chainId or address, unsupported chain)"
    ),
    403: jsonContent(BlockedTokenErrorSchema, "Token is blocked"),
    404: errorResponse("Not a valid ERC-20 token (EOA or non-ERC-20 contract)"),
    500: errorResponse("RPC error or timeout"),
  },
});

registry.registerPath({
  method: "get",
  path: "/analytics",
  operationId: "getAnalytics",
  summary: "Get analytics summary",
  description: "Returns in-memory analytics about quotes processed since server start.",
  responses: {
    200: jsonContent(AnalyticsSummarySchema, "Analytics summary"),
  },
});

registry.registerPath({
  method: "get",
  path: "/errors",
  operationId: "getErrors",
  summary: "Get error insights",
  description: "Returns aggregated error patterns observed since server start.",
  responses: {
    200: jsonContent(ErrorInsightsSchema, "Error insights"),
  },
});

registry.registerPath({
  method: "get",
  path: "/metrics",
  operationId: "getMetrics",
  summary: "Prometheus metrics",
  description:
    "Returns Prometheus-compatible metrics in text exposition format. Requires metrics_endpoint feature flag to be enabled.",
  responses: {
    200: {
      description: "Prometheus metrics text",
      content: {
        "text/plain": {
          schema: z.string().openapi({
            example:
              '# HELP http_requests_total Total HTTP requests\n# TYPE http_requests_total counter\nhttp_requests_total{path="/quote",error="false"} 42',
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/config",
  operationId: "getConfig",
  summary: "Get server configuration",
  description:
    "Returns default token pairs, the DeFiLlama warning threshold, and the WalletConnect project ID.",
  responses: {
    200: jsonContent(ConfigSchema, "Server configuration"),
  },
});

// --- Generator ---

const generator = new OpenApiGeneratorV3(registry.definitions);

export const openapiDocument: OpenAPIObject = generator.generateDocument({
  openapi: "3.0.3",
  info: {
    title: "Compare DEX Routers API",
    version: "1.0.0",
    description:
      "Unified provider quotes, price simulations, and recommendations powered by Spandex.",
  },
  servers: [{ url: "./" }],
});

// Every HTTP operation can be rejected when the process is draining.
for (const path of Object.values(openapiDocument.paths)) {
  if (!path) continue;
  for (const method of ["get", "post", "put", "patch", "delete", "options", "head"] as const) {
    const operation = path[method];
    if (operation)
      operation.responses["503"] ??= {
        description: "Server is shutting down; retry on an available instance",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      };
  }
}
