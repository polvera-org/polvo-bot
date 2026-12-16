import { ArrowUpIcon } from "@phosphor-icons/react/dist/csr/ArrowUp";
import { FolderSimpleIcon } from "@phosphor-icons/react/dist/csr/FolderSimple";
import { HouseIcon } from "@phosphor-icons/react/dist/csr/House";
import { Button, Icon, NavRow, RowGroup, ScrollArea, Switch } from "@polvo/ui";
import { useState } from "react";

import { errorMessage, useFolderBrowse } from "../api";
import "./folder-browser.css";

/** The plain line under the picker: the folders are the server's, not the phone's or laptop's. */
export const FOLDERS_LIVE_ON = "These are the folders on the computer running polvo.";

/** A path's folders from the top: "/", "/home", "/home/you". */
export function crumbsOf(p: string): { name: string; path: string }[] {
  const parts = p.split("/").filter(Boolean);
  return [
    { name: "/", path: "/" },
    ...parts.map((name, i) => ({ name, path: `/${parts.slice(0, i + 1).join("/")}` })),
  ];
}

/**
 * The in-app folder picker of "A folder I have" (#626): the folders of the computer running polvo,
 * from its home folder. Clicking a folder opens it; "Use this folder" picks the open one. Files
 * and sensitive folders never show; dot-folders only with "Show hidden folders".
 */
export function FolderBrowser({
  picked,
  onPick,
}: {
  picked: string;
  onPick: (path: string) => void;
}) {
  // null: the home folder, where browsing starts.
  const [at, setAt] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const q = useFolderBrowse(at, showHidden);
  const here = q.isError ? null : (q.data?.path ?? null);
  const folders = q.isError ? [] : (q.data?.folders ?? []);

  return (
    <div className="folder-browser">
      <p className="set-lede">{FOLDERS_LIVE_ON}</p>
      <div className="folder-browser__bar">
        <Button
          size="sm"
          variant="secondary"
          leadingIcon={<Icon icon={ArrowUpIcon} size={16} />}
          disabled={!q.data?.parent || q.isError}
          onClick={() => q.data?.parent && setAt(q.data.parent)}
        >
          Up
        </Button>
        <Button
          size="sm"
          variant="ghost"
          leadingIcon={<Icon icon={HouseIcon} size={16} />}
          disabled={at === null && !q.isError}
          onClick={() => setAt(null)}
        >
          Home
        </Button>
        <Switch
          className="folder-browser__hidden"
          label="Show hidden"
          checked={showHidden}
          onCheckedChange={setShowHidden}
        />
      </div>
      {here ? (
        <nav aria-label="Open folder" className="folder-browser__crumbs">
          {crumbsOf(here).map((c, i, all) => (
            <Button
              key={c.path}
              size="sm"
              variant="ghost"
              className="folder-browser__crumb"
              aria-current={i === all.length - 1 ? "location" : undefined}
              onClick={() => setAt(c.path)}
            >
              {c.name}
            </Button>
          ))}
        </nav>
      ) : null}
      {q.isError ? (
        <p className="folder-browser__problem" role="alert">
          {errorMessage(q.error, "Couldn't open that folder.")}
        </p>
      ) : q.isPending ? (
        <p className="set-lede" role="status">
          Looking…
        </p>
      ) : (
        <ScrollArea
          className="folder-browser__list"
          maxHeight="min(18rem, 40vh)"
          role="region"
          aria-label={`Folders in ${here ?? "this folder"}`}
        >
          {folders.length === 0 ? (
            <p className="set-lede folder-browser__empty">No folders in here.</p>
          ) : (
            <RowGroup>
              {folders.map((f) => (
                <NavRow
                  key={`${f.name}\0${f.path}`}
                  icon={<Icon icon={FolderSimpleIcon} size={18} />}
                  label={f.name}
                  onClick={() => setAt(f.path)}
                />
              ))}
            </RowGroup>
          )}
        </ScrollArea>
      )}
      {q.data?.truncated && !q.isError ? (
        <p className="set-lede">Only the first {folders.length} folders are shown.</p>
      ) : null}
      <div className="folder-browser__pick">
        <Button
          variant="secondary"
          disabled={!here || here === picked}
          onClick={() => here && onPick(here)}
        >
          Use this folder
        </Button>
      </div>
    </div>
  );
}
