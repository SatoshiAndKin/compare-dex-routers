type FeatureFlag = "curve_enabled" | "metrics_endpoint" | "amount_flow_exact_output";

const FLAGS: Record<FeatureFlag, boolean> = {
  curve_enabled: process.env.CURVE_ENABLED !== "false",
  amount_flow_exact_output: process.env.FLASHPROFITS_AMOUNT_FLOW_EXACT_OUTPUT === "true",
  metrics_endpoint: process.env.METRICS_ENABLED !== "false",
};

export function isEnabled(flag: FeatureFlag): boolean {
  return FLAGS[flag] ?? false;
}

export function getAllFlags(): Record<string, boolean> {
  return { ...FLAGS };
}
