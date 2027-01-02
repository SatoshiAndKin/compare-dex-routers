import { z } from "zod";
import { BlockDetailsSchema } from "./blocked-tokenlist.js";
import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";

extendZodWithOpenApi(z);

const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/);
const quantity = z.string().regex(/^\d+$/);
const nativeValue = z.string().nullable();
const storageKey = z.string().regex(/^0x[a-fA-F0-9]{64}$/);

const UsdConversionSchema = z.object({
  native_price_usd: z.string(),
  source: z.literal("defillama"),
  updated_at: z.number().int(),
});
export type UsdConversion = z.infer<typeof UsdConversionSchema>;

const QuoteSchema = z.object({
  chainId: z.number().int(),
  from: address,
  from_symbol: z.string(),
  to: address,
  to_symbol: z.string(),
  amount: z.string(),
  input_amount: z.string(),
  output_amount: z.string(),
  input_amount_raw: quantity,
  output_amount_raw: quantity,
  quoted_output_amount: z.string().optional(),
  quoted_output_amount_raw: quantity.optional(),
  max_input_amount: z.string().optional().describe("Maximum token spend for Exact Output"),
  max_input_amount_raw: quantity.optional(),
  mode: z.enum(["exactIn", "exactOut"]),
  provider: z.string(),
  quote_block: z
    .object({
      number: quantity,
      timestamp: z.number().int().nonnegative(),
      source: z.enum(["provider", "reference"]),
    })
    .optional()
    .describe(
      "Provider pricing block, or the chain head observed when requesting quotes. Timestamp in Unix seconds."
    ),
  slippage_bps: z.number().int().min(0).max(10000),
  sender: address.nullable(),
  simulation_status: z.enum(["succeeded", "failed", "not_run"]),
  simulation_reason: z.string().nullable(),
  execution: z
    .object({
      to: address,
      data: z.string().regex(/^0x(?:[a-fA-F0-9]{2})*$/),
      value: quantity,
      approval: z.object({ token: address, spender: address }).nullable(),
      deadline_block: z.number().int().positive().optional(),
      deadline_timestamp: z.number().int().positive().optional(),
      approval_reset: z.literal(true).optional(),
      access_list: z
        .object({
          entries: z.array(z.object({ address, storageKeys: z.array(storageKey) })).min(1),
          gas_limit: quantity,
        })
        .optional()
        .describe("Access list and gas limit verified for the selected swap transaction."),
      wallet_simulation: z
        .object({ effects: z.string(), gas: quantity, gas_price: quantity })
        .optional(),
    })
    .nullable(),
  wallet_setup: z
    .object({
      to: address,
      data: z.string().regex(/^0x(?:[a-f0-9]{2})*$/i),
      contract: z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("shared"),
          label: z.string(),
          address,
          code_hash: z.string().regex(/^0x[a-f0-9]{64}$/i),
          deployer_code_hash: z.string().regex(/^0x[a-f0-9]{64}$/i),
        }),
        z.object({
          kind: z.literal("executor"),
          address,
          code_hash: z.string().regex(/^0x[a-f0-9]{64}$/i),
        }),
        z.object({
          kind: z.literal("permit2"),
          step: z.enum(["reset", "token", "router"]),
          token: address,
          spender: address,
          amount: quantity,
          deadline: z.number().int().positive(),
        }),
      ]),
    })
    .optional(),
  wallet_setup_error: z.string().optional(),
  route: z
    .object({
      nodes: z.array(z.object({ address, symbol: z.string().optional() })),
      edges: z.array(
        z.object({
          source: address,
          target: address,
          address: address.optional(),
          key: z.string(),
          value: z.number(),
        })
      ),
    })
    .nullable(),
  blocked_tokens: z.array(BlockDetailsSchema).optional(),
  gas_used: quantity.nullable().describe("Swap execution gas units, excluding approvals"),
  access_list_comparison: z
    .object({
      block_number: quantity,
      without_access_list_gas: quantity,
      with_access_list_gas: quantity,
      generated_access_list_gas: quantity.nullable(),
      variant: z.enum(["generated", "trimmed", "addresses_only"]),
    })
    .nullable()
    .optional()
    .describe(
      "Matched Ethereum wallet swap gas comparison. Null when no comparison could be verified."
    ),
  approval_gas_used: quantity
    .nullable()
    .describe("Remaining approval gas units; zero when unnecessary, null when unknown"),
  setup_gas_used: quantity
    .nullable()
    .optional()
    .describe(
      "Gas units for required wallet setup when the first trade is simulated, or the next setup step when only that step can be estimated"
    ),
  setup_gas_cost_native: nativeValue.optional(),
  setup_gas_cost_usd: nativeValue.optional(),
  approval_gas_cost_native: nativeValue,
  gas_price_gwei: nativeValue,
  native_currency: z.string(),
  gas_cost_native: nativeValue.describe(
    "Estimated swap and required trade approval gas cost in native currency. Wallet setup cost is separate."
  ),
  trade_value_native: nativeValue,
  net_value_native: nativeValue.describe(
    "Input cost or output value adjusted for swap and required trade approval gas"
  ),
  gas_cost_usd: nativeValue,
  approval_gas_cost_usd: nativeValue,
  trade_value_usd: nativeValue,
  net_value_usd: nativeValue.describe(
    "USD display of the value adjusted for swap and required trade approval gas"
  ),
  defillama_price_check: z
    .object({
      worse_than_reference: z.boolean(),
      shortfall_bps: z
        .number()
        .int()
        .min(0)
        .max(10000)
        .describe("Shortfall in basis points, rounded down"),
      shortfall_usd: z.string().describe("Exact USD shortfall from the same token prices, or zero"),
    })
    .nullable()
    .optional()
    .describe("Trade value shortfall versus DeFiLlama token prices, before gas"),
});

const ProviderFailureSchema = z.object({
  provider: z.string(),
  stage: z.enum(["quote", "simulation"]),
  error: z.object({
    name: z.string(),
    message: z.string(),
    code: z.union([z.string(), z.number()]).nullable(),
    cause: z.unknown().nullable(),
    details: z.unknown().nullable(),
  }),
});

export const QuoteResponseSchema = z.object({
  quotes: z.array(QuoteSchema.openapi("Quote")),
  failures: z.array(ProviderFailureSchema),
  recommendation: z.string().nullable(),
  recommendation_reason: z.string(),
  recommendation_basis: z.enum(["gas_adjusted", "raw_amount", "none"]),
  gas_adjusted_rate: z
    .object({
      native_raw_per_token: z.string().regex(/^[1-9]\d*$/),
      native_decimals: z.number().int().min(0),
      token_decimals: z.number().int().min(0),
    })
    .optional()
    .describe(
      "Native valuation of one output token (exact input) or one input token (target output), available when at least one route has comparable gas"
    ),
  simulation_basis: z.literal("wallet_balance"),
  simulation_account: address,
  wallet_readiness: z.literal("unchecked"),
  gas_price_gwei: nativeValue,
  native_currency: z.string(),
  usd_conversion: UsdConversionSchema.nullable().describe(
    "Display-only native currency to USD conversion; timestamp in Unix seconds"
  ),
  mode: z.enum(["exactIn", "exactOut"]),
});

export type QuoteResult = z.infer<typeof QuoteSchema>;
export type QuoteResponse = z.infer<typeof QuoteResponseSchema>;
export type ProviderFailure = z.infer<typeof ProviderFailureSchema>;
