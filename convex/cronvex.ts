// Main service code for Cronvex which users user space crons to send recurring
// http requests on a cron schedule.

import { getAuthUserId } from "@convex-dev/auth/server";
import { Crons } from "@convex-dev/crons";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";

import { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  mutation,
  MutationCtx,
  query,
  QueryCtx,
} from "./_generated/server";

const crons = new Crons(components.crons);

const validateHeaders = (headers?: string) => {
  if (headers) {
    try {
      new Headers(JSON.parse(headers));
    } catch (error) {
      console.error(error);
      throw new Error("Invalid headers format");
    }
  }
};

export const registerJob = mutation({
  args: {
    url: v.string(),
    cronspec: v.string(),
    name: v.optional(v.string()),
    method: v.string(),
    headers: v.optional(v.string()),
    body: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthenticatedUserId(ctx);
    validateHeaders(args.headers);

    const { url, name, method, headers, body } = args;
    const jobId = await ctx.db.insert("jobs", {
      userId,
      url,
      name,
      method,
      headers,
      body,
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
  },
});

export const deleteJobs = mutation({
  args: {
    ids: v.array(v.id("jobs")),
  },
  handler: async (ctx, args) => {
    const userId = await getAuthenticatedUserId(ctx);
    for (const id of args.ids) {
      await deleteJob(ctx, { id, userId });
    }
  },
});

async function deleteJob(
  ctx: MutationCtx,
  args: { id: Id<"jobs">; userId: Id<"users"> }
) {
  const job = await ctx.db.get(args.id);
  if (!job) {
    throw new Error("Job not found");
  }
  if (job.userId !== args.userId) {
    throw new Error("User not authorized to delete job");
  }
  if (!job.cronId) {
    throw new Error("Cron not found");
  }
  await crons.delete(ctx, { id: job.cronId });
  await ctx.db.delete(args.id);
}

export type JobWithCron = {
  _id: Id<"jobs">;
  _creationTime: number;
  userId: Id<"users">;
  name?: string | undefined;
  url: string;
  method: string;
  headers?: string | undefined;
  body?: string | undefined;
  cronId?: string | undefined;
  cronspec?: string;
};

export const listJobs = query({
  handler: async (ctx) => {
    const userId = await getAuthenticatedUserId(ctx);
    const jobs = await ctx.db
      .query("jobs")
      .withIndex("userId", (q) => q.eq("userId", userId))
      .collect();
    return Promise.all(jobs.map((job) => augmentJobWithCron(ctx, job)));
  },
});

async function augmentJobWithCron(ctx: QueryCtx, job: JobWithCron) {
  if (!job.cronId) {
    throw new Error("Cron not found for job");
  }
  const cron = await crons.get(ctx, { id: job.cronId });
  if (!cron) {
    throw new Error("Cron not found");
  }
  if (cron.schedule.kind !== "cron") {
    throw new Error("Expected cron schedule");
  }
  return { ...job, cronspec: cron.schedule.cronspec };
}

export const callWebhook = internalMutation({
  args: {
    id: v.id("jobs"),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (!job) {
      throw new Error("Job not found");
    }
    await ctx.scheduler.runAfter(0, internal.cronvex.fetcher, {
      userId: job.userId,
      url: job.url,
      method: job.method,
      headers: job.headers,
      body: job.body,
    });
  },
});

const buildFetchOptions = (method: string, headers?: string, body?: string) => {
  const fetchOptions: RequestInit = { method };
  if (headers) {
    fetchOptions.headers = new Headers(JSON.parse(headers));
  }
  if (body) {
    fetchOptions.body = body;
  }
  return fetchOptions;
};

const performFetch = async (url: string, options: RequestInit) => {
  try {
    const response = await fetch(url, options);
    const responseBody = await response.text();
    return { status: response.status, body: responseBody, error: null };
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown fetch error";
    return { status: 500, body: `Fetch error: ${errorMessage}`, error };
  }
};

export const fetcher = internalAction({
  args: {
    userId: v.id("users"),
    url: v.string(),
    method: v.string(),
    headers: v.optional(v.string()),
    body: v.optional(v.string()),
  },
  handler: async (ctx, { userId, url, method, headers, body }) => {
    const fetchOptions = buildFetchOptions(method, headers, body);
    const { status, body: responseBody } = await performFetch(
      url,
      fetchOptions
    );

    await ctx.runMutation(internal.cronvex.log, {
      userId,
      url,
      method,
      headers,
      body,
      status,
      response: responseBody,
    });
  },
});

export const log = internalMutation({
  args: {
    userId: v.id("users"),
    url: v.string(),
    method: v.string(),
    headers: v.optional(v.string()),
    body: v.optional(v.string()),
    status: v.float64(),
    response: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("weblogs", args);
  },
});

export const tailLogs = query({
  handler: async (ctx) => {
    const userId = await getAuthenticatedUserId(ctx);
    return ctx.db
      .query("weblogs")
      .withIndex("userId", (q) => q.eq("userId", userId))
      .order("desc")
      .take(10);
  },
});

async function getAuthenticatedUserId(
  ctx: QueryCtx | MutationCtx
): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) {
    throw new Error("User not authenticated");
  }
  return userId;
}
