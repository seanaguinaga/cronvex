import agent from "@convex-dev/agent/convex.config";
import crons from "@convex-dev/crons/convex.config";
import { defineApp } from "convex/server";

const app = defineApp();
app.use(crons, { name: "crons" });
app.use(agent);

export default app;
