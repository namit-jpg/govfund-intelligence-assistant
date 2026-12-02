import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// The VM used a systemd timer (deploy/govfund-tracker.timer) to run due trackers.
// Each tracker still decides its own cadence through next_run_at; this just checks hourly.
crons.hourly("run due trackers", { minuteUTC: 15 }, internal.jobs.runDueWatchlists, {});

crons.hourly("mark stale FEC runs", { minuteUTC: 45 }, internal.db.cleanupStaleFecRuns, {});

export default crons;
