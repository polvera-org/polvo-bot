---
section: Chat
issues: [718]
---
**Attach any file to a message, up to 50 MB.** The composer's attach button and paste now take
files of any type, including ones with no extension, up to four per message and 50 MB each. A
picture still shows in the message; any other file shows as a row that opens it in Folders or
downloads it. The agent gets the original bytes in its working folder, by path, even when its model
cannot read the format itself. The chat keeps its own copy of every file you attach, so it stays
after Discard and until the chat is deleted. Behind nginx, raise `client_max_body_size` to `51m`
(see the install guide).
