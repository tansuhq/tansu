// The smoke test's fixture plugin: one KPI endpoint behind a declarative
// page and a Home widget, and one setting. Synthetic data only.
export default {
  setup(api) {
    api.routes((app) => {
      app.get("/kpi/count", (c) => c.json({ value: 42 }));
    });
  },
};
