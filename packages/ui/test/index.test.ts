import { describe, expect, it } from "vitest";

import * as ui from "../src/index.js";

describe("@polvo/ui public API", () => {
  it("exports components and theme helpers", () => {
    for (const k of [
      "Button",
      "Markdown",
      "Input",
      "Select",
      "Textarea",
      "Checkbox",
      "Badge",
      "Avatar",
      "AgentAvatar",
      "Polvera",
      "PolveraMark",
      "PolvoCharacter",
      "PolvoIcon",
      "PolvoWordmark",
      "PolvoMotion",
      "generatePolvoTeam",
      "agentAvatarTraits",
      "agentAvatarDetail",
      "Popover",
      "Dialog",
      "ToastProvider",
      "useToast",
      "DatePicker",
      "ThemeProvider",
      "setTheme",
      "applyThemeOverrides",
      "IconButton",
      "ConfirmDialog",
      "CardTitle",
      "SegmentedControl",
      "PageHeader",
      "Toolbar",
      "ToolbarSpacer",
      "ListRow",
      "ListGroup",
      "SidePanel",
      "SidePanelLayout",
      "EmptyState",
      "Skeleton",
      "SkeletonList",
      "Menu",
      "MenuItem",
      "MenuSeparator",
      "Banner",
      "Stat",
      "Money",
      "formatMoney",
      "EntityChip",
      "SuggestionChip",
      "Switch",
      "FilterChip",
      "MapView",
    ]) {
      expect(ui).toHaveProperty(k);
    }
  });
});
