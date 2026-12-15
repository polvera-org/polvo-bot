---
section: Setup and settings
issues: [626]
---
**"A folder I have" opens a folder picker instead of asking for a typed path.** In the "Add a
folder" sheet, the same one in Settings › Folders and on the Folders page, "A folder I have" now
shows the folders on the computer running polvo, starting at its home folder: open a folder to go
into it, go up or jump along the path, and "Use this folder" fills it in and suggests its name,
which you can change before you click "Add folder". Only folders are shown, never files;
dot-folders show when you switch on "Show hidden"; folders that hold keys and passwords (`.ssh`,
`.gnupg`, `.aws` and the like) are never listed or opened. A line in the sheet says the folders
are those of the computer running polvo (which may not be the one you are on). Pasting a path is
still there, under Advanced. Only the space's owner can browse.
