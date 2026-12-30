/** One place that turns a bot name into a player. "-old" picks the original bot for before/after tests. */
import type { OnePieceBotAgent } from "../bot-strategies.ts";
import { agentFor, type PlayPolicy } from "./playbook.ts";
import { createSearchAgent, DEFAULT_SEARCH, type SearchOptions } from "./search-agent.ts";
import { createClassicSearchAgent } from "./search-agent-classic.ts";

export type BotName = "fast" | "deep" | "fast-old" | "deep-old";

export function makeBot(bot: string, leader: string, budget: number, policy?: PlayPolicy | null, search?: Partial<SearchOptions>): OnePieceBotAgent {
  const old = bot.endsWith("-old");
  const base = agentFor(leader, old ? { ...(policy ?? {}), brain: "classic" } : policy);
  if (!bot.startsWith("deep")) return base;
  return old ? createClassicSearchAgent("deep-old", { budget, rollout: base })
    : createSearchAgent("deep", { ...DEFAULT_SEARCH, budget, rollout: base, ...(search ?? {}) });
}
