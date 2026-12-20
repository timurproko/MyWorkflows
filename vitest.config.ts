import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node", env: { DELIVERY_BASE_BRANCH: "develop" }, include: ["test/**/*.test.ts"], sequence: { concurrent: false },
    // Many tests drive real Git in temporary repositories. Windows starts each Git process slowly enough that such a
    // test takes 5 to 15 s there, past Vitest's 5 s default. A test cut off at its limit keeps running Git in the
    // background, so its afterEach then fails with EBUSY removing the folder that Git still has open.
    testTimeout: 60_000,
  },
});
