import { defineConfig } from "cf/config";

export default defineConfig({
  accountId: "dc71e29616572418b1671b2b297fafab",
  worker: {
    name: "chop-counter",
    compatibilityDate: "2026-12-13",
    domains: ["chop.usdollar.win"],
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "single-page-application",
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
  },
});
