import type { ConnectorEnvironment } from "./src/environment.js";

declare global {
  namespace NodeJS {
    interface ProcessEnv extends ConnectorEnvironment {
      // Set by the container image, so it isn't part of ConnectorEnvironment.
      NODE_ENV: "development" | "test" | "production";
    }
  }
}
