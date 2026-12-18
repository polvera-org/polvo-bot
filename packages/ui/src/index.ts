export {
  ThemeProvider,
  setTheme,
  applyThemeOverrides,
  type ThemeMode,
  type ThemeProviderProps,
} from "./theme/theme.js";
export {
  Button,
  type ButtonProps,
  type ButtonVariant,
  type ButtonSize,
  type ButtonTone,
} from "./components/Button/index.js";
export {
  IconButton,
  type IconButtonProps,
  type IconButtonSize,
} from "./components/IconButton/index.js";
// Icons are Phosphor. Import the glyph per file and draw it through `Icon` (see DESIGN-A.md).
export { Icon, type IconProps, type IconGlyph, type IconWeight } from "./components/Icon/index.js";
export { Input, type InputProps, type FieldVariant } from "./components/Input/index.js";
export { Select, type SelectProps, type SelectOption } from "./components/Select/index.js";
export {
  Card,
  CardHeader,
  CardBody,
  CardFooter,
  CardTitle,
  type CardProps,
  type CardHeaderProps,
  type CardBodyProps,
  type CardFooterProps,
  type CardTitleProps,
  type CardTitleLevel,
  type CardVariant,
} from "./components/Card/index.js";
export {
  Table,
  TableHead,
  TableBody,
  TableRow,
  TableHeaderCell,
  TableCell,
  TableEmpty,
  type TableProps,
  type TableHeadProps,
  type TableBodyProps,
  type TableRowProps,
  type TableHeaderCellProps,
  type TableCellProps,
  type TableEmptyProps,
} from "./components/Table/index.js";
export { ScrollArea, type ScrollAreaProps } from "./components/ScrollArea/index.js";
export {
  Tabs,
  TabList,
  Tab,
  TabPanel,
  type TabsProps,
  type TabsOrientation,
  type TabListProps,
  type TabProps,
  type TabPanelProps,
} from "./components/Tabs/index.js";
export {
  WindowTabs,
  WindowTab,
  type WindowTabsProps,
  type WindowTabProps,
} from "./components/WindowTabs/index.js";
export { Textarea, type TextareaProps } from "./components/Textarea/index.js";
export { Checkbox, type CheckboxProps, type CheckboxShape } from "./components/Checkbox/index.js";
export { Badge, type BadgeProps, type BadgeVariant } from "./components/Badge/index.js";
export {
  StatusPill,
  statusMark,
  type StatusPillProps,
  type StatusPillSize,
  type StatusTone,
} from "./components/StatusPill/index.js";
export {
  Avatar,
  type AvatarProps,
  type AvatarSize,
  type AvatarKind,
} from "./components/Avatar/index.js";
export {
  AgentAvatar,
  AgentCharacter,
  type AgentCharacterProps,
  agentAvatarFeeling,
  agentAvatarSeed,
  SAY_WORD_MS,
  expressionFeeling,
  useCharacterCues,
  type CharacterCues,
  type SayOptions,
  agentAvatarSpec,
  agentAvatarExpression,
  agentAvatarDetail,
  AGENT_AVATAR_STATES,
  AGENT_AVATAR_MOODS,
  POLVO_PRESETS,
  type AgentAvatarMood,
  type AgentAvatarProps,
  type AgentAvatarSize,
  type AgentAvatarState,
  type AgentAvatarDetail,
  type PolvoLook,
  type PolvoPresetId,
} from "./components/AgentAvatar/index.js";
export {
  Polvera,
  PolveraMark,
  POLVERA_LABEL,
  POLVERA_REACTIONS,
  type PolveraProps,
  type PolveraCue,
  type PolveraReaction,
} from "./components/Polvera/index.js";
// The Polvo character engine (moodboard A): Polvo, every agent in the same grammar, and the logo.
export * from "./components/PolvoCharacter/index.js";
export {
  Popover,
  type PopoverProps,
  type PopoverPlacement,
  type PopoverRole,
  type PopoverTriggerProps,
} from "./components/Popover/index.js";
export { Tooltip, type TooltipProps, type TooltipTriggerProps } from "./components/Tooltip/index.js";
export {
  Dialog,
  ConfirmDialog,
  type DialogProps,
  type DialogSize,
  type DialogTone,
  type ConfirmDialogProps,
  type ConfirmTone,
} from "./components/Dialog/index.js";
export {
  ToastProvider,
  useToast,
  type ToastProviderProps,
  type ToastOptions,
  type ToastAction,
  type ToastRecord,
  type ToastVariant,
  type ToastContextValue,
} from "./components/Toast/index.js";
export { DatePicker, type DatePickerProps } from "./components/DatePicker/index.js";
export {
  SegmentedControl,
  type SegmentedControlProps,
  type SegmentedControlSize,
  type SegmentedOption,
} from "./components/SegmentedControl/index.js";
export { PageHeader, type PageHeaderProps } from "./components/PageHeader/index.js";
export {
  Toolbar,
  ToolbarSpacer,
  type ToolbarProps,
  type ToolbarSpacerProps,
} from "./components/Toolbar/index.js";
export {
  ListRow,
  ListGroup,
  type ListRowProps,
  type ListRowSignals,
  type ListGroupProps,
} from "./components/ListRow/index.js";
export {
  SidePanel,
  SidePanelLayout,
  type SidePanelProps,
  type SidePanelLayoutProps,
} from "./components/SidePanel/index.js";
export { EmptyState, type EmptyStateProps } from "./components/EmptyState/index.js";
export {
  Skeleton,
  SkeletonList,
  type SkeletonProps,
  type SkeletonShape,
  type SkeletonListProps,
} from "./components/Skeleton/index.js";
export {
  Menu,
  MenuItem,
  MenuSeparator,
  type MenuProps,
  type MenuItemProps,
  type MenuSeparatorProps,
} from "./components/Menu/index.js";
export {
  ContextMenu,
  type ContextMenuPoint,
  type ContextMenuProps,
} from "./components/ContextMenu/index.js";
export {
  PaneGlyph,
  type PaneGlyphProps,
  type PaneGlyphRect,
} from "./components/PaneGlyph/index.js";
export { Banner, type BannerProps, type BannerTone } from "./components/Banner/index.js";
export { Stat, type StatProps, type StatTone } from "./components/Stat/index.js";
export {
  Money,
  formatMoney,
  type MoneyProps,
  type MoneyDirection,
  type FormatMoneyOptions,
} from "./components/Money/index.js";
export { Markdown, type MarkdownProps } from "./components/Markdown/index.js";
export { EntityChip, type EntityChipProps } from "./components/EntityChip/index.js";
export { SuggestionChip, type SuggestionChipProps } from "./components/SuggestionChip/index.js";
export { Switch, type SwitchProps } from "./components/Switch/index.js";
export { FilterChip, type FilterChipProps } from "./components/FilterChip/index.js";
export {
  PropertyList,
  Property,
  type PropertyListProps,
  type PropertyProps,
} from "./components/PropertyList/index.js";
export { PanelSection, type PanelSectionProps } from "./components/PanelSection/index.js";
export { MapView, type MapViewProps, type MapPosition } from "./components/MapView/index.js";
export * from "./blocks/index.js";
export { FilePicker, type FilePickerProps } from "./components/FilePicker/index.js";

