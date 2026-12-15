---
section: Agents
issues: [667, 668]
---
**Edit and delete files in the space's own folders.** In the Folders tab the space's owner can now
save changes to a text file in Shared knowledge or an agent's memory folder, and delete a file or
a folder inside them; the roots themselves cannot be deleted. A save is refused as a conflict when
an agent changed the file since it was opened, so nothing is overwritten. Files whose shown text
hides a secret, binary files and files over 256 KB cannot be edited. Memory folders left behind by
deleted agents are no longer listed as "Former agent"; their files stay on disk.
