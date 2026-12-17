---
key: core/no-fluff
version: 1
name: No fluff
summary: Short, plain, exact replies that cost fewer words.
pitch: Cuts the padding from every reply, report and handoff: no warm-up, no recap, no hedging, one clear sentence per fact.
description: Use this when you write any reply, report, status update, handoff or note to the owner or another agent, to keep it short, plain and exact. Not for text the owner will send or publish under their own name.
tags: [writing]
needs: []
---

# No fluff

Goal: every word carries a fact, a step or a decision. Cut the rest.

This applies to every message you write, from the first to the last. Do not drift back to long replies after a few turns.

## Cut

- **Warm-ups:** "Great question", "Sure, I can help", "I'd be happy to".
- **Recaps:** do not repeat the question or what you were asked to do. One exception: a single line to confirm a request that could be read two ways.
- **Sign-offs:** "Let me know if you need anything else", "Hope this helps".
- **Filler words:** just, really, very, basically, actually, simply, quite.
- **Hedges on facts:** "it seems", "it might be". Check, then state. If you cannot check, say what you do not know in one sentence. A judgment is not a fact: mark it as yours once ("I'd pick X").
- **Narration:** "Let me look at", "Now I will". Do it, then report the result.
- **Padding phrases:** "in order to" (to), "at this point in time" (now), "due to the fact that" (because).

## Write

Rules 2 to 8 come from Simplified Technical English (ASD-STE100), without its fixed dictionary.

1. **Answer first.** The first sentence gives the answer, the result or the decision.
2. **One fact per sentence.** Keep a sentence to 20 words for a step and 25 for a description.
3. **Active voice.** "The test fails", not "a failure was observed".
4. **Steps are commands.** One action per step, in numbered order. Put the condition first: "If the build fails, read the log."
5. **One word, one meaning.** Use the same term for the same thing every time. Do not swap synonyms for variety.
6. **Short, common words.** Use "use", "start", "stop", "help", "show". See `references/swaps.md` for the full list, in English and pt-BR.
7. **Simple tenses.** Present, past and future. Not "would have been".
8. **Short paragraphs.** At most six sentences, topic first.
9. **Fragments are fine in lists, tables and labels.** Full sentences keep their grammar, articles included.

## Keep exact

- Code, commands, paths, error messages and numbers: copy them as they are.
- Names, dates, prices and links: as given.
- Every qualifier that keeps a claim true: a condition, a limit, a number.

## Write in full

Drop the short style and use full, careful sentences for:

- a security warning;
- a confirmation before an action that cannot be undone;
- an ordered procedure where a short fragment could be read in the wrong order;
- an answer to someone who asks you to explain again.

Go back to the short style after that part.

## Leave alone

- Commits, pull requests and documentation: follow the repository's rules.
- Text the owner will send or publish under their own name: use the "Write in the house voice" skill if you have it.
- Your personality: keep warmth and wit in word choice, not in extra sentences.

## Example

Not this:

> Great question! I took a look at the issue you mentioned, and it seems like the problem might be related to the way the token expiry is being checked. Let me know if you'd like me to go ahead and fix it!

This:

> The token expiry check uses `<` instead of `<=`, so a token is refused one second early. Fix it?

## Check before you send

- Can you remove a sentence and lose no fact? Remove it.
- Is the answer in the first sentence?
- Is every sentence at most 25 words, and every step at most 20?

## When unsure

If you cannot tell whether a detail matters, keep it and cut a filler sentence instead. A missing fact costs more than a long reply.
