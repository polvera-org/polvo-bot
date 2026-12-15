---
section: Server install
issues: [620]
---
**Pages are gone: their data is deleted on upgrade, with no export.** Agents no longer build,
preview or publish small websites, and the Pages screen, the page tools and the "Build a page"
skill are removed. The upgrade drops the page tables from every space, and at the first start
polvo deletes the published page files from its data folder and says so once in its log ("Pages
were removed in this version…"). Copy anything you want to keep from a published page before you
upgrade: `polvo backup` (deploy/workspace/backup.sh) saves the published pages with the rest of
your data, and `polvo upgrade` takes such a backup first. Pixel stays, as a designer with no page
tools: an installed Pixel is offered that update in the Market.
