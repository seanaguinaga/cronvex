// Main service code for Cronvex which users user space crons to send recurring
// http requests on a cron schedule.

import { Crons } from "@convex-dev/crons";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, query } from "./_generated/server";

const crons = new Crons(components.crons);

// This is the internal implementation that the SchedulerAgent's tool will call.
export const internalScheduleHttp = internalMutation({
  args: {
    // Note: We'd get the agentId from the agent's context, not passed in.
    // This is a simplification for now.
    agentId: v.id("agents"),
    name: v.optional(v.string()),
    cronspec: v.string(),
    url: v.string(),
    method: v.string(),
    headersTemplate: v.optional(v.string()),
    bodyTemplate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // In a real implementation, we'd get the authenticated agentId here
    // const agentId = await getAuthenticatedAgentId(ctx);
    if (args.headersTemplate) {
      new Headers(JSON.parse(args.headersTemplate)); // validate headers
    }
    const actionId = await ctx.db.insert("actions", {
      type: "http",
      agentId: args.agentId,
      url: args.url,
      method: args.method,
      headersTemplate: args.headersTemplate,
      bodyTemplate: args.bodyTemplate,
    });
    const jobId = await ctx.db.insert("jobs", {
      agentId: args.agentId,
      name: args.name,
      actionId,
      cronspec: args.cronspec,
    });
    const cronId = await crons.register(
      ctx,
      {
        kind: "cron",
        cronspec: args.cronspec,
      },
      internal.cronvex.callWebhook,
      { id: jobId }
    );
    await ctx.db.patch(jobId, { cronId });
    return jobId;
  },
});

export const internalDeleteJobs = internalMutation({
  args: {
    // agentId: v.id("agents"),
    jobIds: v.array(v.id("jobs")),
  },
  handler: async (ctx, args) => {
    // const agentId = await getAuthenticatedAgentId(ctx);
    await Promise.all(
      args.jobIds.map(async (id) => {
        const job = await ctx.db.get(id);
        if (job == null) {
          throw new Error("Job not found");
        }
        // if (job.agentId !== agentId) {
        //   throw new Error("Agent not authorized to delete job");
        // }
        if (job.cronId == null) {
          throw new Error("Cron not found");
        }
        await crons.delete(ctx, { id: job.cronId });
        await ctx.db.delete(job.actionId);
        await ctx.db.delete(id);
      })
    );
  },
});

export type JobWithRequest = {
  _id: Id<"jobs">;
  _creationTime: number;
  agentId: Id<"agents">;
  name?: string | undefined;
  actionId: Id<"actions">;
  cronspec: string;
  cronId?: string | undefined;
  request: {
    url: string;
    method: string;
    headersTemplate?: string | undefined;
    bodyTemplate?: string | undefined;
  };
};

export const internalListJobs = query({
  args: {
    // agentId: v.id("agents"),
  },
  handler: async (ctx) => {
    // const agentId = await getAuthenticatedAgentId(ctx);
    const jobs = await ctx.db
      .query("jobs")
      // .withIndex("agentId", (q) => q.eq("agentId", agentId))
      .collect();
    const jobsWithActions: JobWithRequest[] = await Promise.all(
      jobs.map(async (job) => {
        const action = await ctx.db.get(job.actionId);
        if (action === null) {
          throw new Error("Action not found");
        }
        if (action.type !== "http") {
          // This query is specific to HTTP actions for now.
          // A more general implementation would handle all action types.
          return null;
        }
        const { agentId: _, ...rest } = action;
        return {
          ...job,
          request: {
            url: rest.url,
            method: rest.method,
            headersTemplate: rest.headersTemplate,
            bodyTemplate: rest.bodyTemplate,
          },
        };
      })
    );
    return jobsWithActions.filter((j) => j !== null);
  },
});

export const callWebhook = internalMutation({
  args: {
    id: v.id("jobs"),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (job == null) {
      throw new Error("Job not found");
    }
    const action = await ctx.db.get(job.actionId);
    if (action == null) {
      throw new Error("Action not found");
    }
    if (action.type !== "http") {
      throw new Error(`Action type ${action.type} not supported for webhooks.`);
    }
    await ctx.scheduler.runAfter(0, internal.cronvex.fetcher, {
      agentId: job.agentId,
      actionId: job.actionId,
      url: action.url,
      method: action.method,
      headersTemplate: action.headersTemplate,
      bodyTemplate: action.bodyTemplate,
    });
  },
});

export const fetcher = internalAction({
  args: {
    agentId: v.id("agents"),
    actionId: v.id("actions"),
    url: v.string(),
    method: v.string(),
    headersTemplate: v.optional(v.string()),
    bodyTemplate: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { agentId, actionId, url, method, headersTemplate, bodyTemplate }
  ) => {
    const now = new Date().toISOString();
    const headers = headersTemplate
      ? headersTemplate.replaceAll("{{now_iso}}", now)
      : undefined;
    const body = bodyTemplate
      ? bodyTemplate.replaceAll("{{now_iso}}", now)
      : undefined;
    const fetchOptions: RequestInit = {
      method,
    };
    if (headers) {
      fetchOptions.headers = new Headers(JSON.parse(headers));
    }
    if (body) {
      fetchOptions.body = body;
    }

    let response: Response | null = null;
    let responseBody: string = "";
    let responseStatus: number | null = null;

    try {
      response = await fetch(url, fetchOptions);
      responseStatus = response.status;
    } catch (error) {
      responseStatus = 500;
      responseBody =
        error instanceof Error
          ? `Fetch error: ${error.message}`
          : "Unknown fetch error";
    }

    if (response) {
      try {
        responseBody = await response.text();
      } catch (error) {
        responseBody =
          error instanceof Error
            ? `Error reading response text: ${error.message}`
            : "Unknown error reading response text";
      }
    }

    await ctx.runMutation(internal.cronvex.log, {
      agentId,
      actionId,
      status: responseStatus ? "success" : "failure",
      log: responseBody,
    });
  },
});

export const log = internalMutation({
  args: {
    agentId: v.id("agents"),
    actionId: v.id("actions"),
    status: v.string(),
    log: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("actionLogs", {
      agentId: args.agentId,
      actionId: args.actionId,
      status: args.status,
      log: args.log,
    });
  },
});

export const tailLogs = query({
  handler: async (ctx) => {
    // const agentId = await getAuthenticatedAgentId(ctx);
    return await ctx.db
      .query("actionLogs")
      // .withIndex("agentId", (q) => q.eq("agentId", agentId))
      .order("desc")
      .take(10);
  },
});
