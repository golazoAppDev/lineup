import OpenAI from "openai";

/** Any OpenAI-compatible server works. Defaults to a local LM Studio. */
export const MODEL = process.env.LINEUP_MODEL ?? "gemma-4-e4b";
export const client = new OpenAI({
  baseURL: process.env.LINEUP_BASE_URL ?? "http://127.0.0.1:1234/v1",
  apiKey: process.env.LINEUP_API_KEY ?? "local",
  timeout: 120_000,
});
