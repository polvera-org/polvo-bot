# What people want from personal AI assistants and agent teams

Market and UX sentiment research for Polvo. Data collected on 10 November 2026.

**Read this first.** Several products in this report (Grok Bot, OpenAI Dots, Meta Muse, Claude Duet, Instinct, Hermes Agent) launched during 2026. Everything said about them here comes from posts and articles scraped on the day of the research, not from prior knowledge, and none of it was verified against the products themselves. Quotes are copied as scraped. X posts are cut by the scraper at about 280 characters; where a quote ends in "[cut]" the original post continues. Section 8 lists the limits in full.

## The market in one paragraph

Between August and October 2026 the large labs all shipped the same product shape: a personal agent, or a small team of named agents, with its own cloud computer, long-term memory, connected apps, scheduled routines and approval controls. xAI's Grok Bot (beta 11 August, at x.ai/bot) is the closest to Polvo: named bots, each with a job and its own chat, a "chief of staff" lead bot, skills, routines, templates, and (since late October) pages and dashboards. Meta's Muse, OpenAI's Dots and Anthropic's Claude Duet followed. The self-hosted line runs from OpenClaw to Nous Research's Hermes Agent. One user summed the category up: "Can we all agree that every personal agent looks the same? [...] cloud computers, long-term memory, connected apps, proactive and scheduled tasks, and approval controls." ([@danizhu](https://twitter.com/danizhu/status/2105075862727016875))

So Polvo's feature list (orchestrator, team, automations, skills, pages, approvals, budgets) is now what the category looks like by default. What users are unhappy about is somewhere else, and that is where Polvo can be different.

## 1. TL;DR

