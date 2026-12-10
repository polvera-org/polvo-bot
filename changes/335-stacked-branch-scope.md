---
section: Review loop
issues: [335]
---
**A branch stacked on another open pull request is reviewed without that pull request's commits.**
When a pull request's branch holds the head of another open pull request of the same repository
(it was built on it with plain commits), the review and the fix diff start from that head, and
`meta.json` lists those commits as `mergedIn`. A fix that changes a file outside the pull
request's own diff is still delivered, but its commit message and its pull request say which
files: "also changed outside this PR".
