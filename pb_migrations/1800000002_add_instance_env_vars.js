/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.add(
      new Field({
        name: "envVars",
        type: "json",
        maxSize: 65536,
      })
    );
    app.save(instances);
  },
  (app) => {
    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.removeByName("envVars");
    app.save(instances);
  }
);
