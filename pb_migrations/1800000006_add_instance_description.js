/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.add(
      new Field({
        name: "description",
        type: "text",
        max: 1000,
      })
    );
    app.save(instances);
  },
  (app) => {
    const instances = app.findCollectionByNameOrId("instances");
    instances.fields.removeByName("description");
    app.save(instances);
  }
);
