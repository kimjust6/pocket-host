/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    try {
      const users = app.findCollectionByNameOrId("users");
      if (!users) return;
      users.listRule = null;
      users.viewRule = null;
      users.createRule = null;
      users.updateRule = null;
      users.deleteRule = null;
      if (users.passwordAuth && typeof users.passwordAuth === "object") {
        users.passwordAuth.enabled = false;
      }
      if (users.oauth2 && typeof users.oauth2 === "object") {
        users.oauth2.enabled = false;
      }
      app.save(users);
    } catch (_) {}
  },
  (app) => {
    try {
      const users = app.findCollectionByNameOrId("users");
      if (!users) return;
      users.listRule = "id = @request.auth.id";
      users.viewRule = "id = @request.auth.id";
      users.createRule = "";
      users.updateRule = "id = @request.auth.id";
      users.deleteRule = "id = @request.auth.id";
      if (users.passwordAuth && typeof users.passwordAuth === "object") {
        users.passwordAuth.enabled = true;
      }
      app.save(users);
    } catch (_) {}
  }
);
