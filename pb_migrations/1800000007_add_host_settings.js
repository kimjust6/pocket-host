/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const hostSettings = new Collection({
      name: "host_settings",
      type: "base",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: "maxCrashRetries",
          type: "number",
          min: 0,
          max: 100,
          onlyInt: true,
        },
        {
          name: "created",
          type: "autodate",
          onCreate: true,
          onUpdate: false,
        },
        {
          name: "updated",
          type: "autodate",
          onCreate: true,
          onUpdate: true,
        },
      ],
    });
    app.save(hostSettings);
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId("host_settings");
      if (col) app.delete(col);
    } catch (_) {}
  }
);