// App grammar (docs/design/ux.md): the pieces every screen of the chat app is built from.
export { Screen, type ScreenProps, type ScreenWidth } from "./components/Screen/index.js";
export { Sheet, type SheetProps, type SheetSize } from "./components/Sheet/index.js";
export { Drawer, type DrawerProps } from "./components/Drawer/index.js";
export { Fab, type FabProps } from "./components/Fab/index.js";
export { RowGroup, type RowGroupProps } from "./components/RowGroup/index.js";
export { NavRow, type NavRowProps, type NavRowTone } from "./components/NavRow/index.js";
export {
  FormField,
  FormStack,
  type FormFieldProps,
  type FormFieldLayout,
  type FormStackProps,
} from "./components/FormField/index.js";
export {
  ChatRow,
  ChatList,
  type ChatRowProps,
  type ChatRowTone,
  type ChatListProps,
} from "./components/ChatRow/index.js";
export { Dock, DockItem, type DockProps, type DockItemProps } from "./components/Dock/index.js";
export {
  Reorderable,
  moveAmong,
  type ReorderableProps,
  type ReorderableItem,
  type ReorderableItemState,
} from "./components/Reorderable/index.js";
export {
  SplitView,
  sizesAfterResize,
  type SplitViewProps,
  type SplitDir,
  type SplitMinPx,
} from "./components/SplitView/index.js";
export {
  CountBadge,
  type CountBadgeProps,
  type CountBadgeTone,
} from "./components/CountBadge/index.js";
export { TypingDots, type TypingDotsProps } from "./components/TypingDots/index.js";
// A tool call as a line of a conversation, and what its details are built from.
export {
  ToolRow,
  ToolRows,
  type ToolRowProps,
  type ToolRowState,
  type ToolRowsProps,
} from "./components/ToolRow/index.js";
export {
  CodeBlock,
  type CodeBlockProps,
  type CodeBlockSize,
} from "./components/CodeBlock/index.js";
export {
  Diff,
  DiffCounts,
  FilePath,
  HIGHLIGHT_MAX_CHARS,
  HLJS_KINDS,
  highlightLines,
  languageForPath,
  type CodeToken,
  type CodeTokenKind,
  type DiffLang,
  type DiffLine,
  type DiffProps,
} from "./components/Diff/index.js";
export {
  TreeView,
  useRowDrag,
  type TreeDragPoint,
  type TreeItem,
  type TreeViewProps,
} from "./components/TreeView/index.js";
export { CodeView, type CodeViewProps } from "./components/CodeView/index.js";
