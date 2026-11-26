import Anthropic from "@anthropic-ai/sdk";

export const anthropic = new Anthropic();

export const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
