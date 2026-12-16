/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const npmSettings = new Collection({
      name: "npm_settings",
      type: "base",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: "url",
          type: "text",
          max: 500,
        },
        {
          name: "identity",
          type: "text",
          max: 200,
        },
        {
          name: "secret",
          type: "text",
          max: 500,
        },
        {
          name: "forwardHost",
          type: "text",
          max: 255,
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
    app.save(npmSettings);

    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.add(
      new Field({
        name: "npmProxyHostId",
        type: "number",
        onlyInt: true,
      })
    );
    instances.fields.add(
      new Field({
        name: "npmDomain",
        type: "text",
        max: 255,
      })
    );
    app.save(instances);
  },
  (app) => {
    try {
      const instances = app.findCollectionByNameOrId("instances");
      instances.fields.removeByName("npmProxyHostId");
      instances.fields.removeByName("npmDomain");
      app.save(instances);
    } catch (_) {}

    try {
      const col = app.findCollectionByNameOrId("npm_settings");
      if (col) app.delete(col);
    } catch (_) {}
  }
);
