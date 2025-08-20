import { openai } from "@ai-sdk/openai";
import { Agent } from "@convex-dev/agents";
import { v } from "convex/values";
import { components } from "./_generated/api";
import { action } from "./_generated/server";

// =================================================================================================
// 1. Planner Agent - The "Frontal Lobe" of the society.
// =================================================================================================

export const plannerAgent = new Agent(components.agent, {
  name: "PlannerAgent",
  chat: openai.chat("gpt-4o-mini"),
  instructions:
    "You are the master planner in a society of agents. " +
    "Your job is to understand the user's high-level goal, " +
    "break it down into concrete steps, and delegate those steps to the appropriate specialist agent. " +
    "Always confirm with the user before delegating a task.",
  tools: {
    // We will add a 'delegateTask' tool here later.
  },
});

// =================================================================================================
// 2. Scheduler Agent - The time and scheduling specialist.
// =================================================================================================

// Placeholder for the actual tool implementation which we will refactor from cronvex.ts
const scheduleHttpActionTool = {
  description:
    "Schedules a recurring HTTP request. Can be used to monitor websites or call webhooks.",
  parameters: {
    name: v.string(),
    cronspec: v.string(),
    url: v.string(),
    method: v.string(),
    headersTemplate: v.optional(v.string()),
    bodyTemplate: v.optional(v.string()),
  },
  run: async (ctx: any, args: any) => {
    // In the next step, this will call:
    // await ctx.runMutation(internal.cronvex.internalScheduleHttp, args);
    return "Placeholder: HTTP Action Scheduled.";
  },
};

export const schedulerAgent = new Agent(components.agent, {
  name: "SchedulerAgent",
  chat: openai.chat("gpt-4o-mini"),
  instructions:
    "You are an expert at scheduling tasks. " +
    "You understand natural language time descriptions (e.g., 'every 5 minutes') and can convert them to cronspecs. " +
    "Use your tools to schedule, list, and delete jobs based on the planner's instructions.",
  tools: {
    scheduleHttpAction: scheduleHttpActionTool,
    // We will add tools for tweeting, listing jobs, and deleting jobs here.
  },
});

// =================================================================================================
// 3. Agent Action Entrypoints - How the outside world interacts with the agents.
// =================================================================================================

export const chat = action({
  args: {
    threadId: v.optional(v.string()),
    prompt: v.string(),
  },
  handler: async (ctx, { threadId, prompt }) => {
    let thread;
    if (threadId === undefined) {
      const { thread: newThread } = await plannerAgent.createThread(ctx);
      thread = newThread;
    } else {
      const { thread: existingThread } = await plannerAgent.continueThread(
        ctx,
        {
          threadId,
        }
      );
      thread = existingThread;
    }

    const { text } = await thread.generateText({ prompt });
    return { threadId: thread.threadId, text };
  },
});
