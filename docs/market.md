# The Market and bundle updates

The Market lists the ready-made agents, skills and automations from the catalog
([packages/bundles](../packages/bundles/README.md)), plus the bundles of plugins you have switched
on. Adding one installs it into the current space; automations are installed switched off.

## When a newer version is out

Each catalog entry has a version. When the catalog has a higher version than the one you installed,
the Market shows that an update is available and whether you changed your copy. You can take the new
version or keep yours. If you changed it, you can keep your version as a separate copy
("<name> (your copy)"; automations are copied switched off) before it is replaced.

## Updates keep your names and looks

An agent update brings new behaviour: description, instructions, tools, skills. It never renames the
agent or changes its look. Your main agent keeps the name and face you gave it at setup, and so does
any agent you renamed or redressed. After the update the agent counts as unedited, so the next
update is offered cleanly.

## Routes

`GET /api/market`, `GET /api/market/:id`, `POST /api/market/:id/install`, `POST /api/market/:id/update`
(with `keepCopy`), `POST /api/market/:id/undo`, `DELETE /api/market/:id`, and `POST /api/market/team`,
which draws the suggested delegation lines between the bundled agents you added. See [apps/api/README.md](../apps/api/README.md).
