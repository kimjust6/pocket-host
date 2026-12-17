/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.add(
      new Field({
        name: "superuserEmail",
        type: "text",
        max: 255,
      })
    );
    app.save(instances);
  },
  (app) => {
    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.removeByName("superuserEmail");
    app.save(instances);
  }
);
