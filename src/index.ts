import process from "node:process";
import { detectMissingEnv } from "./util/detectMissingEnv.js";
import { startMainLoop, stopMainLoop } from "./mainLoop.js";

process.on("exit", (code) => {
  if (code > 0) {
    console.error("> About to exit with code:", code);
  } else {
    console.log("> About to exit with code:", code);
  }
});

if (detectMissingEnv().length) {
  detectMissingEnv().forEach((v) => {
    console.error(`💀 Environment variable '${v}' is falsy!`);
  });
  process.exit(1);
}

const gracefulShutdown = (signal?: string, exitCode = 0) => {
  if (signal) console.log(`⏻ Received ${signal}, shutting down gracefully`);

  stopMainLoop()
    .then(() => {
      if (exitCode > 0) {
        process.exit(exitCode);
      }
    })
    .catch((error: unknown) => {
      console.error("💀 Error during graceful shutdown:", error);
      process.exit(1);
    });
};

try {
  startMainLoop({
    onFatal: () => gracefulShutdown(undefined, 1),
  });
} catch (e: unknown) {
  console.error("💀 Main loop crashed:", e);
  gracefulShutdown(undefined, 1);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM")); // Docker stop
process.on("SIGINT", () => gracefulShutdown("SIGINT")); // Ctrl+C
