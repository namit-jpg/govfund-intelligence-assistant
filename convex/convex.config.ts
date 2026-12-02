import { defineApp } from "convex/server";
import staticHosting from "@convex-dev/static-hosting/convex.config";

// The REST API keeps its original root paths (/health, /analytics/..., /watchlists, ...)
// in convex/http.ts; the web portal in web/ is served by the static hosting component
// through registerStaticRoutes() as the catch-all.
const app = defineApp();
app.use(staticHosting);

export default app;
