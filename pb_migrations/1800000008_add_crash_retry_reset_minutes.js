/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId("host_settings");
    if (!col) return;
    col.fields.add(
      new NumberField({
        name: "crashRetryResetMinutes",
        min: 0,
        max: 10080,
        onlyInt: true,
      })
    );
    app.save(col);
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId("host_settings");
      if (!col) return;
      col.fields.removeByName("crashRetryResetMinutes");
      app.save(col);
    } catch (_) {}
  }
);