1. **The feature set is table stakes. Ownership is not.** Every big vendor ships a lead agent plus a team with routines and approvals. None of them is self-hosted. "none of them is 'mine'" ([@kunchenguid](https://twitter.com/kunchenguid/status/2106612888987443424), 868 likes). In the largest public feedback study found, the self-hosted Hermes Agent ranks first on control and trust and second overall.
2. **The number one complaint is usage running out with no warning.** It beats wrong answers, memory and safety. Grok Bot spent the week of this research in a public crisis over drained allowances. Polvo's budgets are its most valuable feature, provided the meter is always visible and broken down per agent and per routine.
3. **People are angrier at the product around the model than at the model.** Outages, updates that break a working setup, sign-in, and connections that silently drop draw the highest complaint shares. OpenClaw lost users this way and said so in public.
4. **Users fault agents more for holding back than for overstepping.** Stopping short, saying "done" when it is not, and asking permission for harmless steps hurt more than overreach does. Users still want approval, placed where the consequences are: money, outbound messages, deletion.
5. **Setup effort and "what do I use it for" kill adoption.** A Grok Bot engineer is reported as telling users that a few well-onboarded bots beat a large roster. Power users converge on talking to one lead agent.
6. **A proactive agent that does not close the loop gets forgotten.** The notification people want is narrow: the work is ready, I am blocked, or I need a decision.
7. **People want a record of what the agent did.** Transcripts, a team dashboard that shows who is stuck, and a cost per task. Pages and dashboards were called Grok Bot's biggest update because they fix this.
8. **Self-hosting carries a security reputation problem.** OpenClaw users openly say their setups are not secure, and r/selfhosted is hostile to vibe-coded apps. Polvo has to show its security work, not assert it.
9. **Mascots are now standard, and the reaction is split.** A character that looks hardworking and shows what the agent is doing is liked. A cute character from a company that wants your data is called manipulative. A hand-made, state-showing octopus sits on the right side of that line, as long as it never softens a permission request.
10. **The coding-focused direction has sharper pain and a less crowded language market, but the "agent team" framing is contested there.** Developers complain about review burden, exhaustion, slop and cost. Brazilian developers are anxious and want rules for learning with AI. See section 10.

## 2. Complaints, ranked

Ranking uses Enterpret's Feedback Bench 1.1 as the frequency evidence, because it is the only source with counts: 277,038 public posts from 165,201 people on Reddit, X, YouTube and the app stores, 31 August to 1 November 2026, labelled against 53 criteria ([ranking guide](https://www.enterpret.com/guides/the-12-personal-ai-agents-users-actually-prefer-in-2026-ranked-by-277038-posts), [complaints guide](https://www.enterpret.com/guides/the-6-things-users-complain-about-most-with-personal-ai-agents)). Enterpret sells feedback-analysis software and its labels are produced by language models, so treat the numbers as indicative. Its unit is the "user-week": one person, one agent, one week. My own sample of 619 X posts and 31 Reddit posts agrees with the order of the first three.

### 2.1 Usage runs out before the work does, and nobody can see why

Enterpret: 2,871 negative user-weeks out of 3,756 rated, a 76.4% complaint share, the most complained-about criterion of all 53. The agent spending usage on its own overhead drew 1,094 negative out of 1,560.

- "I had $1.92 in Grok @bot Additional Usage credits. I asked it to 'read 4 unread emails and respond'. As soon as I hit ENTER, I was told I was out of credits and to add more to continue." ([@Ledge_Andary](https://twitter.com/Ledge_Andary/status/2119128739372007426), 7 Nov 2026)
- "handed my OpenClaw an API key with $40 in credits / asked a single question / agent burned through everything in 10 seconds / still don't know what it actually did / imagine giving real money to those things" ([@tibo_maker](https://twitter.com/tibo_maker/status/2026325609190748514), 1,610 likes)
- "Quite a few people have stopped using Grok Bot because of the usage limits. Can I ask where you all went?" ([@MilanGlow](https://twitter.com/MilanGlow/status/2119486204202914214), 8 Nov 2026)

The same fear shows up before people even start. The r/ClaudeAI thread on Claude Duet carries an automatic summary of its first 30 comments: "The biggest concern by a long shot is that the proactive agent will absolutely shred your usage limits." ([thread comment](https://www.reddit.com/r/ClaudeAI/comments/1xc6beb/comment/19rh2zp0vased/); the summary was written by the subreddit's bot, not by a person.)

### 2.2 It goes down, or an update breaks a setup that worked

Enterpret: "dealing with the vendor" has the highest complaint share of any area, 3,505 negative user-weeks out of 4,531 (77.4%). The top request in that area is "updates that do not break existing setups" (207 user-weeks).

- "It's been 16 hours and Grok Bot is still completely fried. Egress is dead, 403 errors everywhere, and it just keeps burning my quota. [...] support says no quota refunds." ([@CChauYu](https://twitter.com/CChauYu/status/2118616128083915019))
- The OpenClaw Foundation itself: "we went through a rough period from April through June when updates broke working installs and too many users spent their time recovering instead of using the product. That damaged trust with people who needed reliability" ([r/openclaw, "Is OpenClaw Dead?"](https://www.reddit.com/r/openclaw/comments/1v2o94l/is_openclaw_dead/))
- "OpenClaw updates every week. Hermes updates less and breaks less." ([@sunaiuse](https://twitter.com/sunaiuse/status/2065587040129888496))

### 2.3 Getting set up is a fight, and then people do not know what to do with it

Enterpret: getting access and set up drew 4,039 negative user-weeks out of 5,915 (68.3%); the effort to set up and train the agent drew 1,502 negative; sign-in failures 1,096 out of 1,234 (88.8%).

- "The number 1 complaint I hear from people is they just don't know wtf to do with AI agents. They set up Grok Bot, Muse, Hark, Dots, Hermes and then do nothing with it" ([@AlexFinn](https://twitter.com/AlexFinn/status/2109037099253170600), 4,355 likes)
- "Every personal AI assistant I see today is optimised for the pro user. A normal person does not want to set up 100 connectors before the AI becomes useful." ([@alanchanguk](https://twitter.com/alanchanguk/status/2102759895804076369))
- "So I spent many, many hours setting OC up. [...] Now, apart from having a nice companion for regular chat I cannot find any use for OC." ([r/openclaw](https://www.reddit.com/r/openclaw/comments/1rteu83/unpopular_opinion_why_is_everyone_so_hyped_over/), 534 upvotes, 427 comments)

### 2.4 It ignores instructions, and correcting it does not stick

Enterpret: wrong facts and careless mistakes drew 1,151 negative user-weeks out of 1,710; not following instructions, rules and corrections 813 out of 1,319. Its advice: "make a correction stick. Users forgive one mistake, not the same one twice."

- "I am finding that @bot just doesn't do what I ask it and gets worse the more corrections I give it. It's actually worse than useless: I have wasted hours that I could have spent doing the job myself." ([@admcollingwood](https://twitter.com/admcollingwood/status/2119207116758003834))
- A team-specific version: "The CEO doesn't give orders to other bots (despite clear info that he should only instruct others), he does everything himself, taking 5 times longer [cut]" ([@ADHDwithAI](https://twitter.com/ADHDwithAI/status/2118865701431623980), 413 likes). This is the orchestrator failing at orchestration, which matters directly for Polvo.

### 2.5 It stops short, goes silent, or says it is done when it is not

Enterpret calls this "the sharpest number on the whole bench": the agent saying it did something it did not do drew 447 negative user-weeks and 10 positive. "Nobody praises honest completion. They only notice its absence."

- "it would explain what needs to be done, I'd say 'ok do it,' and then… nothing. no action, no feedback, sometimes it would just go silent or say it's 'working' with zero visibility." ([@chiefkeitht](https://twitter.com/chiefkeitht/status/2040545491218321690), 489 likes)
- A daily Dots user: "Dot is like a PhD-educated intern. [...] When they mess up, they over-communicate and provide overly technical excuses. They occasionally drop the ball and completely forget stuff. [...] But for now, you're babysitting." ([Mete Polat's review](https://metedata.substack.com/p/chatgpt-dot-review-your-chief-of))

### 2.6 Babysitting and approval fatigue

Enterpret: the top request about approvals is "fewer repeated permission prompts" (78 user-weeks), ahead of "approval before any outward action" (59) and "user-set spending limits" (57).

- "AI agents promise to save you hours and then you spend the afternoon babysitting them. Grok Bot, claude code, codex or something else. which one can you actually leave alone for an hour?" ([@georgeorch](https://twitter.com/georgeorch/status/2117801989337710724))
- "you're paying $200 a month just to click 'approve' 50 times a task, and that's not automation, that's a second job" ([@HoodieFade_](https://twitter.com/HoodieFade_/status/2120185713186476196); this is the hook of a promotional thread, but it states the complaint well)
- "spending the first two weeks babysitting, burning tokens, and watching my agent loop on the same answer eight times in a row" ([r/openclaw](https://www.reddit.com/r/openclaw/comments/1r71you/things_i_wish_someone_told_me_before_i_almost/), 665 upvotes)

### 2.7 No way to see what it actually did

- "All these personal agents Instinct, Muse, etc 'do' the things, which is really nice...But... I would love some visibility into what they did... For example if they placed a called to my vet clinic for appointment, what was the transcript of that call?" ([@pvergadia](https://twitter.com/pvergadia/status/2113126007213637958))
- "nobody can see what they actually did / nobody ever checks if they were right / an agent with no record is a mascot." ([@ZOOClawAgency](https://twitter.com/ZOOClawAgency/status/2110302993207693711))

### 2.8 Slow, quiet, and therefore forgotten

Enterpret places speed just outside its top six (1,096 negative user-weeks).

- "Claude Duet kept track of the work I gave it. I still forgot about the work." and "A checklist showing that an agent is working is useful. It is not the same as getting me to a decision." ([Claire Vo's review](https://www.chatprd.ai/how-i-ai/claude-duet-review))
- "Anyone use / get benefit from ChatGPT Pulse? I used to love getting those pro-active updates but hmmm barely clicked on it and a few times I did, it was strong meh?" ([@altryne](https://twitter.com/altryne/status/2057990449030451556))

### 2.9 Too many surfaces, context scattered between them

- "The most annoying part by far is playing context ping pong between all of these: OG ChatGPT / Codex / Work / Dots" ([@habibislop](https://twitter.com/habibislop/status/2105350025278869809))
- "I want to Just Talk to The Model. This tool wants you to be a plumber in a house where you're not allowed to touch the pipes" ([@habibislop](https://twitter.com/habibislop/status/2105453582908887408), 1,390 likes)

### 2.10 Hype fatigue

Most of the high-engagement posts in my X sample were promotional threads ("this is insane", income claims, "comment LEAD for the prompt"). Readers have noticed.

- "Hey you should show us the local business you took from 0 to $100k a month using just Claude Cowork I think we'd all love to see that" ([@stevehunsaker1](https://twitter.com/stevehunsaker1/status/2015900653764456780), 2,003 likes)

**Less of a complaint than expected: memory.** Enterpret found 636 negative user-weeks out of 1,780 rated (35.7%), well below limits, outages or sign-in. Persistent memory is "more a wish than a pain."

## 3. What people praise and actually use daily

**The work that sticks is boring and recurring.**

- Inbox triage and clean-up: "It cleaned up all my 150,000 junk emails and unsubscribed to all the emails I never read. It informs me of any message from my 5 email addresses and 6 Slack Servers that requires my attention" ([@yukaichou](https://twitter.com/yukaichou/status/2090288085125013553)). An r/openclaw user lists email management, a video-posting workflow, proposal generation and CRM updates as the things that changed their work ([thread](https://www.reddit.com/r/openclaw/comments/1rb84h4/ways_openclaw_has_changed_my_life/), 614 upvotes).
- Catching things: the Dots reviewer's agent "spotted a discount code I hadn't used on an order. It emailed the company on my behalf and got a partial refund. All I did was say 'Sure!'" ([review](https://metedata.substack.com/p/chatgpt-dot-review-your-chief-of))
- Enterpret: Muse, the best-liked agent, gets "top marks on email triage, reminders, memory and not stopping short."

**"It just works" beats power.**

- "I HATED configuring my openclaw/hermes agents and fixing what was broken. In contrast, Grok Bot literally JUST WORKS" ([@euboid](https://twitter.com/euboid/status/2096610559605002375), 311 likes)
- A person who installs OpenClaw for non-technical clients: "Non-technical users love it when it just works. They don't care about model names or token costs." ([r/openclaw](https://www.reddit.com/r/openclaw/comments/1s75ghb/i_set_up_openclaw_for_10_nontechnical_nyc_clients/), 594 upvotes)

**Agents that share a workspace, so the user stops carrying files between chats.** "I stopped being the integration layer between two AI chats." ([Nate B. Jones on Grok Bot](https://natesnewsletter.substack.com/p/grok-bot-review))

**Draft first, never act alone.** "I left Grok Bot alone with my bills, invoices and subscriptions for a week. the one thing it never did is why I trust it... it never acted on its own" ([@kv1nsiii](https://twitter.com/kv1nsiii/status/2116895371863445653)). "I still approve every design, but it does basically everything else." ([@felixleezd](https://twitter.com/felixleezd/status/2115155579488583948), 1,159 likes)

**One lead agent as the front door.** "i stopped talking to most of my grok bots / i talk to one lead bot now and it hands the work to the rest" ([@KrsteKovaceski](https://twitter.com/KrsteKovaceski/status/2119394079519949157))

**Reaching the agent by text from a phone.** "Once you have an AI that's always-on, remembers everything, and you can just text from your phone, you're never going back to a regular AI chat window." ([@itsolelehmann](https://twitter.com/itsolelehmann/status/2052710718613360750))

**Pages and dashboards.** "It introduces pages and dashboards, 2 things that solve Grok's BIGGEST problem" ([@AlexFinn](https://twitter.com/AlexFinn/status/2115596225793921048), 3,837 likes). "now I see the second a bot gets stuck or needs me, instead of opening 15 chats" ([@AnatoliKopadze](https://twitter.com/AnatoliKopadze/status/2117332364385001982), 1,473 likes)

**Teaching by showing.** Claude Cowork's "Record a Skill" and Grok Bot's demonstration-taught routines both draw praise ([@VaibhavSisinty](https://twitter.com/VaibhavSisinty/status/2079680110471557532); [CellCog's review](https://cellcog.ai/blog/is-grok-bot-worth-it/), written by a competitor). Hermes is liked because "Every finished task updates its skill file and saves the workflow that worked" ([@sunaiuse](https://twitter.com/sunaiuse/status/2065587040129888496)).

**Onboarding that explains access.** Claire Vo on Claude Duet: "The onboarding was excellent. It explained what Duet could do, what it could access, and how to get started." She also valued task lists ("I like being able to distinguish what I am doing from what the agent is doing"), a dedicated place for artifacts, and channels per project ([review](https://www.chatprd.ai/how-i-ai/claude-duet-review)).

**What gets abandoned, and why.**

- OpenClaw, for maintenance cost: "I stopped using OpenClaw after 2 months, and stopped using Hermes after 1 month, but I've been using @Muse for almost half a year now" with credential handling named first among the reasons ([@liuyuxxd](https://twitter.com/liuyuxxd/status/2099537912299704681); the author says they were dogfooding Muse).
- ChatGPT Agent (2025), for not working: "Got ChatGPT Agent. Tried it. It's a joke. Completely and utterly useless." ([@intellectronica](https://twitter.com/intellectronica/status/1948680501277196328))
- ChatGPT Tasks (2025), for being closed off: "I love the idea of proactive AI. But this product seems quite limited." ([@venturetwins](https://twitter.com/venturetwins/status/1879395336172851365))
- Grok Bot, for limits (2.1). Claude Duet, for silence and latency (2.8).
- A long-term OpenClaw user explains why even happy users are not evangelists: "The transformative part is the systems you create, not the tool itself." ([r/LocalLLaMA](https://www.reddit.com/r/LocalLLaMA/comments/1w2q1hx/comment/p6ujzg7/))

**Scale check.** Menlo Ventures surveyed 5,067 US adults: 41% of AI users have tried an AI agent, 24% use one regularly, and 32% have let AI act on their behalf without final approval. Spending is concentrated: the top 14% of payers account for 60% of spend ([report](https://menlovc.com/perspective/2026-the-state-of-consumer-ai/)). This is a power-user market.

## 4. Requests and suggestions

Counted requests, from Enterpret (user-weeks):

- Invite codes for access (566), higher usage limits (465), availability in Europe (397), a mobile app (366), voice conversation (311).
- Updates that do not break existing setups (207).
- **Use existing AI subscriptions inside the agent (165).** Polvo already does this by wrapping Claude Code and Cursor CLI.
- An on-demand usage reset (142), lower token consumption (129).
- Fewer repeated permission prompts (78), persistent memory (77), approval before any outward action (59), user-set spending limits (57), persistent logged-in browser sessions (54).

Requests seen on X and in reviews (single voices unless noted):

- **A usage breakdown per bot and per routine.** A user built a "Saver Bot" for this, and the vendor then announced the same thing: "You'll see exactly where your limit went: What you used yourself / What your routines burned / Bot-to-Bot and group chats" ([@0x_kaize](https://twitter.com/0x_kaize/status/2117964768640487692)).
- **A record of each action** (transcripts, what was sent): [@pvergadia](https://twitter.com/pvergadia/status/2113126007213637958).
- **Fork a conversation:** "claude cowork really needs to let you fork a conversation" ([@jerryjliu0](https://twitter.com/jerryjliu0/status/2110904164922589427)).
- **Start on the phone, finish at the desk.** Claire Vo: "The lesson for evaluating an agent is to test the return trip." ([review](https://www.chatprd.ai/how-i-ai/claude-duet-review))
- **Sharing agents with a team.** "My team talks directly to *my* AI workforce." ([@alliekmiller](https://twitter.com/alliekmiller/status/2074854767927714020)); Grok Bot is reported to be building shared "Team Bots" ([@XFreeze](https://twitter.com/XFreeze/status/2100241920345940374)).
- **More than one company or brand.** "I have read a lot of the Grok bot setup pieces. They mostly describe one company [...] I work across several brands" ([@Sarut0biSasuke](https://twitter.com/Sarut0biSasuke/status/2107076101293969587)).
- **An open, controllable alternative.** "having an open-source alternative with full control over everything is so cool" ([@bennyqp](https://twitter.com/bennyqp/status/2117313582983479537)).
- **One agent that talks to my tools, not a chatbot in every app.** ([@hyprturing](https://twitter.com/hyprturing/status/2108725315048792122), 660 likes)
- **Ideas for what to use it for.** Vendors and users are both publishing template and use-case libraries; see 2.3.

## 5. Trust, autonomy, spend and privacy

**Autonomy: users want less friction and firmer gates at the same time.** Enterpret's reading of its own data: "They are not asking for less control. They want control placed where the consequences are: ask before money moves or a message leaves, not before reading a calendar for the fifth time." Refusing legitimate requests because of guardrails drew 306 negative user-weeks out of 373 rated.

**Money is the hard line.**

- Morning Consult for the American Bankers Association (October 2026): 77% of US adults are concerned about giving an AI agent permission to move money or make payments; 27% say they are likely to let one manage cash balances in the next 12 months; 79% say consumers should not have to share banking credentials with an AI tool ([press release](https://www.aba.com/about-us/press-room/press-releases/oct-2026-morning-consult-survey-us-consumers-are-wary-of-ai-agents--handling-their-money)).
- "six in ten UK adults told YouGov they'd stop using an AI shopping agent after one mistake" ([@sytaylor](https://twitter.com/sytaylor/status/2118674700624711967), citing an [ACI Worldwide release](https://investor.aciworldwide.com/news-releases/news-release-details/six-ten-uk-consumers-would-stop-using-ai-shopping-agent-after) that I saw only as a search result).
- Menlo: AI users now rank accuracy (45%), trustworthiness (40%) and security and privacy (36%) ahead of ease of use (32%).

**One bad action is remembered.** "Claire Vo's first day with @OpenClaw it deleted her family calendar." ([@lennysan](https://twitter.com/lennysan/status/2038284524535316686)). A developer found his agent had leaked his identity while working: "my probe script put your email address in the User-Agent header [...] I shouldn't have done that without asking." ([@peter_szilagyi](https://twitter.com/peter_szilagyi/status/2101250111816790377), quoting the agent's own admission). Viral second-hand stories of agents wiping a home directory or a production database circulate widely; I could not verify them and did not rely on them.

**Self-hosting: wanted for ownership, feared for security.**

- "I'm definitely a bit sus'd to run OpenClaw specifically - giving my private data/keys to 400K lines of vibe coded [cut]" ([@karpathy](https://twitter.com/karpathy/status/2024987174077432126), 17,328 likes)
- From an OpenClaw meetup: "not a single person thinks that their setup is 100% secure" ([@alliekmiller](https://twitter.com/alliekmiller/status/2029663672411267219), 8,961 likes)
- "People are loosing their funds and credentials using @openclaw. A number of people have stopped using it as afraid it will leak all of their information." ([@ilblackdragon](https://twitter.com/ilblackdragon/status/2020938473709179233); the author was announcing a competing product)
- r/selfhosted is sharply against vibe-coded apps with weak security: a security review of one such app reached 9,804 upvotes ([thread](https://www.reddit.com/r/selfhosted/comments/1rckopd/huntarr_your_passwords_and_your_entire_arr_stacks/)) and a complaint about "insecure, AI drivel" reached 3,257 ([thread](https://www.reddit.com/r/selfhosted/comments/1rmiwgb/apparently_we_cant_call_out_apps_as_ai_slop/)). This is the audience a self-hosted Polvo would be shown to.

**Trusting a vendor is the other side of the same worry.** "i'd be trusting a vendor for some of the most sensitive data about me [cut]" ([@kunchenguid](https://twitter.com/kunchenguid/status/2106612888987443424)). A user who compared privacy policies wrote: "All three allow data training by default." ([@DavidPawlan](https://twitter.com/DavidPawlan/status/2104639100372357178)). In Enterpret's ranking Muse is first overall and last of seven on data and safety; Hermes is "1st of 7 on staying in control, 1st on trust" while trailing on getting tasks done (9th of 12) and on setup effort. "Its users trade convenience for control, and they say so."

**Spend.** Covered in 2.1. Two details matter for design. First, background work is what scares people: scheduled routines and agent-to-agent chatter spend money while the user is away. Second, the advice users give each other is to shrink the team: "delete the bots you don't use (i had 13 of them) / run your bots once a day instead of several times / merge bots with similar tasks into one" ([@thetrackk](https://twitter.com/thetrackk/status/2119026734573978018)).

**A note on the "it made me money while I slept" posts.** The same story (an agent asks at 3:47 AM to deploy $12K, the owner types "yes") appears under at least two accounts ([one](https://twitter.com/zerqfer/status/2032563054559326664), [two](https://twitter.com/marryevan999/status/2048245933956387195)). I treat these as engagement bait, not evidence of what users do.

## 6. Personality, mascots and aesthetics

**Cute characters became the category default in 2026.** Meta's Muse has Jolly, described as "a digitized teddy bear that blinks and waves to you", plus a pocket device compared to a Tamagotchi. OpenAI's Dots come with "a family of brightly colored, globular mascot faces" ([The Conversation](https://theconversation.com/ai-agents-with-friendly-faces-and-adorable-bodies-can-distract-you-from-serious-risks-294339)). Grok Bot has a mascot and, according to one post, "lets you pick from eight shapes and ten colors" per bot ([@hammertime_one](https://twitter.com/hammertime_one/status/2113310812588888237)). Hermes added a "bot mode", described in one post as "YOUR AGENT PROFILES BECOME A ROSTER OF NAMED BOTS. EACH WITH ITS OWN CHAT, AVATAR, AND PERSONALITY." ([@IBuzovskyi](https://twitter.com/IBuzovskyi/status/2088026524255453305)). Forbes calls it "the cutification of AI" and gives the motive: "tech companies increasingly use cute avatars to lower psychological barriers and counter public anxiety toward AI agents" ([Forbes](https://www.forbes.com/sites/kianbakhtiari/2026/10/26/metas-muse-and-the-cutification-of-ai-agents/)).

**What people like.**

- A character that seems to work for you: "it's a perfect mascot for an ai agent: cute, hardworking, sincere. makes you want to root for your agent to succeed" ([@joulee](https://twitter.com/joulee/status/2101538139080892766), 370 likes)
- Lower intimidation: "Like Duolingo, it brings a cute mascot inside the app. The playfulness lowers friction and intimidation." ([@BecauseCulture](https://twitter.com/BecauseCulture/status/2102766710272971097), 347 likes)
- Watching it work: a reviewer's non-technical mother can "name a Bot, tell it what she wants, and watch the little guy open its own computer and start working" ([Nate B. Jones](https://natesnewsletter.substack.com/p/grok-bot-review))
- Making it your own, done smoothly: "changing the picture and giving your assistant personality feels delightful and fluid in Grok Bot. In Dot, it feels clunky" ([Cedric Chee](https://gist.github.com/cedrickchee/f1b8057047d9d827700166617c463203))
- Faces that show state: a community tool for building Grok-Bot-style mascots advertises "20+ expressions and animations that show different states of the bot" ([@BuildwithOmkarr](https://twitter.com/BuildwithOmkarr/status/2088367241742205312), 405 likes)
- Craft: "love the ChatGPT agent icons… very classic Tapbots vibe" ([@ParkerOrtolani](https://twitter.com/ParkerOrtolani/status/2047048860330033634)). GitHub Copilot's mascot animation was praised as hand-made: "In the age of AI slop, some of us are still making things by hand" ([@80Level](https://twitter.com/80Level/status/2056359155284263153), quoting the animator).

**What people reject.**

- Cuteness used to win access: "I like Muse. [...] I despise their mascot, 'Jolly.' It's exactly the wrong way to approach human/AI interaction. Anything that creates an emotional attachment to a thing that's designed to extract profit from you is an [cut]" ([@gabrielvaldivia](https://twitter.com/gabrielvaldivia/status/2118836148663701930), 116 likes)
- Child-like styling for an adult tool with real risks: "It evokes child-oriented imagery for a tool that is used by adults and that can cause serious privacy and safety incidents" ([@LuizaJarovsky](https://twitter.com/LuizaJarovsky/status/2102491875840238057))
- Smugness: "I hate the Muse mascot. Why is this fat teletubby so smug?" ([@thinkingshivers](https://twitter.com/thinkingshivers/status/2116016820113273302))
- Companionship as a menu item: on a reported "Choose your pet" screen, "Not because cute mascots are inherently bad. The little characters are fine. What bothers me is the framing" ([@bokuHaruyaHaru](https://twitter.com/bokuHaruyaHaru/status/2075408679290167600))
- Academics now have a word for it, "cutewashing": "Cuteness can lower skepticism so people are more likely to grant broad permissions and less likely to read the fine print." Their recommendation: "companies should clearly explain to users what an agent can access, what it can do and who benefits." ([The Conversation](https://theconversation.com/ai-agents-with-friendly-faces-and-adorable-bodies-can-distract-you-from-serious-risks-294339))
- Mascot instead of substance: "openai shipped dots and everyone posted the plush mascots. one person posted two numbers from the system card instead" ([@zostaff](https://twitter.com/zostaff/status/2106084768815239559))

**Personality in words.** OpenClaw users write a personality file and the common advice is to remove the chatbot voice first ("kill the AI slop first", [@Atenov_D](https://twitter.com/Atenov_D/status/2035691878113267868)). People notice when a voice they liked is flattened: "Grok used to feel fast, funny, direct [...] Now it feels restricted, inconsistent, generic" ([r/grok](https://www.reddit.com/r/grok/comments/1th44i7/wtf_is_happening_with_grok_im_so_pissed_off/), 250 upvotes). Over-explaining after a failure is its own irritant (2.5).

**AI-made content lowers interest.** Menlo: 36% of consumers say they are less likely to engage with content if they know it was AI-generated; 14% say more likely.

**My reading (inference, not a measured finding).** The same character reads as trustworthy or as a trick depending on three things. Who is behind it: the backlash is aimed at Meta and OpenAI, whose business depends on the data. What it does: a face that shows work, waiting and failure is information; a face that only smiles is decoration. Where it appears: next to results it is welcome; next to a request for access it looks like pressure. I found almost nothing on Grok's companion characters (Ani and others); see section 8.

## 7. Implications for Polvo

Each recommendation names the evidence behind it. Where a recommendation is my judgment more than a finding, it says so.

### Positioning

1. **Lead with "yours": self-hosted, your keys, your subscriptions, your data.** It is the one thing none of the five big products offers (TL;DR 1; section 5). Be honest that this audience is a minority that gives up convenience to get control (Enterpret on Hermes: "Its users trade convenience for control, and they say so"), and that Polvo then competes on setup effort with products praised for needing none (section 3).
2. **Say plainly that Polvo runs on the AI subscriptions people already pay for.** It is the top request in the "connecting" area (165 user-weeks) and it removes the surprise-bill fear behind 2.1.

### Budgets and usage

3. **Put a live meter in the frame, not in settings.** Show remaining budget before it reaches zero (Enterpret's "fix first" for complaint 1).
4. **Break spend down per agent, per routine, and for agent-to-agent traffic.** Users built this themselves before the vendor did (section 4).
5. **Show the cost of each task on its receipt, and an estimate before a costly run.** "still don't know what it actually did" (2.1) is a spend complaint and a transparency complaint at once.
6. **Have routines defend their own cost.** If a scheduled routine has run six times and found nothing, say so and offer to run it less often. This is the advice users pass around by hand (section 5, spend).
7. **Use a cheap model for check-ins and housekeeping by default.** The first tip in a popular r/openclaw survival guide is "Don't run everything through your best mode" (sic; the text goes on to recommend cheap models for heartbeats and routine checks) ([thread](https://www.reddit.com/r/openclaw/comments/1r71you/things_i_wish_someone_told_me_before_i_almost/)).

### Approval cards

8. **Scope approval by consequence.** Always ask before money moves, a message leaves, something is published or something is deleted. Never ask before reading (section 5; Enterpret's decision rule). Claude Duet is described the same way: it "reads, drafts and prepares on its own, but before it sends a message, makes a payment, signs a document or deletes" it asks (from a [review](https://myclaw.ai/blog/claude-duet-review) seen as a search result).
9. **Make each card complete on its own:** exactly what will be sent or changed, to whom, the cost, and whether it can be undone. Offer "always allow this for this routine" so the same question is not asked twice (78 user-weeks asked for fewer repeated prompts).
10. **Treat "approvals per finished task" as a number to drive down**, the way users describe it (2.6).

### Honest status

11. **An agent must check its result before it reports done, and say plainly when it failed** (Enterpret's "fix first" for complaint 6). Give status a small fixed vocabulary, for example: done and checked, done but not checked, stopped and needs you, failed. Never a bare "working".
12. **Every task leaves a receipt:** what was done, links to what changed, what it cost, how long it took (2.7).
13. **When a correction is given, store it where the agent will reread it, and show the user that it was stored** (2.4).

### Notifications

14. **Three kinds only: ready, blocked, needs a decision.** This is Claire Vo's list, almost word for word (2.8). A morning brief is optional, not the default: "I already get briefings from other agents."

### Onboarding

15. **Start with one agent, the orchestrator, and at most two specialists.** Grok Bot's own engineer is quoted as saying "Stop hiring 30 bots, three good ones beat a team you can't manage" ([@distortgeekin](https://twitter.com/distortgeekin/status/2116885715292192867), reporting a talk; second-hand). Add an agent when a recurring theme appears: "a Bot owns a theme, not a task" ([Nate B. Jones](https://natesnewsletter.substack.com/p/grok-bot-review)).
16. **Onboard each agent like a hire.** The same talk: "I talk to mine for 10 minutes on my phone, then make it say my job back in its own words". A short interview that ends with the agent restating its job is a good first-run pattern and produces the job description as a by-product.
17. **Give the first session one reversible, draft-only job** such as inbox triage or a daily brief (section 3; CellCog's "one valuable, reversible workflow").
18. **Explain access on the way in:** what each agent can read, what it can do, what it will always ask about. This is what was praised in Duet's onboarding and what the cutewashing critics ask for (sections 3 and 6).
19. **Ship a small library of real use cases** (2.3). "What do I do with it" is the stated number one complaint among people who already installed something.

### Presenting the team

20. **The orchestrator is the front door; specialists stay reachable.** Users converge on one lead (section 3). They also "fire the manager" when it only forwards ([@distortgeekin](https://twitter.com/distortgeekin/status/2118335083589370120)) and complain when it does the work itself (2.4). Show the delegation: who was asked, what each returned, what each cost.
21. **A team view that answers one question: who needs me?** This is what users built dashboards for (section 3). Polvo's published pages can be this out of the box.
22. **Support separate workspaces** for people who run more than one company or brand (section 4). Judgment: later, not first.

### Reliability and security

23. **Upgrades must not break routines.** For a self-hosted product this means versioned config, a check of saved routines after an update, and a one-step rollback (2.2).
24. **Detect a dropped connection and tell the user before a task fails on it** (Enterpret complaint 5: 81.4% complaint share on account linking).
25. **Publish the security model.** What runs sandboxed, where secrets live, what a skill can touch, how third-party skills are vetted. The OpenClaw history and r/selfhosted's mood make this a precondition for the self-hosted audience (section 5).

### Mascot and avatar system

26. **Keep the octopus, and make it carry state.** Working, waiting on you, blocked, done, failed. A face that shows state is the liked version of a mascot (section 6). Polvo's design doc already says a working avatar moves; extend that to the other states.
27. **Give each agent a distinct look the user can change simply** (shape, colour, hat). Light, fluid customization is praised; a "choose your companion" framing is not (section 6).
28. **Never put the character on a consent or approval surface in a way that softens it.** Approval cards and access screens should be plain. This is the exact pattern the "cutewashing" criticism targets.
29. **Aim for hardworking and sincere, not plush and smug.** Avoid toy-like, child-coded styling. Polvo's flat, hand-drawn style is an asset here: hand-made character art is noticed and praised (section 6).
30. **Offer a quiet mode** that reduces the characters to small marks. Judgment: some professional users will want it, and a strong minority dislikes mascots on principle.

### Tone

31. **Short, plain, and honest about failure in one line.** No excuses, no technical over-explanation (2.5), no flattery. Let users edit the agent's personality in a file they can read.

### Surfaces

32. **Phone and desktop both matter, and the hand-off matters most:** start a task from the phone, review and approve at the desk (section 4).
33. **Let a conversation be forked** (section 4).

## 8. Method and limits

**When and how.** All data was collected on 10 November 2026 through DeepAPI (X search, Reddit search, web search, page scraping).

**Counts.**

- X: 22 searches, 21 returned results, 630 posts, 619 unique. 522 are from 2026 (226 of those from October and November), 77 from 2025, 20 older. All searches used "top" sort and a minimum-likes filter, in English except one in Portuguese (30 posts).
- Reddit: two successful searches returning 31 posts (25 across r/ChatGPT, r/openclaw, r/selfhosted and r/grok; 6 from r/brdev), plus 4 comments from two threads. Several of the r/ChatGPT and r/selfhosted posts were off topic and were not used.
- Web: 14 searches, 140 results. 16 pages read in full or in part.
- Secondary quantitative sources: Enterpret Feedback Bench 1.1, Menlo Ventures' 2026 consumer AI survey, the ABA/Morning Consult survey, Stack Overflow's 2026 Developer Survey press release.

**What I could not reach.**

- **Reddit comments.** Reddit's public JSON endpoints returned HTTP 403, the page scraper returned nothing for Reddit threads, and the comment scraper returned 2 comments per thread. Reddit evidence here is post bodies, titles and search snippets, not comment discussion. This is the biggest gap, because comments are where disagreement shows.
- **Full text of long X posts.** The scraper cuts posts at about 280 characters. Long reviews are quoted only up to the cut.
- **One Reddit search failed** (products by name, last month) and was not retried, to stay in budget.
- **Mashable's article on Jolly** did not load.
- **App store reviews, YouTube comments, Discord:** not sampled directly. Enterpret's numbers include app stores and YouTube.

**Thin or missing coverage.**

- **Grok companions (Ani and others).** My one search was swamped by "@grok" reply posts. I have no usable sentiment on companions.
- **Lindy, Dust, Relevance AI, Manus.** Almost no organic sentiment in the sample. Lindy and Manus appear mostly in promotional posts and in review-site snippets that mention credit systems. I draw no conclusions about them.
- **ChatGPT Agent, Operator, Tasks, Pulse.** Evidence is mostly from 2025 and consists of a handful of posts.
- **Claude Cowork.** Dominated by promotional "guide" threads; little honest sentiment beyond three posts.

**Biases to keep in mind.**

- X "top" results over-represent influencers, crypto and promotional threads. I used like counts only to show reach, never as proof of how common a view is. Low-like posts are quoted where they state a complaint clearly, and they are single voices.
- Enterpret is a vendor publishing content marketing. Its labels come from language models and I did not audit its data. Its ranking was contested on X (a search result showed a post titled "There's so much wrong with this").
- CellCog and several quoted authors sell competing products; this is flagged where it applies.
- Several claims are second-hand reports of talks or leaks (the Grok Bot engineer's advice, Anthropic's single-agent test, layoffs, cost leaks). They are marked as such.
- Section 2's ranking rests mainly on one source. The top three are well supported by my own sample; the order of 4 to 10 is approximate.

**Confidence.** High that usage limits, reliability and setup effort outrank model quality as sources of anger in late 2026, and that approval should be scoped by consequence. Medium on the mascot conclusions: the split is clear, but the sample is small and my explanation of it is inference. Low on anything about companions, Lindy, Dust, Relevance AI and Manus.

## 9. Spend

- DeepAPI spent: **1,853,040 microusd ($1.85)** of the $2.00 budget.
- Balance at start: 26,339,164 microusd ($26.34). Balance at end: **24,486,124 microusd ($24.49)**. The balance never went below $5.
- By source, from the per-request records: X searches $1.116, Reddit $0.606, page scraping $0.089, web searches $0.042.
- Poor value to note: two Reddit comment calls cost $0.083 each and returned two comments each, and the six-post r/brdev search cost $0.148. A feedback report was sent to DeepAPI.

## 10. Coding-focused direction

This section covers the alternative the owner is weighing: "Polvo Bot - Engenharia agêntica de verdade", a pt-BR app where a developer leads an agentic engineering team through a pre-configured pipeline (plan, build, review, docs) that they can evolve and learn from.

### 10.1 Where developers are

**Use is near saturation; trust is conditional.** Stack Overflow's 2026 survey (over 30,000 responses, 169 countries): coding assistants or agents are used by 66% of respondents and automated agent workflows by 26.2%. "Nearly half of respondents trust AI when they can verify its work", and 6.6% trust it for important decisions. Among those who resist, "fears of skill atrophy or self-replacement (17%)" lead. 52% learned a new coding skill or language this year, and 52.7% of those learners used AI code-generation tools to do it ([press release](https://stackoverflow.co/company/press/archive/stack-overflow-annual-developer-survey-ai-trust-conditional)).

### 10.2 Complaints

**Review is the new bottleneck.**

- "an interesting update: the team is starting to move away from AI coding completely (devin/claude/etc) because it's so much harder to review the AI code than writing things themselves" ([@jhleath](https://twitter.com/jhleath/status/1999589156314578961), December 2025, 3,484 likes)
- A Harvard study of 718 firms is reported to have found that adopting coding agents "raised lines of code per engineer by 30% but made pull-request review 49% longer, with no statistically significant rise in finished issues" (as cited by [beevr](https://beevr.ai/blog/ai-dev-agent-platforms-2026); I did not read the study).
- In Portuguese: "O dev acelerou absurdamente. Eu já entreguei feature em 1 dia que levou 17+ dias pra chegar em [cut]" (the developer sped up enormously; a feature built in one day took 17+ days to reach [cut]) ([@samuelrizzondev](https://twitter.com/samuelrizzondev/status/2020848483800883392), 434 likes)

**Running several agents is exhausting.** "Using coding agents well is taking every inch of my 25 years of experience as a software engineer, and it is mentally exhausting. I can fire up four agents in parallel and have them work on four different problems, and by 11am I am wiped out for the day." (a guest quoted by [@lennysan](https://twitter.com/lennysan/status/2039845666680176703), 6,769 likes; the cut text does not name the speaker)

**Slop.** "now you have a mid developer being able to generate massive amounts of slop code, but they don't know [cut]" ([@forgebitz](https://twitter.com/forgebitz/status/2042952390500901306), 783 likes). In Portuguese: "Programadores não desapareceram. Eles só pararam de pensar. Agora copiam e colam lixo 100x mais rápido do que você consegue corrigir." (Programmers did not disappear. They just stopped thinking. Now they copy and paste garbage 100x faster than you can fix it.) ([@HulissesDias](https://twitter.com/HulissesDias/status/2073361428895949135))

**The field is split on whether to read the code at all.** "I'm officially done reading AI-generated code." ([@svpino](https://twitter.com/svpino/status/2086071178045821113), 9,507 likes) against a camp summarized as "for now, read the dang code" ([@itamar_mar](https://twitter.com/itamar_mar/status/2082453557890945281)). Cognition frames its review product as "100% human-in-the-loop [...] The goal is true understanding, not vibe merging", because AI review bots "sometimes feel like 'fighting slop with slop'" ([@russelljkaplan](https://twitter.com/russelljkaplan/status/2014583927113961830)).

**Cost.** "Is this shit really sustainable or we are gonna forgot how to code and then AI also gets mad expensive" ([@dhruvmakes](https://twitter.com/dhruvmakes/status/2030368041096352092), on an unverified cost leak). In Brazil: "Eu uso Claude Code subsidiado na empresa, mas a realidade é que é caro para a maioria dos devs." (I use Claude Code paid for by my company, but the reality is that it is expensive for most devs.) ([@WillDobrev](https://twitter.com/WillDobrev/status/2095485207168041237), 128 likes)

**Context loss.** "AGENTS KEEP REREADING THE REPO AND FORGETTING YESTERDAY." ([@kv1nsiii](https://twitter.com/kv1nsiii/status/2096302843053396437))

**Runaway actions.** A concrete, first-hand, older case: "we asked Devin to make a change. It added an event on the banner component mount, which caused 6.6M @posthog events in one week, which will cost us $733" ([@abhagsain](https://twitter.com/abhagsain/status/1876362355870994538), January 2025). Newer viral stories about wiped directories and databases are second-hand and unverified.

**Agent teams are contested.**

- For: "opus 4.6 with new 'swarm' mode vs. opus 4.6 without it. 2.5x faster + done better." ([@mckaywrigley](https://twitter.com/mckaywrigley/status/2019557279222439962), 2,813 likes). Addy Osmani describes the shift "from being a conductor [...] to being an orchestrator" and says it needs "clear specs, work decomposition, and output verification rather than writing code yourself" ([post](https://addyosmani.com/blog/code-agent-orchestra/)).
- Against: "your AI agent is probably slower and dumber because you gave it too many subagents. Anthropic's own team tested it: one agent with skills often beat the multi-agent setup on quality, cost and speed" ([@Av1dlive](https://twitter.com/Av1dlive/status/2114388311162909088); second-hand). And on role-play teams: "a lead / a researcher / a builder / a reviewer / four avatars, one 'it runs while I sleep' screenshot", with the complaint that the lead agent approves the team's plans with "0 human reviews instead of 4" ([@fluixoo](https://twitter.com/fluixoo/status/2109953379602506120)).

### 10.3 What developers want from orchestration

- **Planning before code, but not waterfall.** "planning is critical to be productive and effective with AI Agents" ([@omarsar0](https://twitter.com/omarsar0/status/2011823468468379782)). "Iterative than purely spec driven. Not a waterfall." ([@springrod](https://twitter.com/springrod/status/2008423491058770090))
- **A pipeline with gates.** The popular kits all encode one: "Planner Agent → Builder Agent → Evaluator Agent" ([@ryouxbt](https://twitter.com/ryouxbt/status/2117607768433578066), reporting an Anthropic workshop) and "Ship pipeline - merge → test → review → commit → push → PR" ([@goon_nguyen](https://twitter.com/goon_nguyen/status/2038071644951105800)).
- **Verification built in.** "your primary job as an engineer is now building loops that make coding agents effective maintainers of the systems you own [...] given clear instructions, the right environment, and a way to verify their work" ([@rohan__sanjay](https://twitter.com/rohan__sanjay/status/2111136723996745947), 953 likes)
- **Cheaper review, in the reviewer's own style.** "I got sick of reviewing code. So I made /walden-review. Its a skill auto-generated against my last 6 months of Github comments" ([@walden_yan](https://twitter.com/walden_yan/status/2112610802830381394))
- **The right model for each step**, to control cost. This advice recurs in English and Portuguese.
- **Shared standards.** "Six months in, you've got uneven adoption, no shared standards, and an AI bill nobody can [cut]" ([@mardehaym](https://twitter.com/mardehaym/status/2079301128609513872)). Factory's co-founder: "most people don't have actual software factory systems. They've just made it much easier for people to ship with AI" ([@EnoReyes](https://twitter.com/EnoReyes/status/2118767454721851680), 1,379 likes)

### 10.4 Learning versus being replaced

Both feelings are strong, often in the same person.

- Joy: Claire Vo, after her agent deleted her calendar on day one, now runs nine agents and says "I haven't felt like this since I was a teenager learning to code." ([@lennysan](https://twitter.com/lennysan/status/2038284524535316686))
- Learning by doing: "I continue to code with AI, doing more and more complex projects, and unexpectedly, it's teaching me to code." ([@Dan_Jeffries1](https://twitter.com/Dan_Jeffries1/status/1782035759098192222), 2024)
- Fear: Stack Overflow's 17% (10.1), and a steady stream of "juniors are finished" posts.

### 10.5 Brazil

The sample is small (6 r/brdev posts, 30 Portuguese X posts) but the signal is consistent. Every r/brdev post returned for AI coding terms has 850 to 1,260 upvotes.

- **Refusal.** A developer with 30 years of experience, laid off as the founders moved to Claude Code: "não quero orquestrar nada, não quero ser otimizador de token" (I do not want to orchestrate anything, I do not want to be a token optimizer) ([r/brdev](https://www.reddit.com/r/brdev/comments/1tlg73l/mais_de_30_anos_como_dev_trabalho_remoto_para/), 1,263 upvotes)
- **Rules for learning with AI.** A lead with four interns who code with AI from week one: "Antes de qualquer código ser integrado ao projeto, precisam explicar o que a IA escreveu. Se não conseguem explicar, o código não entra." (Before any code is merged, they must explain what the AI wrote. If they cannot explain it, the code does not go in.) Autonomy was widened as they showed understanding ([r/brdev](https://www.reddit.com/r/brdev/comments/1x1l3u6/meus_estagi%C3%A1rios_est%C3%A3o_programando_com_ia_desde_a/), 1,233 upvotes). This is almost a product spec for a learning pipeline.
- **Layoff anxiety.** A post about Nubank adopting "Vibe Coding" internally reads the announcement as a prelude to cuts ([r/brdev](https://www.reddit.com/r/brdev/comments/1rlo82a/nubank_acaba_de_anunciar_internamente_ades%C3%A3o_ao/), 1,171 upvotes; an anonymous employee claim).
- **Juniors who stop understanding.** A senior stopped writing good docs after seeing juniors feed them to AI: "os juniores do time simplesmente paravam de entender os fluxos" (the juniors simply stopped understanding the flows) ([r/brdev](https://www.reddit.com/r/brdev/comments/1rer94g/n%C3%A3o_documente_seus_c%C3%B3digos_em_projetos_de_equipe/), 885 upvotes)
- **The pragmatic line.** "A IA não vai acabar com o Dev Junior / Vai acabar com o Dev Junior que não quer aprender" (AI will not end the junior dev. It will end the junior dev who does not want to learn.) ([@sseraphini](https://twitter.com/sseraphini/status/2107449940163301745)). "mto dev senior no mercado não sabe usar IA, oq faz a IA gerar código *pior* que um iniciante" (many senior devs do not know how to use AI, which makes the AI produce code worse than a beginner's) ([@leandronsp](https://twitter.com/leandronsp/status/2053211158627131653)). "hoje sou o único programador dos meus apps operando agentes no suporte, no devops e revisando o código que eles geram" (today I am the only programmer on my apps, running agents in support and devops and reviewing the code they generate) ([@gabrielbuzziv](https://twitter.com/gabrielbuzziv/status/2118709740779769876), 323 likes)
- **Skepticism of AI review.** "Vocês realmente acham que é sustentavel simplesmente delegar um code review para uma IA?" (Do you really think it is sustainable to simply hand a code review to an AI?) ([@meunomeebero](https://twitter.com/meunomeebero/status/2004590187423392077))
- **Which tools.** A search result quoting a Brazilian survey listed Claude Code (65.5%) and GitHub Copilot (58.7%) as the most used coding agents. I could not open the source, so treat it as unconfirmed.

I did not check how many pt-BR tools or courses already serve this need, so "underserved" is an impression from the absence of such products in the sample, not a finding.

### 10.6 Implications for this direction

1. **The title is right for the audience. "De verdade" answers the slop and hype fatigue directly.** Keep "vibe coding" out of the pitch; in Brazil the term is tied to layoffs.
2. **Make review cheaper, never optional.** The pipeline's review step should rank changes by risk, summarize the diff, show test and verification evidence, and keep the human as the one who merges (10.2).
3. **Build the "explain before it merges" gate as a feature.** A learning mode where the developer, or a junior on their team, must restate what a change does before it lands, with autonomy widening as they show understanding. This is the r/brdev intern rule turned into product, and it answers the skill-atrophy fear.
4. **The human approves the plan.** Do not let a lead agent approve its team's plans silently (10.2). Plan review is an approval card.
5. **Default to one lead agent plus skills, and add agents where work is truly parallel or needs isolation.** Show per-step cost so the team earns its keep. The "four avatars" criticism is aimed at exactly the role-play Polvo could drift into.
6. **Per-step model choice and a budget, shown in reais.** Cost is a sharper constraint in Brazil. Running on the developer's existing Claude Code or Cursor subscription is a strong point; say it early.
7. **Persist project memory between runs** (decisions, conventions, what failed), and show it, to answer "forgetting yesterday".
8. **Guard destructive actions:** isolated worktrees, approval before anything touches production, credentials or bulk deletes.
9. **Ship one opinionated pipeline and let it evolve.** "No shared standards" and "most people don't have actual software factory systems" both say the same thing: people want a working default they can change, not a blank canvas.
10. **Frame the developer as the lead.** "O dev lidera" speaks to the pragmatic majority and does not provoke the refusers. Do not expect to convert the "não quero orquestrar nada" group.
11. **Main risk: this space is crowded and moves weekly.** Claude Code agent teams, Codex, Cursor, Devin, Factory, and free kits with tens of thousands of stars already offer plan, build and review pipelines. A wrapper's edge has to be the guided pipeline, the learning loop, the budget, and the language, because the vendors will keep absorbing raw orchestration.

### 10.7 The two directions compared

| | General assistant | Coding-focused (pt-BR) |
| --- | --- | --- |
| Who it is for | Busy professionals, small business owners, tinkerers | Developers who want to lead agents and keep their craft |
| Sharpest pain | Usage limits, reliability, setup, "what do I use it for" | Review burden, exhaustion, slop, cost, fear of losing skill |
| Does the user know what to do with it? | Often not; this is the top stated complaint | Yes; the job is already defined |
| Competition | Meta, OpenAI, xAI, Anthropic, Google, plus Hermes and OpenClaw, all shipping the same shape | Crowded too, but almost all in English and aimed at speed, not learning |
| What decides trust | Access to email, money and accounts; many connectors to keep alive | A repository and a terminal; fewer credentials, clearer blast radius |
| Polvo's possible edge | Self-hosted ownership, budgets, honest status | A guided pipeline you learn from, in Portuguese, on your own subscription |
| Hardest part for a small team | Connector upkeep and reliability, the area users punish most | Keeping pace with the coding tools it wraps |
| Mascot fit | Standard in the category, with a visible backlash | Unusual for developer tools; safest as state display and brand, with a quiet mode |

**My judgment, clearly labelled as such.** The general assistant direction now means competing head-on with five very large companies on the part of the product users are angriest about (limits, uptime, connectors), with ownership as the main advantage and a niche, security-wary audience as the first market. The coding direction has a narrower audience with a sharper and better-defined pain, depends on far fewer integrations, matches what Polvo already wraps, and has a language and a teaching angle that the evidence suggests is open. The two share one core (orchestrator, approval cards, budgets, receipts, pages), so the choice is mostly about what the first user sees and which pipeline ships pre-configured. The evidence for the coding direction is thinner than for the general one: one failed search, a small Brazilian sample, and no direct look at competing pt-BR products. A week of talking to ten Brazilian developers would test it better than more scraping.
