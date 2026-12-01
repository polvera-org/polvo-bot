# Marker - The true Birth of this project.

References to explore:
- https://github.com/elie222/rakazo - open source clone of grokbot already engineered for us to use as reference.
- https://github.com/nickvasilescu/grokbot-clone - another open-source clone of grok bot.
- https://x.ai/bot - original grokbot. This landing page is an example of character and premium quality and attention to detail.

We started this as a Slack-based coding agent harness. But I want to expand it into it's own minimal, but robust and solid 
app/metaharness.

Take a look at an earlier assistant project of ours, that matches the principle closely.

The idea of company in a box remains. We're building a simple app that we can chat and organize with agents to orchestrate
company workflows e2e with more human involvement in the planning and definition, and leaving the agents to most of the execution

The core of grokbot / rakazo is the simplicity in the UI mixed with the power of customization on the things that actually matter
like the automations/routines, building pages/artifacts and publishing them, coding pipelines (github, sdlc), and modularity and integrations/plugins

so an extensions / plugin based system should be at the core of our app since it's foundation.

Use that earlier assistant project as a base so we can copy a lot of code and save on what we've already solved. But that is overindexing on the dual vps deploy. That's our first production target, but let's include a simple trivial single PC / homelab setup too and document it very well. This will be our first deploy case. That will help me drive my work at Polvera and another company, and soon some other work too.

This will likely be a product offered through Polvera somehow, so let's think of our little agent avatars as super-minimal octopuses
and adopt Polvera's branding on the app and landing page.

Scope of this Reframe (functional criteria definition for the deliverable):
- TS React web UI (also PWA, solves "available on every device" cheaply, and gives a mobile app-like experience)
- Landing page (grokbot inspired, polvera branding)
- Robust extension system with the right abstractions around the agent loop, context management, orchestration and with support to multiple harnesses - let's target claude and cursor first - we can add more harnesses later. this proves the right abstractions around the different harnesses to support their continuity and proper event/log tracking and response/status capturing)
- Simple agent management interface, that allows the user to easily create agents (with a trait composer and ai help in the system prompt input field to make it easy, nice and engaging to create agents) and same thing on skills, let's make it easy to create skills with an optional wizard guided process that helps the user compose these skills.
- Also basic skill marketplace (let's just include bundled skills/agents for now, the ones we already have here in our claude workspace, no online repo yet other than what's committed)
- Simple pagebuilder (we can almost replicate the earlier assistant project 1:1 but improve it in the porting process) 
- agent orchestration (delegation, react-flow hierarchy setup (defines which agent can delegate to which))
- Nice, clean, super easy, messaging app-like chat experience but with rich responses and agent picker (basic model router with openrouter and clef-flash to pick the best model/harness for that initial prompt (only when starting conversations, harness persists on follow-ups to make better use of cache and ensure better continuity)
- procedural agent avatars (based on seed) for little minimal octopus agents with variations and subtle animations
- Extension system can be exposed as a "plugin" system and marketplace to install also bundled plugins. For now only ones will be Claude, Cursor, Slack, Research
