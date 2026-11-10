import type { EditorCatalog } from "@polvo/shared";

/**
 * The editor catalog, exactly as `editorCatalog()` of @polvo/automations answers it for a space
 * with the seven core step types, the page tools, the Slack plugin (a message trigger and "Send to
 * Slack") and the Research plugin (its seven stages as steps and tools). Generated from the real
 * packages, not written by hand; the mock filters it by the plugins switched on in the space.
 *
 * To regenerate after a node type changes: build the packages, then run the generator kept with
 * the `ui-automation-editor` step (see the editor's DESIGN.md, "Mock").
 */
export const fullEditorCatalog: EditorCatalog = {
  nodeTypes: [
    {
      type: "core.manual",
      kind: "trigger",
      pluginId: "core",
      pluginName: "polvo",
      label: "Run by hand",
      description: "Starts only when someone presses Run now. Good for trying an automation out.",
      category: "trigger",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          by: {
            type: "string",
            description: "Who pressed Run now.",
          },
          note: {
            description: "The note typed with the run, if any.",
            type: "string",
          },
          text: {
            type: "string",
            description: "The same note, or empty text.",
          },
          firedAt: {
            type: "string",
            description: "When it started (ISO).",
          },
        },
        required: ["by", "text", "firedAt"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "by",
          type: "string",
          description: "Who pressed Run now.",
        },
        {
          path: "note",
          type: "string",
          description: "The note typed with the run, if any.",
        },
        {
          path: "text",
          type: "string",
          description: "The same note, or empty text.",
        },
        {
          path: "firedAt",
          type: "string",
          description: "When it started (ISO).",
        },
      ],
      mayAskApproval: false,
    },
    {
      type: "core.schedule",
      kind: "trigger",
      pluginId: "core",
      pluginName: "polvo",
      label: "Schedule",
      description: "Starts the automation at set times, in the space's time zone.",
      category: "trigger",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          at: {
            type: "string",
            title: "When",
            description:
              'In the space\'s time zone. Use "daily 08:00", "mon,wed 08:00" (days from mon to sun, 24-hour time) or "every 6h" (1 to 24 hours, counted from midnight).',
            widget: "schedule",
            examples: ["daily 08:00", "mon,wed,fri 09:30", "every 6h"],
          },
        },
        required: ["at"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          scheduledFor: {
            type: "string",
            description: "The time this run was scheduled for (ISO).",
          },
          firedAt: {
            type: "string",
            description: "When it actually started (ISO).",
          },
          by: {
            description: "Who started it, when it was run by hand.",
            type: "string",
          },
          note: {
            description: "The note typed with a run by hand.",
            type: "string",
          },
        },
        required: ["scheduledFor", "firedAt"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "scheduledFor",
          type: "string",
          description: "The time this run was scheduled for (ISO).",
        },
        {
          path: "firedAt",
          type: "string",
          description: "When it actually started (ISO).",
        },
        {
          path: "by",
          type: "string",
          description: "Who started it, when it was run by hand.",
        },
        {
          path: "note",
          type: "string",
          description: "The note typed with a run by hand.",
        },
      ],
      mayAskApproval: false,
    },
    {
      type: "slack.message",
      kind: "trigger",
      pluginId: "slack",
      pluginName: "Slack",
      label: "A Slack message",
      description: "Starts when someone writes to polvo on Slack, or in a channel you pick.",
      category: "trigger",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          place: {
            type: "string",
          },
          contains: {
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          channelId: {
            type: "string",
            minLength: 1,
          },
          externalId: {
            type: "string",
            minLength: 1,
          },
          conversationKey: {
            type: "string",
            minLength: 1,
          },
          place: {
            type: "object",
            properties: {
              id: {
                type: "string",
                minLength: 1,
              },
              kind: {
                type: "string",
                enum: ["dm", "channel"],
              },
              name: {
                type: "string",
              },
            },
            required: ["id", "kind"],
            additionalProperties: false,
          },
          sender: {
            type: "object",
            properties: {
              externalId: {
                type: "string",
                minLength: 1,
              },
              name: {
                type: "string",
              },
              isOwner: {
                type: "boolean",
              },
            },
            required: ["externalId", "isOwner"],
            additionalProperties: false,
          },
          text: {
            type: "string",
          },
          isThreadReply: {
            type: "boolean",
          },
          receivedAt: {
            type: "string",
            minLength: 1,
          },
        },
        required: [
          "channelId",
          "externalId",
          "conversationKey",
          "place",
          "sender",
          "text",
          "isThreadReply",
          "receivedAt",
        ],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "channelId",
          type: "string",
        },
        {
          path: "externalId",
          type: "string",
        },
        {
          path: "conversationKey",
          type: "string",
        },
        {
          path: "place",
          type: "object",
        },
        {
          path: "place.id",
          type: "string",
        },
        {
          path: "place.kind",
          type: "string",
        },
        {
          path: "place.name",
          type: "string",
        },
        {
          path: "sender",
          type: "object",
        },
        {
          path: "sender.externalId",
          type: "string",
        },
        {
          path: "sender.name",
          type: "string",
        },
        {
          path: "sender.isOwner",
          type: "boolean",
        },
        {
          path: "text",
          type: "string",
        },
        {
          path: "isThreadReply",
          type: "boolean",
        },
        {
          path: "receivedAt",
          type: "string",
        },
      ],
      mayAskApproval: false,
    },
    {
      type: "core.branch",
      kind: "action",
      pluginId: "core",
      pluginName: "polvo",
      label: "Branch",
      description: "Compares a value and continues on the true path or the false path.",
      category: "logic",
      ports: ["true", "false"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          left: {
            type: "string",
            title: "Value",
            description:
              "Usually a reference to an earlier result, like {{nodes.collect.output.count}}.",
          },
          op: {
            type: "string",
            enum: ["eq", "ne", "contains", "gt", "lt", "empty", "not_empty"],
            title: "Condition",
            description:
              "eq: equals. ne: differs. contains: includes the text. gt / lt: greater or less than, as numbers. empty / not_empty: has nothing or something in it.",
          },
          right: {
            title: "Compare with",
            description: "Not used by empty and not_empty.",
            type: "string",
          },
        },
        required: ["left", "op"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          result: {
            type: "boolean",
          },
        },
        required: ["result"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "result",
          type: "boolean",
        },
      ],
      mayAskApproval: false,
    },
    {
      type: "core.call_tool",
      kind: "action",
      pluginId: "core",
      pluginName: "polvo",
      label: "Call a tool",
      description:
        "Runs one tool from an enabled plugin. A tool that sends something outside the app asks for your approval first.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          tool: {
            type: "string",
            pattern: "^[a-z][a-z0-9_]{1,47}$",
            title: "Tool",
            description: "One of the tools the enabled plugins offer.",
            widget: "tool",
          },
          input: {
            title: "Input",
            description: "What to hand the tool. The form follows the tool that was picked.",
            widget: "tool_input",
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {},
          },
        },
        required: ["tool"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
      outputs: [],
      mayAskApproval: true,
    },
    {
      type: "core.prompt_agent",
      kind: "action",
      pluginId: "core",
      pluginName: "polvo",
      label: "Prompt an agent",
      description: "Asks an agent to do something and waits for its answer.",
      category: "agent",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          agentId: {
            type: "string",
            minLength: 1,
            title: "Agent",
            description: "Who does the work.",
            widget: "agent",
          },
          prompt: {
            type: "string",
            minLength: 1,
            title: "Prompt",
            description: "What to ask. Use {{ }} to include results of earlier steps.",
            widget: "textarea",
          },
          workspaceId: {
            title: "Workspace",
            description: "The repository to work in. Leave empty for the agent's default.",
            widget: "workspace",
            advanced: true,
            anyOf: [
              {
                type: "string",
                minLength: 1,
              },
              {
                type: "null",
              },
            ],
          },
          thread: {
            title: "Where the conversation goes",
            description:
              "separate: its own conversation, opened from the run. agent: your chat with this agent, where you can follow up.",
            advanced: true,
            type: "string",
            enum: ["separate", "agent"],
          },
          harness: {
            title: "Harness",
            widget: "harness",
            advanced: true,
            type: "string",
            minLength: 1,
          },
          model: {
            title: "Model",
            widget: "model",
            advanced: true,
            type: "string",
            minLength: 1,
          },
        },
        required: ["agentId", "prompt"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            type: "string",
            description: "The agent's final answer.",
          },
          state: {
            type: "string",
            description: "How the agent's run ended: succeeded.",
          },
          sessionId: {
            type: "string",
            description: "The conversation the agent worked in.",
          },
          runId: {
            type: "string",
          },
          costMicrousd: {
            type: "number",
            description: "What the run cost, in millionths of a dollar.",
          },
        },
        required: ["text", "state", "sessionId", "runId", "costMicrousd"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "text",
          type: "string",
          description: "The agent's final answer.",
        },
        {
          path: "state",
          type: "string",
          description: "How the agent's run ended: succeeded.",
        },
        {
          path: "sessionId",
          type: "string",
          description: "The conversation the agent worked in.",
        },
        {
          path: "runId",
          type: "string",
        },
        {
          path: "costMicrousd",
          type: "number",
          description: "What the run cost, in millionths of a dollar.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "core.send_message",
      kind: "action",
      pluginId: "core",
      pluginName: "polvo",
      label: "Send a message",
      description: "Posts a message in the app, in this automation's thread.",
      category: "message",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            type: "string",
            minLength: 1,
            title: "Message",
            description:
              "Posted in this automation's thread. Use {{ }} to include earlier results.",
            widget: "textarea",
          },
          sessionId: {
            title: "Conversation",
            description: "Leave empty to post in this automation's own thread.",
            advanced: true,
            type: "string",
            minLength: 1,
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          messageId: {
            type: "string",
          },
        },
        required: ["messageId"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "messageId",
          type: "string",
        },
      ],
      mayAskApproval: false,
    },
    {
      type: "core.wait_approval",
      kind: "action",
      pluginId: "core",
      pluginName: "polvo",
      label: "Wait for approval",
      description:
        "Pauses the run until you approve. Saying no, or not answering in time, ends this path.",
      category: "logic",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          summary: {
            type: "string",
            minLength: 1,
            title: "What to ask",
            description: "Shown on the approval card. Use {{ }} to show results of earlier steps.",
            widget: "textarea",
          },
          timeoutHours: {
            title: "Wait at most (hours)",
            description: "After this the approval expires and the path ends. Default 24.",
            advanced: true,
            type: "number",
            exclusiveMinimum: 0,
            maximum: 720,
          },
        },
        required: ["summary"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          decidedAt: {
            type: "string",
            description: "When the approval was given (ISO).",
          },
          decidedBy: {
            type: "string",
          },
        },
        required: ["decidedAt"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "decidedAt",
          type: "string",
          description: "When the approval was given (ISO).",
        },
        {
          path: "decidedBy",
          type: "string",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.cluster",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Group the stories",
      description: "Puts stories about the same thing together.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.collect",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Collect stories",
      description: "Gathers new stories from your research feeds.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.corroborate",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Check the sources",
      description: "Looks for a second source for each group.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.dossier",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Write the dossier",
      description: "Writes one page per top story, with sources.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.enrich",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Read the stories",
      description: "Reads each story in full and notes who, what and when.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.markets",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Check the markets",
      description: "Notes market moves on the companies you follow.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "research.score",
      kind: "action",
      pluginId: "research",
      pluginName: "Research",
      label: "Rank what matters",
      description: "Scores each group by how much it matters to your topics.",
      category: "tool",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
      mayAskApproval: true,
    },
    {
      type: "slack.send",
      kind: "action",
      pluginId: "slack",
      pluginName: "Slack",
      label: "Send to Slack",
      description: "Posts a message in a Slack channel, after you approve the exact text.",
      category: "message",
      ports: ["out"],
      policy: {
        retries: 0,
        backoffMs: 5000,
        timeoutMs: 120000,
        onFailure: "stop",
      },
      configSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          place: {
            type: "string",
            minLength: 1,
          },
          text: {
            type: "string",
            minLength: 1,
          },
          conversationKey: {
            type: "string",
            minLength: 1,
          },
        },
        required: ["place", "text"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          externalId: {
            type: "string",
          },
        },
        required: ["externalId"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "externalId",
          type: "string",
        },
      ],
      mayAskApproval: true,
    },
  ],
  tools: [
    {
      name: "page_list",
      title: "List pages",
      description:
        "Lists the space's pages with their newest version, the live version and the live address.",
      effect: "read",
      pluginId: "core",
      needsApproval: false,
      paid: false,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          pages: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: {
                  type: "string",
                },
                title: {
                  type: "string",
                },
                status: {
                  type: "string",
                  enum: ["draft", "live", "unpublished"],
                },
                liveVersion: {
                  anyOf: [
                    {
                      type: "integer",
                      minimum: -9007199254740991,
                      maximum: 9007199254740991,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                latestVersion: {
                  anyOf: [
                    {
                      type: "integer",
                      minimum: -9007199254740991,
                      maximum: 9007199254740991,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                liveUrl: {
                  type: ["string", "null"],
                },
              },
              required: ["name", "title", "status", "liveVersion", "latestVersion", "liveUrl"],
              additionalProperties: false,
            },
          },
        },
        required: ["pages"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "pages",
          type: "array",
        },
      ],
    },
    {
      name: "page_publish",
      title: "Publish page",
      description:
        "Asks the owner to make a deployed version of a page live at its private address (also used to roll back to an older version). The owner approves or declines; nothing is published without that. Without a version, the newest one is published.",
      effect: "outward",
      pluginId: "core",
      needsApproval: true,
      paid: false,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          name: {
            type: "string",
            pattern: "^[a-z][a-z0-9-]{0,30}[a-z0-9]$",
            description:
              "The page's name, used in its address: lowercase letters, digits and hyphens, e.g. `launch-notes`.",
          },
          version: {
            description: "Version to make live. Default: the newest deployed version.",
            type: "integer",
            exclusiveMinimum: 0,
            maximum: 9007199254740991,
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          name: {
            type: "string",
          },
          version: {
            type: "integer",
            minimum: -9007199254740991,
            maximum: 9007199254740991,
          },
          liveUrl: {
            type: "string",
          },
        },
        required: ["name", "version", "liveUrl"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "name",
          type: "string",
        },
        {
          path: "version",
          type: "integer",
        },
        {
          path: "liveUrl",
          type: "string",
        },
      ],
    },
    {
      name: "research_cluster",
      title: "Group the stories",
      description: "Puts stories about the same thing together.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
    {
      name: "research_collect",
      title: "Collect stories",
      description: "Gathers new stories from your research feeds.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
    {
      name: "research_corroborate",
      title: "Check the sources",
      description: "Looks for a second source for each group.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
    {
      name: "research_dossier",
      title: "Write the dossier",
      description: "Writes one page per top story, with sources.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
    {
      name: "research_enrich",
      title: "Read the stories",
      description: "Reads each story in full and notes who, what and when.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
    {
      name: "research_markets",
      title: "Check the markets",
      description: "Notes market moves on the companies you follow.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
    {
      name: "research_score",
      title: "Rank what matters",
      description: "Scores each group by how much it matters to your topics.",
      effect: "write",
      pluginId: "research",
      needsApproval: false,
      paid: true,
      inputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            title: "Research run",
            description: "Leave empty to start a new run; later stages take the one from Collect.",
            type: "string",
          },
        },
        additionalProperties: false,
      },
      outputSchema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          researchRunId: {
            type: "string",
            description: "The research run, to hand to the next stage.",
          },
          counts: {
            type: "object",
            propertyNames: {
              type: "string",
            },
            additionalProperties: {
              type: "number",
            },
            description: "How many items this stage kept.",
          },
        },
        required: ["researchRunId", "counts"],
        additionalProperties: false,
      },
      outputs: [
        {
          path: "researchRunId",
          type: "string",
          description: "The research run, to hand to the next stage.",
        },
        {
          path: "counts",
          type: "object",
          description: "How many items this stage kept.",
        },
      ],
    },
  ],
  presets: [
    {
      id: "preset.publish_page",
      label: "Publish a page",
      description: "Makes a version of a page live. Always asks for your approval first.",
      category: "tool",
      type: "core.call_tool",
      config: {
        tool: "page_publish",
        input: {},
      },
    },
  ],
  references: [
    {
      syntax: "{{trigger.<field>}}",
      description: "What started the run: the schedule time, the note, the message.",
    },
    {
      syntax: "{{nodes.<step id>.output.<field>}}",
      description: "The result of an earlier step. Only steps that lead into this one.",
    },
    {
      syntax: "{{automation.name}}",
      description: "This automation's name.",
    },
    {
      syntax: "{{run.id}}",
      description: "The id of this run.",
    },
    {
      syntax: "{{now}}",
      description: "The time this step started (ISO).",
    },
  ],
  branchOps: ["eq", "ne", "contains", "gt", "lt", "empty", "not_empty"],
  limits: {
    nodes: 100,
    edges: 200,
    outputBytes: 65536,
    maxParallel: 4,
  },
  defaultPort: "out",
};
