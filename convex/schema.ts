import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  ...authTables,

  // Autonomous agents that can schedule work.
  agents: defineTable({
    userId: v.id("users"), // owner
    name: v.optional(v.string()),
    apiKey: v.string(), // for authenticating requests
  })
    .index("userId", ["userId"])
    .index("apiKey", ["apiKey"]),

  // Securely stored user credentials for third party APIs.
  userCredentials: defineTable({
    userId: v.id("users"),
    // A user-friendly name, e.g., "Personal Twitter" or "Work Google Calendar"
    name: v.string(),
    // e.g. "twitter", "slack", etc.
    integration: v.string(),
    // Encrypted JSON blob containing accessToken, refreshToken, expiry, etc.
    encryptedCredentials: v.bytes(),
    isRevoked: v.optional(v.boolean()),
  })
    // A more useful index for finding all of a user's accounts for a service
    .index("user_integration", ["userId", "integration"]),

  // Registered actions for agents to perform.
  actions: defineTable(
    v.union(
      v.object({
        type: v.literal("http"),
        agentId: v.id("agents"),
        url: v.string(),
        method: v.string(), // "GET", "POST", etc.
        headersTemplate: v.optional(v.string()), // JSON string
        bodyTemplate: v.optional(v.string()),
      }),
      v.object({
        type: v.literal("tweet"),
        agentId: v.id("agents"),
        credentialsId: v.id("userCredentials"),
        bodyTemplate: v.string(),
      })
    )
  ).index("agentId", ["agentId"]),

  // Registered jobs for agents to perform actions on a schedule.
  jobs: defineTable({
    agentId: v.id("agents"),
    // This name is unrelated to the name of the actual cron itself. The latter
    // is an optional unique identifier across all crons whereas the name in
    // this table is just a convenient per-user name for showing in their UI.
    name: v.optional(v.string()),
    actionId: v.id("actions"),
    cronspec: v.string(),
    cronId: v.optional(v.string()),
  }).index("agentId", ["agentId"]),

  // Logs from performed actions.
  actionLogs: defineTable({
    agentId: v.id("agents"),
    actionId: v.id("actions"),
    status: v.string(), // "success" or "failure"
    log: v.string(),
  }).index("agentId", ["agentId"]),
});
