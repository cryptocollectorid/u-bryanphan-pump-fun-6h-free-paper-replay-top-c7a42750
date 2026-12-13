// Entrypoint for the pump.fun 6h free paper replay (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`; the strategy is in strategy.ts and the
// house SDK shim is vendored byte for byte in vendor/makefun-bot.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createBot } from './strategy.ts';

await runBot(createBot());
