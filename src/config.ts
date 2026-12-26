export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL || "",
  dataDir: process.env.PGLITE_DIR ?? ".data/pg",
  simStepSeconds: Number(process.env.SIM_STEP_SECONDS ?? 20),
  enforceOpenHours: process.env.ENFORCE_OPEN_HOURS === "true",
  /** Model-backed chat turns per day across all users; after that the free planner answers. Caps API spend. */
  chatPerMinute: Number(process.env.CHAT_PER_MINUTE ?? 120),
  llmDailyTurns: Number(process.env.LLM_DAILY_TURNS ?? 600),
  confirmationTtlSeconds: Number(process.env.CONFIRMATION_TTL_SECONDS ?? 600),
  highValueThreshold: 2000,
};
