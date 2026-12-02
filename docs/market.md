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

## Work without asking on a bundled agent

A core agent you chat with (Ori, Iza, Pena, Mila, Pixel and the rest of the core catalog, by their names on a new install) is
added with **Work without asking** on. An agent from a plugin's bundle is added with it off.
GitHub's reviews run as Vero (`core/wren`) and its fixes as Ayan (`core/bram`), core agents the plugin installs when they are
missing; their GitHub runs are untrusted and never work without asking, whatever the switch says. The setting is written only when the agent is first added: an
update never changes it, so an agent you turned off stays off. Agents already in a space are not
changed. Whether a run really works without asking is decided per run; see
[security.md](security.md#who-has-it-on).

## Routes

`GET /api/market`, `GET /api/market/:id`, `POST /api/market/:id/install`, `POST /api/market/:id/update`
(with `keepCopy`), `POST /api/market/:id/undo`, `DELETE /api/market/:id`, and `POST /api/market/team`,
which draws the suggested delegation lines between the bundled agents you added. See [apps/api/README.md](../apps/api/README.md).
