/// <reference path="../pb_data/types.d.ts" />
migrate(
  (app) => {
    const instances = new Collection({
      name: "instances",
      type: "base",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: [
        "CREATE UNIQUE INDEX idx_instances_slug ON instances (slug)",
        "CREATE UNIQUE INDEX idx_instances_port ON instances (port)",
      ],
      fields: [
        {
          name: "name",
          type: "text",
          required: true,
          min: 1,
          max: 80,
        },
        {
          name: "slug",
          type: "text",
          required: true,
          min: 1,
          max: 32,
          pattern: "^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$",
        },
        {
          name: "port",
          type: "number",
          required: true,
          min: 1024,
          max: 65535,
          onlyInt: true,
        },
        {
          name: "versionMode",
          type: "select",
          required: true,
          maxSelect: 1,
          values: ["pinned", "latest"],
        },
        {
          name: "pinnedVersion",
          type: "text",
          max: 40,
        },
        {
          name: "resolvedVersion",
          type: "text",
          max: 40,
        },
        {
          name: "autostart",
          type: "bool",
        },
        {
          name: "status",
          type: "select",
          maxSelect: 1,
          values: ["stopped", "starting", "running", "error"],
        },
        {
          name: "lastError",
          type: "text",
          max: 2000,
        },
        {
          name: "lastStartedAt",
          type: "date",
        },
        {
          name: "lastUpgradedAt",
          type: "date",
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
    app.save(instances);

    const pbVersions = new Collection({
      name: "pb_versions",
      type: "base",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: [
        "CREATE UNIQUE INDEX idx_pb_versions_version ON pb_versions (version)",
      ],
      fields: [
        {
          name: "version",
          type: "text",
          required: true,
          max: 40,
        },
        {
          name: "isLatest",
          type: "bool",
        },
        {
          name: "isDownloaded",
          type: "bool",
        },
        {
          name: "sha256",
          type: "text",
          max: 128,
        },
        {
          name: "publishedAt",
          type: "date",
        },
        {
          name: "releaseNotesUrl",
          type: "url",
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
    app.save(pbVersions);

    const auditLogs = new Collection({
      name: "audit_logs",
      type: "base",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: "action",
          type: "text",
          required: true,
          max: 80,
        },
        {
          name: "instanceSlug",
          type: "text",
          max: 40,
        },
        {
          name: "details",
          type: "text",
          max: 2000,
        },
        {
          name: "actor",
          type: "text",
          max: 160,
        },
        {
          name: "created",
          type: "autodate",
          onCreate: true,
          onUpdate: false,
        },
      ],
    });
    app.save(auditLogs);
  },
  (app) => {
    for (const name of ["audit_logs", "pb_versions", "instances"]) {
      try {
        const col = app.findCollectionByNameOrId(name);
        if (col) app.delete(col);
      } catch (_) {}
    }
  }
);
